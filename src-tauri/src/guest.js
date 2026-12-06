// Injected into the embedded Tauri WebView2 player (YouTube, YouTube Music, Spotify).
// Runs the exact BLOWOUT live Web Audio DSP chain and talks to the Rust backend over
// 127.0.0.1:38765 using the per-session token — keeping third-party sites completely sandboxed.
(() => {
  if (window !== window.top || window.__blowoutGuest) return;
  window.__blowoutGuest = true;

  const TOKEN = '__BLOWOUT_TOKEN__';
  const NEUTRAL = { on: false, bass: 0, freq: 120, loud: 0, clip: 'hard', out: 1, speed: 1, keepPitch: true };
  let params = { ...NEUTRAL };

  function makeCurve(fn) {
    const n = 4097;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) curve[i] = fn((i / (n - 1)) * 2 - 1);
    return curve;
  }
  const CURVES = {
    hard: new Float32Array([-1, 1]),
    soft: makeCurve((x) => {
      const a = Math.abs(x);
      const y = a <= 0.5 ? a : 0.5 + 0.4 * Math.tanh((a - 0.5) / 0.4);
      return Math.sign(x) * y;
    }),
    square: makeCurve((x) => Math.tanh(40 * x)),
  };

  let ctx = null;
  let input, shelf, drive, shaper, master, preClip, postClip, outTap, appliedCurve;
  const hooked = new Set();
  const retimed = new WeakSet();

  function build() {
    ctx = new AudioContext();
    input = ctx.createGain();
    shelf = ctx.createBiquadFilter();
    shelf.type = 'lowshelf';
    drive = ctx.createGain();
    shaper = ctx.createWaveShaper();
    master = ctx.createGain();
    preClip = ctx.createAnalyser();
    preClip.fftSize = 2048;
    postClip = ctx.createAnalyser();
    postClip.fftSize = 4096;
    postClip.smoothingTimeConstant = 0.6;
    outTap = ctx.createAnalyser();
    outTap.fftSize = 2048;

    input.connect(shelf).connect(drive).connect(shaper).connect(master).connect(ctx.destination);
    drive.connect(preClip);
    shaper.connect(postClip);
    master.connect(outTap);
    apply(true);
  }

  function apply(instant) {
    if (!ctx) return;
    const on = params.on;
    const set = (p, v) => {
      if (instant) p.value = v;
      else p.setTargetAtTime(v, ctx.currentTime, 0.02);
    };
    set(shelf.frequency, params.freq);
    set(shelf.gain, on ? params.bass : 0);
    set(drive.gain, on ? 10 ** (params.loud / 20) : 1);
    set(master.gain, on ? params.out : 1);
    const curve = on ? CURVES[params.clip] || CURVES.hard : null;
    if (curve !== appliedCurve) {
      shaper.curve = curve;
      appliedCurve = curve;
    }
  }

  function applyRate(el) {
    const speed = Math.min(4, Math.max(0.25, Number(params.speed) || 1));
    const keep = params.keepPitch !== false;
    if (speed === 1) {
      if (!retimed.has(el)) return;
      retimed.delete(el);
      el.preservesPitch = true;
      if ('webkitPreservesPitch' in el) el.webkitPreservesPitch = true;
      el.defaultPlaybackRate = 1;
      el.playbackRate = 1;
      return;
    }
    retimed.add(el);
    if (el.preservesPitch !== keep) el.preservesPitch = keep;
    if ('webkitPreservesPitch' in el && el.webkitPreservesPitch !== keep) el.webkitPreservesPitch = keep;
    if (Math.abs(el.defaultPlaybackRate - speed) > 0.001) el.defaultPlaybackRate = speed;
    if (Math.abs(el.playbackRate - speed) > 0.001) el.playbackRate = speed;
  }

  function applyAllRates() {
    for (const el of new Set([...document.querySelectorAll('video, audio'), ...hooked])) applyRate(el);
  }

  function hook(el) {
    if (hooked.has(el)) return;
    hooked.add(el);
    if (!ctx) build();
    try {
      ctx.createMediaElementSource(el).connect(input);
    } catch {
      return;
    }
    const wake = () => { if (ctx.state !== 'running') ctx.resume().catch(() => {}); };
    el.addEventListener('play', wake);
    el.addEventListener('playing', wake);
    for (const ev of ['play', 'playing', 'pause', 'seeked', 'loadedmetadata', 'durationchange', 'ratechange', 'ended']) {
      el.addEventListener(ev, () => reportTrack());
    }
    wake();
  }

  // Catch detached <audio> elements (e.g. Spotify) and MediaSession handlers
  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    try { hook(this); } catch {}
    return origPlay.apply(this, arguments);
  };
  const handlers = {};
  if (window.MediaSession && MediaSession.prototype.setActionHandler) {
    const origSet = MediaSession.prototype.setActionHandler;
    MediaSession.prototype.setActionHandler = function (action, handler) {
      handlers[action] = handler;
      return origSet.apply(this, arguments);
    };
  }
  const act = (action, seekTime) => {
    if (!handlers[action]) return false;
    try { handlers[action]({ action, seekTime }); return true; } catch { return false; }
  };

  // Trigger instant track push when the site swaps MediaSession metadata on song switch
  let lastUrl = '';
  let clickedAt = 0;
  let lastMetaKey = '';
  let metaSwitchedAt = 0;
  function reportTrack() {
    if (location.href !== lastUrl && location.href !== 'about:blank') {
      lastUrl = location.href;
      send({ type: 'nav', url: lastUrl });
    }
    const info = navigator.mediaSession && navigator.mediaSession.metadata;
    if (!info || !info.title) return;
    const key = `${info.title}\n${info.artist || ''}`;
    if (key !== lastMetaKey) {
      lastMetaKey = key;
      metaSwitchedAt = Date.now();
    }
    const el = playing();
    const mp = document.querySelector('#movie_player');
    const mpDur = mp && typeof mp.getDuration === 'function' ? Number(mp.getDuration()) : 0;
    const mpTime = mp && typeof mp.getCurrentTime === 'function' ? Number(mp.getCurrentTime()) : NaN;
    const mpState = mp && typeof mp.getPlayerState === 'function' ? Number(mp.getPlayerState()) : NaN;
    const dur = Number.isFinite(mpDur) && mpDur > 0 ? mpDur : (el && Number.isFinite(el.duration) ? el.duration : 0);
    let curTime = Number.isFinite(mpTime) && mpTime >= 0 && mpDur > 0 ? mpTime : (el ? el.currentTime : 0);
    let paused = mpState === 1 ? false : (mpState === 2 || mpState === 0 ? true : (!el || el.paused));
    // Right after metadata changes, sites briefly keep the previous song's tail currentTime
    if (Date.now() - metaSwitchedAt < 1400 && (
      (el && (el.readyState < 2 || el.seeking))
      || (dur > 10 && curTime > dur - 3.0)
    )) {
      curTime = 0;
      paused = true;
    }
    const art = info.artwork && info.artwork.length ? info.artwork[info.artwork.length - 1].src : '';
    let trackUrl = location.href;
    try {
      const vid = mp && typeof mp.getVideoData === 'function' ? mp.getVideoData().video_id : '';
      if (vid) trackUrl = `https://www.youtube.com/watch?v=${vid}`;
    } catch {}
    send({
      type: 'track',
      track: {
        title: info.title,
        artist: info.artist || '',
        album: info.album || '',
        art,
        url: trackUrl,
        time: curTime,
        duration: dur,
        paused,
        rate: el ? el.playbackRate : 1,
        host: location.host,
        clicked: Date.now() - clickedAt < 5000,
      },
    });
  }

  const playing = () => {
    const mpVideo = document.querySelector('#movie_player video');
    if (mpVideo && mpVideo.isConnected) return mpVideo;
    let fallback = null;
    for (const el of [...hooked]) {
      if (!el.isConnected && el.paused && el.ended) { hooked.delete(el); continue; }
      if (!el.paused && !el.ended) return el;
      if (el.currentTime > 0) fallback = el;
    }
    return fallback;
  };

  // WebSocket bridge back to native Rust LinkHub
  let ws = null;
  const send = (obj) => {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  };

  function toBase64(int16) {
    const bytes = new Uint8Array(int16.buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  let capProc = null, capSink = null, capBuf = [], capStart = 0, capCarry = 0;
  function stopCapture() {
    if (capProc) {
      try { input && input.disconnect(capProc); } catch {}
      try { capProc.disconnect(); } catch {}
      capProc.onaudioprocess = null;
      capProc = null;
    }
    if (capSink) { try { capSink.disconnect(); } catch {} capSink = null; }
    capBuf = [];
    capCarry = 0;
  }
  function startCapture() {
    stopCapture();
    if (!ctx) build();
    const cur = playing();
    capStart = cur ? cur.currentTime : 0;
    const ratio = ctx.sampleRate / 16000;
    capProc = ctx.createScriptProcessor(4096, 2, 1);
    capSink = ctx.createGain();
    capSink.gain.value = 0;
    capProc.onaudioprocess = (ev) => {
      const el = playing();
      if (!el || el.paused || el.ended) return;
      if (capBuf.length === 0) capStart = el.currentTime;
      const inBuf = ev.inputBuffer;
      const ch0 = inBuf.getChannelData(0);
      const ch1 = inBuf.numberOfChannels > 1 ? inBuf.getChannelData(1) : null;
      let pos = capCarry;
      while (pos < ch0.length) {
        const start = Math.floor(pos);
        const end = Math.min(ch0.length, Math.max(start + 1, Math.ceil(pos + ratio)));
        let sum = 0;
        for (let k = start; k < end; k++) {
          sum += ch1 ? (ch0[k] + ch1[k]) * 0.5 : ch0[k];
        }
        const s = Math.max(-1, Math.min(1, sum / (end - start)));
        capBuf.push((s * 32767) | 0);
        pos += ratio;
      }
      capCarry = pos - ch0.length;
      if (capBuf.length >= 16000 * 3) {
        const pcm = Int16Array.from(capBuf);
        const startTime = capStart;
        capBuf = [];
        capStart = el.currentTime;
        send({ type: 'pcm', pcm: { pcm: toBase64(pcm), startTime } });
      }
    };
    input.connect(capProc);
    capProc.connect(capSink);
    capSink.connect(ctx.destination);
  }

  function connect() {
    try {
      const sock = new WebSocket(`ws://127.0.0.1:38765/?t=${encodeURIComponent(TOKEN)}`);
      ws = sock;
      sock.onopen = () => {
        if (location.href && location.href !== 'about:blank') send({ type: 'nav', url: location.href });
      };
      sock.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === 'params') {
          params = msg.params || NEUTRAL;
          apply(false);
          applyAllRates();
        } else if (msg.type === 'pause') {
          for (const el of hooked) el.pause();
        } else if (msg.type === 'capture') {
          if (msg.active) startCapture();
          else stopCapture();
        } else if (msg.type === 'control') {
          const el = playing();
          const { action, time } = msg;
          if (action === 'next') { act('nexttrack'); setTimeout(reportTrack, 60); setTimeout(reportTrack, 220); }
          else if (action === 'prev') { act('previoustrack'); setTimeout(reportTrack, 60); setTimeout(reportTrack, 220); }
          else if (action === 'seek') {
            const mp = document.querySelector('#movie_player');
            if (mp && typeof mp.seekTo === 'function') {
              try { mp.seekTo(time, true); } catch {}
            } else if (el) {
              el.currentTime = time;
            } else {
              act('seekto', time);
            }
            setTimeout(reportTrack, 40);
            setTimeout(reportTrack, 180);
          } else if (action === 'toggle' && el) {
            if (!act(el.paused ? 'play' : 'pause')) {
              if (el.paused) el.play().catch(() => {});
              else el.pause();
            }
            setTimeout(reportTrack, 40);
          }
        }
      };
      sock.onclose = () => { if (ws === sock) ws = null; setTimeout(connect, 1500); };
      sock.onerror = () => {};
    } catch {
      setTimeout(connect, 1500);
    }
  }
  connect();

  // Meter loop (48 log bars)
  const BARS = 48;
  let freqData, timeData, outData, edges, wasActive = false;
  function measure() {
    if (!freqData) {
      freqData = new Uint8Array(postClip.frequencyBinCount);
      timeData = new Float32Array(preClip.fftSize);
      outData = new Float32Array(outTap.fftSize);
      const hzPerBin = ctx.sampleRate / postClip.fftSize;
      edges = [];
      for (let i = 0; i <= BARS; i++) edges.push((30 * (16000 / 30) ** (i / BARS)) / hzPerBin);
    }
    postClip.getByteFrequencyData(freqData);
    preClip.getFloatTimeDomainData(timeData);
    const bars = [];
    for (let i = 0; i < BARS; i++) {
      const from = Math.floor(edges[i]);
      const to = Math.max(from + 1, Math.ceil(edges[i + 1]));
      let top = 0;
      for (let b = from; b < to && b < freqData.length; b++) if (freqData[b] > top) top = freqData[b];
      bars.push(top);
    }
    let peak = 0;
    for (let i = 0; i < timeData.length; i++) {
      const v = Math.abs(timeData[i]);
      if (v > peak) peak = v;
    }
    outTap.getFloatTimeDomainData(outData);
    let sum = 0, outPeak = 0;
    for (let i = 0; i < outData.length; i++) {
      const v = outData[i];
      sum += v * v;
      if (Math.abs(v) > outPeak) outPeak = Math.abs(v);
    }
    return { bars, peak, rms: Math.sqrt(sum / outData.length), outPeak };
  }

  window.addEventListener('pointerdown', () => { clickedAt = Date.now(); }, true);

  setInterval(() => {
    for (const el of document.querySelectorAll('video, audio')) hook(el);
    applyAllRates();
    if (!ctx) return;
    let active = false;
    for (const el of hooked) if (!el.paused && !el.ended && el.readyState > 2) active = true;
    if (active) send({ type: 'meter', meter: measure() });
    else if (wasActive) send({ type: 'meter', meter: { bars: new Array(BARS).fill(0), peak: 0 } });
    wasActive = active;
  }, 40);

  setInterval(reportTrack, 120);
})();
