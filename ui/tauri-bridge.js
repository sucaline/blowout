// Tauri v2 bridge: exposes the exact `window.boost` API expected by renderer.js,
// runs the live Web Audio DSP chain for local audio files, and synchronizes the native
// child WebView2 browser slot with `#stage`.
(() => {
  if (!window.__TAURI__) return;

  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;

  // ---------- Local <audio> DSP chain (same graph as guest.js) ----------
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

  const isLinux = /Linux/.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);
  const webkitAudio = isLinux ? makeWebkitAudio('pitch-worklet.js') : null;

  let ctx = null;
  let input, shelf, drive, shaper, master, preClip, postClip, outTap, appliedCurve;
  const hooked = new Set();
  const retimed = new WeakSet();
  const meterListeners = new Set();
  const trackListeners = new Set();
  const pcmListeners = new Set();

  // Stream high-frequency meter/track/pcm updates over a single native localhost WebSocket
  // instead of 25 Hz Tauri invoke() calls (eliminates WebView2 custom-protocol/ExecuteScript RAM leaks).
  let uiWs = null;
  let uiWsUrl = '';
  let uiWsTimer = 0;
  function sendUiVis() {
    if (uiWs && uiWs.readyState === 1) {
      uiWs.send(JSON.stringify({ type: 'vis', hidden: Boolean(document.hidden) }));
    }
  }
  async function connectUiStream() {
    clearTimeout(uiWsTimer);
    try {
      if (!uiWsUrl) uiWsUrl = await invoke('boost_ws_url');
      if (!uiWsUrl) throw new Error('missing ws url');
      const sock = new WebSocket(uiWsUrl);
      uiWs = sock;
      sock.onopen = () => sendUiVis();
      sock.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === 'meter' && msg.meter) {
          for (const cb of meterListeners) cb(msg.meter);
        } else if (msg.type === 'track' && msg.track) {
          for (const cb of trackListeners) cb(msg.track);
        } else if (msg.type === 'pcm' && msg.pcm) {
          for (const cb of pcmListeners) cb(msg.pcm);
        }
      };
      sock.onclose = () => {
        if (uiWs === sock) uiWs = null;
        uiWsTimer = setTimeout(connectUiStream, 1200);
      };
      sock.onerror = () => {};
    } catch {
      uiWsTimer = setTimeout(connectUiStream, 1500);
    }
  }
  document.addEventListener('visibilitychange', sendUiVis);
  connectUiStream();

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
    if (webkitAudio) {
      const speed = Math.min(4, Math.max(0.25, Number(params.speed) || 1));
      webkitAudio.route(ctx, input, shelf, params.keepPitch === false ? speed : 1);
    }
  }

  function applyRate(el) {
    const speed = Math.min(4, Math.max(0.25, Number(params.speed) || 1));
    // WebKitGTK must always keep the pitch; apply() shifts it back when that is unwanted
    const keep = Boolean(webkitAudio) || params.keepPitch !== false;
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

  function hookLocal() {
    const el = document.getElementById('local');
    if (!el) return;
    if (!hooked.has(el)) {
      hooked.add(el);
      if (!ctx) build();
      try {
        const source = ctx.createMediaElementSource(el);
        source.connect(input);
        if (webkitAudio) webkitAudio.watch(el, source, ctx);
      } catch {
        return;
      }
      const wake = () => { if (ctx.state !== 'running') ctx.resume().catch(() => {}); };
      el.addEventListener('play', wake);
      el.addEventListener('playing', wake);
    }
    applyRate(el);
  }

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
    return { bars, peak, rms: Math.sqrt(sum / outData.length), outPeak, role: 'host' };
  }

  let localMeterTimer = 0;
  function syncLocalMeter() {
    const el = document.getElementById('local');
    if (el && el.src && !el.paused && !el.ended) {
      hookLocal();
      if (!localMeterTimer) {
        localMeterTimer = setInterval(() => {
          const mEl = document.getElementById('local');
          if (!ctx || !mEl || mEl.paused || mEl.ended) {
            if (wasActive) {
              const zero = { bars: new Array(BARS).fill(0), peak: 0, rms: 0, role: 'host' };
              for (const cb of meterListeners) cb(zero);
              wasActive = false;
            }
            clearInterval(localMeterTimer);
            localMeterTimer = 0;
            return;
          }
          if (mEl.readyState > 2 && !document.hidden) {
            const m = measure();
            for (const cb of meterListeners) cb(m);
            wasActive = true;
          }
        }, 45);
      }
    }
  }
  const attachLocalWatch = () => {
    const el = document.getElementById('local');
    if (!el) return;
    el.addEventListener('play', syncLocalMeter);
    el.addEventListener('playing', syncLocalMeter);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attachLocalWatch, { once: true });
  else attachLocalWatch();

  function bytesToBase64(pcm) {
    if (typeof pcm === 'string') return pcm;
    const bytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm.buffer || pcm);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  // ---------- Native Child WebView2 Proxy for `#view` & `#yt-video-slot` ----------
  function getStageBounds() {
    const stage = document.getElementById('stage');
    if (!stage) return { x: 0, y: 0, width: 1, height: 1, visible: false };
    const r = stage.getBoundingClientRect();
    const viewMode = stage.dataset.view;
    if (viewMode === 'yt' && stage.dataset.ytWatch === '1') {
      const slot = document.getElementById('yt-video-slot');
      const body = document.getElementById('yt-body');
      if (slot && !slot.hidden) {
        const sr = slot.getBoundingClientRect();
        const clip = body ? body.getBoundingClientRect() : r;
        const left = Math.max(sr.left, clip.left);
        const top = Math.max(sr.top, clip.top);
        const right = Math.min(sr.right, clip.right);
        const bottom = Math.min(sr.bottom, clip.bottom);
        const w = Math.round(right - left);
        const h = Math.round(bottom - top);
        if (w > 40 && h > 40) {
          return {
            x: Math.round(left),
            y: Math.round(top),
            width: w,
            height: h,
            visible: true,
          };
        }
      }
      return { x: 0, y: 0, width: 1, height: 1, visible: false };
    }
    const isSignin = viewMode === 'ytm-signin';
    const topOffset = isSignin ? 52 : 0;
    return {
      x: Math.round(r.left),
      y: Math.round(r.top + topOffset),
      width: Math.max(1, Math.round(r.width)),
      height: Math.max(1, Math.round(r.height - topOffset)),
      visible: viewMode === 'web' || isSignin,
    };
  }

  let boundsTimer = 0;
  let boundsRaf = 0;
  let lastBoundsKey = '';
  function pushBounds() {
    const b = getStageBounds();
    const key = b.visible ? `1:${b.x},${b.y},${b.width},${b.height}` : '0';
    if (key === lastBoundsKey) return;
    lastBoundsKey = key;
    invoke('web_bounds', { bounds: b }).catch(() => {});
  }
  function syncBounds(immediate = false) {
    clearTimeout(boundsTimer);
    if (immediate) {
      if (!boundsRaf) {
        boundsRaf = requestAnimationFrame(() => {
          boundsRaf = 0;
          pushBounds();
        });
      }
      return;
    }
    boundsTimer = setTimeout(pushBounds, 16);
  }

  function setupViewProxy() {
    const viewEl = document.getElementById('view');
    const stage = document.getElementById('stage');
    if (!viewEl || !stage) return;

    let currentUrl = 'about:blank';
    Object.defineProperty(viewEl, 'src', {
      get: () => currentUrl,
      set: (url) => {
        currentUrl = url;
        if (url && url !== 'about:blank') {
          invoke('web_open', { url, bounds: getStageBounds() }).catch(() => {});
        }
      },
      configurable: true,
    });
    viewEl.canGoBack = () => true;
    viewEl.goBack = () => { invoke('web_back').catch(() => {}); };
    viewEl.getURL = () => currentUrl;

    new ResizeObserver(() => syncBounds()).observe(stage);
    new MutationObserver(() => syncBounds()).observe(stage, { attributes: true, attributeFilter: ['data-view', 'data-yt-watch'] });
    window.addEventListener('resize', () => syncBounds());
    const ytBody = document.getElementById('yt-body');
    if (ytBody) {
      ytBody.addEventListener('scroll', () => syncBounds(true), { passive: true });
      new ResizeObserver(() => syncBounds()).observe(ytBody);
    }

    listen('web:url', (ev) => {
      currentUrl = ev.payload || currentUrl;
      const e = new Event('did-navigate');
      e.url = currentUrl;
      e.isMainFrame = true;
      viewEl.dispatchEvent(e);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupViewProxy, { once: true });
  } else {
    setupViewProxy();
  }

  // ---------- Expose identical `window.boost` API ----------
  window.boost = {
    isLinux,
    setParams: (next) => {
      params = next || NEUTRAL;
      apply(false);
      const local = document.getElementById('local');
      if (local && local.src) applyRate(local);
      invoke('boost_set_params', { params }).catch(() => {});
    },
    pause: (target) => { invoke('boost_pause', { target }).catch(() => {}); },
    control: (action, time, target) => {
      invoke('boost_control', { action, time: time ?? null, target }).catch(() => {});
    },
    linked: () => invoke('boost_linked').catch(() => false),
    adblock: (on) => invoke('player_adblock', { on }).catch(() => null),
    onOpened: (cb) => {
      const check = async () => {
        const opened = await invoke('take_opened').catch(() => null);
        if (!opened) return;
        if (opened.url) cb(opened);
        else cb({ file: new File([await invoke('read_opened')], opened.name) });
      };
      listen('app:opened', check);
      check();
    },
    showExtension: () => { invoke('boost_show_extension').catch(() => {}); },
    showCookiesFolder: () => { invoke('boost_show_cookies_folder').catch(() => {}); },
    appSettings: (settings) => { invoke('app_settings', { settings }).catch(() => {}); },
    discordConfig: (config) => { invoke('discord_config', { config }).catch(() => {}); },
    discordPresence: (presence) => { invoke('discord_presence', { presence }).catch(() => {}); },
    discordState: () => invoke('discord_state').catch(() => 'off'),
    onDiscordState: (cb) => { listen('discord:state', (e) => cb(e.payload)); },
    onLink: (cb) => { listen('boost:link', (e) => cb(Boolean(e.payload))); },
    onMeter: (cb) => { meterListeners.add(cb); },
    onTrack: (cb) => { trackListeners.add(cb); },
    lyrics: (track) => invoke('lyrics_get', { track }).catch(() => null),
    translate: (lines, lang) => invoke('lyrics_translate', { lines, lang }).catch(() => null),
    clearLyricsCache: () => invoke('lyrics_clear').catch(() => {}),
    transcribe: (payload) => invoke('transcribe_audio', {
      payload: {
        pcm: bytesToBase64(payload.pcm),
        model: payload.model || 'auto',
        device: payload.device || 'auto',
        language: payload.language || 'auto',
        title: payload.title || '',
        artist: payload.artist || '',
        offsetSec: payload.offsetSec || 0,
      },
    }).catch((err) => ({ error: String(err) })),
    transcribeUrl: (payload) => invoke('transcribe_url', {
      payload: {
        url: payload.url || '',
        art: payload.art || '',
        title: payload.title || '',
        artist: payload.artist || '',
        model: payload.model || 'auto',
        device: payload.device || 'auto',
        language: payload.language || 'auto',
        cookies: payload.cookies || 'auto',
      },
    }).catch((err) => ({ error: String(err) })),
    onTranscribeProgress: (cb) => { listen('transcribe:progress', (e) => cb(e.payload)); },
    unloadTranscriber: () => invoke('transcribe_unload').catch(() => {}),
    setCapture: (active, target) => { invoke('boost_capture', { active: Boolean(active), target }).catch(() => {}); },
    onPcm: (cb) => { pcmListeners.add(cb); },
    ytmInit: () => invoke('ytm_init').catch((err) => ({ error: String(err) })),
    ytmSignin: () => invoke('ytm_signin', { bounds: getStageBounds() }).catch((err) => ({ error: String(err) })),
    ytmSignout: () => invoke('ytm_signout').catch(() => {}),
    ytmAuthState: () => invoke('ytm_auth_state').catch(() => ({ signedIn: false, ready: false })),
    onYtmAuth: (cb) => { listen('ytm:auth', (e) => cb(e.payload)); },
    ytmRpc: (action, payload = {}) => invoke('ytm_rpc', { action, payload }).catch((err) => ({ error: String(err) })),
    ytInit: () => invoke('yt_init').catch((err) => ({ error: String(err) })),
    ytSignin: () => invoke('yt_signin', { bounds: getStageBounds() }).catch((err) => ({ error: String(err) })),
    ytRpc: (action, payload = {}) => invoke('yt_rpc', { action, payload }).catch((err) => ({ error: String(err) })),
    hctScheme: (hex, dark = true) => invoke('hct_scheme', { hex, dark }).catch(() => null),
    dspPresets: () => invoke('dsp_presets').catch(() => []),
    resolveInput: (raw, activeView, ytInApp, ytmInApp) =>
      invoke('dsp_resolve_input', { raw, activeView, ytInApp, ytmInApp }).catch(() => null),
    syncBounds: (immediate = false) => syncBounds(immediate),
  };
})();
