// Local offline song transcription using Whisper via @huggingface/transformers (ONNX Runtime).
// Supports GPU acceleration (CUDA -> DirectML on NVIDIA/AMD/Intel) with automatic CPU fallback.
// Models download once on first use into Electron's userData/whisper-models folder, then run 100% offline.
const { app, ipcMain } = require('electron');
const path = require('path');

const MODELS = {
  tiny: 'Xenova/whisper-tiny',
  base: 'Xenova/whisper-base',
};

const BACKEND_LABELS = {
  cuda: 'GPU · CUDA',
  dml: 'GPU · DirectML',
  cpu: 'CPU',
};

// Common Whisper silence/instrumental hallucinations to strip from music audio.
const NOISE_RE = /^(\[.*\]|\(.*\)|♪+|♫+|\.+|thank you\.?|thanks for watching!?|subscribe!?|you)$/i;

let loadedKey = null;
let loadedPipe = null;
let loadedBackend = 'cpu';
let loadingPromise = null;

function cleanText(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length < 2) return '';
  if (NOISE_RE.test(text)) return '';
  return text;
}

function toFloat32(pcm) {
  if (pcm instanceof Float32Array) return pcm;
  if (pcm instanceof Int16Array) {
    const out = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768;
    return out;
  }
  if (ArrayBuffer.isView(pcm)) {
    if (pcm.BYTES_PER_ELEMENT === 1 && pcm.byteLength % 2 === 0) {
      const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      const out = new Float32Array(pcm.byteLength / 2);
      for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
      return out;
    }
    return new Float32Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 4));
  }
  if (typeof pcm === 'string') {
    const buf = Buffer.from(pcm, 'base64');
    const out = new Float32Array(Math.floor(buf.length / 2));
    for (let i = 0; i < out.length; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
    return out;
  }
  return new Float32Array(pcm || []);
}

function deviceCandidates(pref) {
  const win = process.platform === 'win32';
  if (pref === 'cpu') return ['cpu'];
  if (pref === 'dml') return win ? ['dml', 'cpu'] : ['cpu'];
  if (pref === 'cuda') return win ? ['cuda', 'dml', 'cpu'] : ['cuda', 'cpu'];
  // 'auto': prefer CUDA if NVIDIA CUDA provider is available, then DirectML GPU on Windows, then CPU
  return win ? ['cuda', 'dml', 'cpu'] : ['cuda', 'cpu'];
}

async function getPipeline(modelKey, devicePref, onProgress) {
  const modelId = MODELS[modelKey] || MODELS.tiny;
  const pref = ['auto', 'cuda', 'dml', 'cpu'].includes(devicePref) ? devicePref : 'auto';
  const cacheKey = `${modelId}|${pref}`;
  if (loadedPipe && loadedKey === cacheKey) return { pipe: loadedPipe, backend: loadedBackend };
  if (loadingPromise && loadedKey === cacheKey) return loadingPromise;

  loadedKey = cacheKey;
  loadingPromise = (async () => {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = path.join(app.getPath('userData'), 'whisper-models');
    env.allowLocalModels = true;

    const candidates = deviceCandidates(pref);
    let lastErr = null;

    for (const dev of candidates) {
      try {
        const dtype = dev === 'cpu' ? 'q8' : 'fp16';
        const pipe = await pipeline('automatic-speech-recognition', modelId, {
          device: dev,
          dtype,
          progress_callback: (info) => {
            if (!onProgress || !info) return;
            if (info.status === 'progress' || info.status === 'initiate' || info.status === 'ready') {
              onProgress({
                status: info.status,
                file: info.file || '',
                progress: typeof info.progress === 'number' ? Math.round(info.progress) : null,
                backend: BACKEND_LABELS[dev] || dev,
              });
            }
          },
        });
        loadedPipe = pipe;
        loadedBackend = dev;
        return { pipe, backend: dev };
      } catch (err) {
        lastErr = err;
        console.warn(`Whisper backend "${dev}" unavailable, trying fallback:`, err && err.message ? err.message : err);
      }
    }
    throw lastErr || new Error('No ONNX backend available');
  })().catch((err) => {
    loadedKey = null;
    loadedPipe = null;
    loadingPromise = null;
    throw err;
  });

  return loadingPromise;
}

module.exports = function registerTranscribe(isHost, getWin) {
  ipcMain.handle('transcribe:audio', async (event, payload) => {
    if (!isHost(event)) return { error: 'unauthorized' };
    try {
      const { pcm, model = 'tiny', device = 'auto', offsetSec = 0, language = '' } = payload || {};
      const audio = toFloat32(pcm);
      if (!audio.length) return { lines: [], backend: loadedBackend };

      const sendProgress = (p) => {
        const win = getWin();
        if (win && !win.isDestroyed()) win.webContents.send('transcribe:progress', p);
      };

      const { pipe, backend } = await getPipeline(model, device, sendProgress);
      const backendLabel = BACKEND_LABELS[backend] || backend;
      sendProgress({ status: 'transcribing', progress: null, backend: backendLabel });

      const opts = {
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: true,
        task: 'transcribe',
      };
      if (language && language !== 'auto') opts.language = language;

      const result = await pipe(audio, opts);
      const chunks = Array.isArray(result && result.chunks) ? result.chunks : [];
      const lines = [];

      for (const ch of chunks) {
        const text = cleanText(ch && ch.text);
        if (!text) continue;
        const rawT = Array.isArray(ch.timestamp) && Number.isFinite(ch.timestamp[0]) ? ch.timestamp[0] : 0;
        const t = Math.max(0, Number(offsetSec) + rawT);
        if (lines.length && lines[lines.length - 1].text.toLowerCase() === text.toLowerCase() && Math.abs(t - lines[lines.length - 1].t) < 2) {
          continue;
        }
        lines.push({ t, text });
      }

      if (!lines.length && result && result.text) {
        const fallback = cleanText(result.text);
        if (fallback) lines.push({ t: Math.max(0, Number(offsetSec)), text: fallback });
      }

      sendProgress({ status: 'done', progress: 100, backend: backendLabel });
      return { lines, model, backend: backendLabel };
    } catch (err) {
      console.error('Local transcription failed:', err);
      return { error: err && err.message ? err.message : 'Transcription failed' };
    }
  });
};
