// Injected into the embedded Tauri player webview (YouTube, YouTube Music, Deezer, Spotify).
// Runs the exact BLOWOUT live Web Audio DSP chain and talks to the Rust backend over
// 127.0.0.1:38765 using the per-session token — keeping third-party sites completely sandboxed.
(() => {
  if (window !== window.top || window.__blowoutGuest) return;
  window.__blowoutGuest = true;

  // Keep YouTube & YouTube Music thinking the tab is always visible so background playback never stalls.
  try {
    if (location.host === 'music.youtube.com' || location.host === 'www.youtube.com') {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    }
  } catch {}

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

  // WebKitGTK fixes from ui/webkit-audio.js; lib.rs fills this in on Linux only
  const webkitAudio = null /*__BLOWOUT_WEBKIT_AUDIO__*/;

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

  function applyAllRates() {
    for (const el of new Set([...document.querySelectorAll('video, audio'), ...hooked])) applyRate(el);
  }

  function hook(el) {
    if (hooked.has(el)) return;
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
    for (const ev of ['play', 'playing', 'pause', 'seeked', 'loadedmetadata', 'durationchange', 'ratechange', 'ended']) {
      el.addEventListener(ev, () => reportTrack());
    }
    el.addEventListener('timeupdate', () => {
      if (!loopTrack || el !== playing()) return;
      const mp = document.querySelector('#movie_player');
      maybeLoopTrack(mp, el, el.duration, el.currentTime, el.paused, el.ended);
    });
    el.addEventListener('ended', () => {
      if (!loopTrack || el !== playing()) return;
      const mp = document.querySelector('#movie_player');
      maybeLoopTrack(mp, el, el.duration, el.duration || el.currentTime, false, true);
    }, true);
    wake();
  }

  // Catch detached <audio> elements (e.g. Spotify) and MediaSession handlers
  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    try { hook(this); } catch {}
    return origPlay.apply(this, arguments);
  };
  // YouTube Music asks "leave this page?" mid-song, which would block switching source in the app
  window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);

  // Players like Deezer build `new Audio()` elements that never enter the page and can start without
  // a call to our play(). Follow every media element from birth.
  const follow = (el) => {
    // Deezer's previews come from its CDN, which allows this; without it Web Audio gets silence
    if (/(^|\.)deezer\.com$/.test(location.hostname)) el.crossOrigin = 'anonymous';
    el.addEventListener('play', () => { try { hook(el); } catch {} });
    return el;
  };
  const NativeAudio = window.Audio;
  window.Audio = new Proxy(NativeAudio, {
    construct: (target, args) => {
      const el = follow(new target());
      if (args.length) el.src = args[0];
      return el;
    },
  });
  const origCreate = Document.prototype.createElement;
  Document.prototype.createElement = function (tag) {
    const el = origCreate.apply(this, arguments);
    return el instanceof HTMLMediaElement ? follow(el) : el;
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
  let prevSongDur = 0;
  let lastReportedDur = 0;
  let loopTrack = false;
  let lastLoopKickAt = 0;
  let lockedVideoId = '';
  let userSwitchUntil = 0;
  let lastSnapBackAt = 0;
  let maxPosSeen = 0;
  let maxPosDur = 0;
  let reachedEndAt = 0;
  let hookedMp = null;

  function getCurrentVideoId(mp) {
    try {
      const p = mp || document.querySelector('#movie_player');
      const vid = p && typeof p.getVideoData === 'function' ? p.getVideoData().video_id : '';
      if (vid) return String(vid);
    } catch {}
    const m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(location.search || '');
    return m ? m[1] : '';
  }

  function ensureMpLoopHook(mp) {
    if (!mp || mp === hookedMp || typeof mp.addEventListener !== 'function') return;
    hookedMp = mp;
    try {
      mp.addEventListener('onStateChange', (st) => {
        if (!loopTrack) return;
        if (Number(st) === 0) {
          const el = playing();
          maybeLoopTrack(mp, el, 0, 0, false, true);
        }
      });
    } catch {}
  }

  function getYtmRepeatMode() {
    if (location.host !== 'music.youtube.com') return null;
    const bar = document.querySelector('ytmusic-player-bar');
    if (!bar) return null;
    const candidates = [
      bar.getAttribute && bar.getAttribute('repeat-mode'),
      bar.repeatMode,
      bar.store && typeof bar.store.getState === 'function' && bar.store.getState()?.queue?.repeatMode,
    ];
    for (const c of candidates) {
      if (c === 'NONE' || c === 'ALL' || c === 'ONE') return c;
    }
    return null;
  }

  function syncYtmNativeRepeat(wantLoop) {
    if (location.host !== 'music.youtube.com') return false;
    const bar = document.querySelector('ytmusic-player-bar');
    if (!bar) return false;
    const target = wantLoop ? 'ONE' : 'NONE';
    if (getYtmRepeatMode() === target) return true;
    try {
      if (bar.store && typeof bar.store.dispatch === 'function') {
        bar.store.dispatch({ type: 'SET_REPEAT', payload: target });
        if (getYtmRepeatMode() === target) return true;
      }
    } catch {}
    const btn = bar.querySelector('.repeat button') || bar.querySelector('.repeat');
    if (!btn) return false;
    let tries = 0;
    const step = () => {
      if (loopTrack !== wantLoop) return;
      if (getYtmRepeatMode() === target || tries >= 3) return;
      tries++;
      try { btn.click(); } catch {}
      setTimeout(step, 90);
    };
    step();
    return true;
  }

  function resolveLoopDur(mp, el, fallbackDur) {
    const mpDur = mp && typeof mp.getDuration === 'function' ? Number(mp.getDuration()) : 0;
    const elDur = el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    // Only let el.duration trim a rounded-up mp.getDuration() when they agree within 2.5s;
    // otherwise ignore short MSE chunk durations so we never rewind mid-song!
    if (mpDur > 4) {
      if (elDur > 4 && Math.abs(mpDur - elDur) <= 2.5) return Math.min(elDur, mpDur);
      return mpDur;
    }
    if (elDur > 4) return elDur;
    return Number.isFinite(fallbackDur) && fallbackDur > 4 ? fallbackDur : 0;
  }

  function maybeLoopTrack(mp, el, dur, curTime, paused, ended = false) {
    if (!loopTrack) return false;
    const hasMp = Boolean(mp && typeof mp.seekTo === 'function');
    const loopDur = resolveLoopDur(mp, el, dur);
    if (!(loopDur > 6)) return false;
    const mpTime = mp && typeof mp.getCurrentTime === 'function' ? Number(mp.getCurrentTime()) : NaN;
    const elTime = el && Number.isFinite(el.currentTime) ? el.currentTime : 0;
    const pos = hasMp && Number.isFinite(mpTime) && mpTime >= 0 ? mpTime : (Number.isFinite(curTime) ? curTime : elTime);
    const mpState = mp && typeof mp.getPlayerState === 'function' ? Number(mp.getPlayerState()) : NaN;
    const isEnded = Boolean(ended || mpState === 0 || (el && el.ended));
    if (!isEnded && paused) return false;
    // Track how far into the real song duration playback has genuinely progressed
    if (pos <= loopDur + 2 && pos > maxPosSeen) {
      maxPosSeen = pos;
      maxPosDur = loopDur;
    }
    const nearEndFloor = Math.max(3, loopDur - 5);
    if (maxPosSeen >= nearEndFloor) reachedEndAt = Date.now();
    // Hard safety invariant: NEVER rewind a song that has not genuinely reached its final 5 seconds
    if (maxPosSeen < nearEndFloor) return false;
    const nativeOne = getYtmRepeatMode() === 'ONE';
    const rate = Math.max(0.5, Number(el && el.playbackRate) || 1);
    const lead = nativeOne ? Math.max(0.28, 0.25 * rate) : Math.max(0.75, 0.55 * rate);
    if (!isEnded && pos < loopDur - lead) return false;
    const now = Date.now();
    if (now - lastLoopKickAt < 1200) return false;
    lastLoopKickAt = now;
    maxPosSeen = 0;
    reachedEndAt = now;
    try {
      if (hasMp) {
        mp.seekTo(0, true);
        if (typeof mp.playVideo === 'function') mp.playVideo();
        setTimeout(() => {
          try {
            if (!loopTrack) return;
            const st = typeof mp.getPlayerState === 'function' ? Number(mp.getPlayerState()) : NaN;
            if (st === 2 || st === 0 || st === 5) mp.playVideo();
          } catch {}
        }, 180);
      } else if (el) {
        el.currentTime = 0;
        el.play().catch(() => {});
      }
    } catch {}
    return true;
  }
  function reportTrack() {
    if (location.href !== lastUrl && location.href !== 'about:blank') {
      lastUrl = location.href;
      send({ type: 'nav', url: lastUrl });
    }
    const info = navigator.mediaSession && navigator.mediaSession.metadata;
    if (!info || !info.title) return;
    const key = `${info.title}\n${info.artist || ''}`;
    if (key !== lastMetaKey) {
      prevSongDur = lastReportedDur;
      lastMetaKey = key;
      metaSwitchedAt = Date.now();
      if (loopTrack) setTimeout(() => syncYtmNativeRepeat(true), 200);
    }
    const el = playing();
    const mp = document.querySelector('#movie_player');
    ensureMpLoopHook(mp);
    const curVid = getCurrentVideoId(mp);
    if (loopTrack && curVid) {
      if (!lockedVideoId) {
        lockedVideoId = curVid;
      } else if (curVid !== lockedVideoId) {
        const now = Date.now();
        const manualSwitch = now < userSwitchUntil || now - clickedAt < 4500;
        const justFinishedTrack = (now - reachedEndAt < 4500) || (maxPosDur > 6 && maxPosSeen >= maxPosDur - 8);
        if (manualSwitch || !justFinishedTrack) {
          // User switched songs (or track changed mid-song) — lock onto the new song cleanly
          lockedVideoId = curVid;
          maxPosSeen = 0;
          maxPosDur = 0;
          reachedEndAt = 0;
        } else if (now - lastSnapBackAt > 3000) {
          // Song actually hit its end and YTM's queue auto-advanced despite Loop ON — snap back ONCE
          lastSnapBackAt = now;
          maxPosSeen = 0;
          reachedEndAt = 0;
          try {
            if (mp && typeof mp.loadVideoById === 'function') {
              mp.loadVideoById(lockedVideoId, 0);
              if (typeof mp.playVideo === 'function') mp.playVideo();
            } else if (mp && typeof mp.previousVideo === 'function') {
              mp.previousVideo();
            }
            syncYtmNativeRepeat(true);
          } catch {}
          return;
        }
      }
    }
    const mpDur = mp && typeof mp.getDuration === 'function' ? Number(mp.getDuration()) : 0;
    const mpTime = mp && typeof mp.getCurrentTime === 'function' ? Number(mp.getCurrentTime()) : NaN;
    const mpState = mp && typeof mp.getPlayerState === 'function' ? Number(mp.getPlayerState()) : NaN;
    let dur = Number.isFinite(mpDur) && mpDur > 0 ? mpDur : (el && Number.isFinite(el.duration) ? el.duration : 0);
    let curTime = Number.isFinite(mpTime) && mpTime >= 0 && mpDur > 0 ? mpTime : (el ? el.currentTime : 0);
    let paused = mpState === 1 ? false : (mpState === 2 || mpState === 0 ? true : (!el || el.paused));
    // Right after metadata changes, players briefly keep the previous song's tail time & duration
    const justSwitched = Date.now() - metaSwitchedAt < 1400;
    if (justSwitched && (
      (el && (el.readyState < 2 || el.seeking))
      || (dur > 10 && curTime > dur - 3.0)
      || (prevSongDur > 0 && Math.abs(dur - prevSongDur) < 0.2 && curTime > 5)
    )) {
      curTime = 0;
      dur = 0;
      paused = true;
    }
    if (dur > 0) lastReportedDur = dur;
    // Never set HTMLMediaElement.loop on YouTube's MSE #movie_player video (it desyncs YouTube's internal player clock after 1-2 loops)
    const hasMp = Boolean(mp && typeof mp.seekTo === 'function');
    if (el) el.loop = hasMp ? false : loopTrack;
    const ended = mpState === 0 || Boolean(el && el.ended);
    if (maybeLoopTrack(mp, el, dur, curTime, paused, ended)) {
      curTime = 0;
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

  // WebKitGTK blocks ws:// from https pages, so on Linux lib.rs adds a native message channel
  // instead: this handler for messages out, __blowoutReceive for messages in.
  function connectNative(port) {
    const sock = { readyState: 1, send: (text) => port.postMessage(`${TOKEN}\n${text}`) };
    Object.defineProperty(window, '__blowoutReceive', { value: (text) => sock.onmessage({ data: text }) });
    setTimeout(() => {
      sock.send('{"type":"hello"}');
      sock.onopen();
    });
    return sock;
  }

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
      const port = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.blowout;
      const sock = port ? connectNative(port) : new WebSocket(`ws://127.0.0.1:38765/?t=${encodeURIComponent(TOKEN)}`);
      ws = sock;
      sock.onopen = () => {
        if (location.href && location.href !== 'about:blank') send({ type: 'nav', url: location.href });
        reportYtmAuth(true);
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
        } else if (msg.type === 'ytm_req') {
          handleYtmRequest(msg.id, msg.action, msg.payload || {});
        } else if (msg.type === 'control') {
          const el = playing();
          const mp = document.querySelector('#movie_player');
          const { action, time } = msg;
          if (action === 'next') {
            userSwitchUntil = Date.now() + 5000;
            lockedVideoId = '';
            maxPosSeen = 0;
            reachedEndAt = 0;
            if (!act('nexttrack')) {
              const btn = document.querySelector('ytmusic-player-bar .next-button, .ytp-next-button');
              if (btn) btn.click();
              else if (mp && typeof mp.nextVideo === 'function') mp.nextVideo();
            }
            setTimeout(reportTrack, 80);
            setTimeout(reportTrack, 260);
          } else if (action === 'prev') {
            userSwitchUntil = Date.now() + 5000;
            lockedVideoId = '';
            maxPosSeen = 0;
            reachedEndAt = 0;
            if (!act('previoustrack')) {
              const btn = document.querySelector('ytmusic-player-bar .previous-button, .ytp-prev-button');
              if (btn) btn.click();
              else if (mp && typeof mp.previousVideo === 'function') mp.previousVideo();
            }
            setTimeout(reportTrack, 80);
            setTimeout(reportTrack, 260);
          } else if (action === 'seek') {
            if (Number(time) < maxPosSeen) {
              maxPosSeen = Math.max(0, Number(time) || 0);
              reachedEndAt = 0;
            }
            if (mp && typeof mp.seekTo === 'function') {
              try { mp.seekTo(time, true); } catch {}
            } else if (el) {
              el.currentTime = time;
            } else {
              act('seekto', time);
            }
            setTimeout(reportTrack, 40);
            setTimeout(reportTrack, 180);
          } else if (action === 'loop') {
            const wasLooping = loopTrack;
            loopTrack = Boolean(time);
            const hasMp = Boolean(mp && typeof mp.seekTo === 'function');
            if (el) el.loop = hasMp ? false : loopTrack;
            if (loopTrack) {
              if (!wasLooping || !lockedVideoId) {
                lockedVideoId = getCurrentVideoId(mp);
                maxPosSeen = 0;
                reachedEndAt = 0;
              }
            } else {
              lockedVideoId = '';
              maxPosSeen = 0;
              reachedEndAt = 0;
            }
            syncYtmNativeRepeat(loopTrack);
          } else if (action === 'toggle') {
            const mpState = mp && typeof mp.getPlayerState === 'function' ? Number(mp.getPlayerState()) : NaN;
            const wantPlay = mpState === 1 ? false : (mpState === 2 || mpState === 5 || mpState === 0 ? true : (!el || el.paused));
            if (wantPlay) {
              if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
              if (mp && typeof mp.playVideo === 'function') {
                try { mp.playVideo(); } catch {}
              }
              if (el) {
                try { el.muted = false; } catch {}
                el.play().catch(() => {});
              }
              const btn = document.querySelector('ytmusic-player-bar #play-pause-button, .ytp-play-button');
              if (btn && (!mp || mpState !== 1) && (!el || el.paused)) {
                setTimeout(() => {
                  const stillPaused = (mp && typeof mp.getPlayerState === 'function' && Number(mp.getPlayerState()) !== 1) || (el && el.paused);
                  if (stillPaused) btn.click();
                }, 120);
              }
            } else {
              if (mp && typeof mp.pauseVideo === 'function') {
                try { mp.pauseVideo(); } catch {}
              }
              if (el && !el.paused) el.pause();
            }
            setTimeout(reportTrack, 60);
            setTimeout(reportTrack, 220);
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

  // ---------- In-App YouTube & YouTube Music Engine (InnerTube + SPA playback) ----------
  const isYtmHost = () => location.host === 'music.youtube.com';
  const isYtHost = () => location.host === 'www.youtube.com';

  function getCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  async function sapisidHash(origin = location.origin) {
    const sid = getCookie('__Secure-3PAPISID') || getCookie('SAPISID');
    if (!sid) return '';
    const ts = Math.floor(Date.now() / 1000);
    const raw = `${ts} ${sid} ${origin}`;
    const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(raw));
    const hex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    return `SAPISIDHASH ${ts}_${hex}`;
  }

  function readYtmCfg(key) {
    try {
      return window.ytcfg && typeof window.ytcfg.get === 'function' ? window.ytcfg.get(key) : undefined;
    } catch {
      return undefined;
    }
  }

  let lastAuthJson = '';
  let cachedProfile = null;
  let profileFetched = false;

  async function fetchAccountProfile() {
    if (profileFetched) return cachedProfile;
    profileFetched = true;
    try {
      const data = isYtHost() ? await ytApi('account/account_menu', {}) : await ytmApi('account/account_menu', {});
      let name = '', handle = '', avatar = '';
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        if (n.activeAccountHeaderRenderer) {
          const h = n.activeAccountHeaderRenderer;
          name = runsText(h.accountName) || name;
          handle = runsText(h.channelHandle) || runsText(h.email) || handle;
          avatar = bestThumb(h.accountPhoto) || avatar;
          return;
        }
        for (const v of Object.values(n)) walk(v);
      };
      walk(data);
      if (name || avatar) cachedProfile = { name, handle, avatar };
    } catch {}
    return cachedProfile;
  }

  function reportYtmAuth(force = false) {
    if (!isYtmHost() && !isYtHost()) return;
    const loggedInCfg = readYtmCfg('LOGGED_IN');
    const hasCookie = Boolean(getCookie('__Secure-3PAPISID') || getCookie('SAPISID'));
    const ready = Boolean(readYtmCfg('INNERTUBE_API_KEY'));
    const signedIn = loggedInCfg === true || (loggedInCfg !== false && hasCookie && ready);
    const imgEl = document.querySelector('ytmusic-settings-button img, #avatar-btn img');
    const domAvatar = imgEl && imgEl.src ? imgEl.src : '';
    const payload = {
      signedIn,
      ready,
      host: location.host,
      name: (cachedProfile && cachedProfile.name) || '',
      handle: (cachedProfile && cachedProfile.handle) || '',
      avatar: (cachedProfile && cachedProfile.avatar) || domAvatar,
    };
    const snap = JSON.stringify(payload);
    if (!force && snap === lastAuthJson) return;
    lastAuthJson = snap;
    send({ type: 'ytm_auth', auth: payload });
    if (signedIn && ready && !profileFetched) {
      fetchAccountProfile().then((prof) => {
        if (prof) reportYtmAuth(true);
      });
    }
  }

  async function ytmApi(endpoint, body) {
    if (!isYtmHost()) throw new Error('Not on YouTube Music');
    const apiKey = readYtmCfg('INNERTUBE_API_KEY');
    const ctxObj = readYtmCfg('INNERTUBE_CONTEXT');
    if (!apiKey || !ctxObj) throw new Error('YouTube Music is still loading — try again in a second.');
    const auth = await sapisidHash('https://music.youtube.com');
    const headers = {
      'Content-Type': 'application/json',
      'X-Origin': 'https://music.youtube.com',
      'X-Goog-AuthUser': String(readYtmCfg('SESSION_INDEX') || '0'),
    };
    if (auth) headers.Authorization = auth;
    const pageId = readYtmCfg('DELEGATED_SESSION_ID');
    if (pageId) headers['X-Goog-PageId'] = String(pageId);
    const res = await fetch(`/youtubei/v1/${endpoint}?key=${encodeURIComponent(apiKey)}&prettyPrint=false`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ context: ctxObj, ...body }),
    });
    if (!res.ok) throw new Error(`YouTube Music API returned HTTP ${res.status}`);
    return res.json();
  }

  async function ytApi(endpoint, body) {
    if (!isYtHost()) throw new Error('Not on YouTube');
    const apiKey = readYtmCfg('INNERTUBE_API_KEY');
    const ctxObj = readYtmCfg('INNERTUBE_CONTEXT');
    if (!apiKey || !ctxObj) throw new Error('YouTube is still loading — try again in a second.');
    const auth = await sapisidHash('https://www.youtube.com');
    const headers = {
      'Content-Type': 'application/json',
      'X-Origin': 'https://www.youtube.com',
      'X-Goog-AuthUser': String(readYtmCfg('SESSION_INDEX') || '0'),
    };
    if (auth) headers.Authorization = auth;
    const pageId = readYtmCfg('DELEGATED_SESSION_ID');
    if (pageId) headers['X-Goog-PageId'] = String(pageId);
    const res = await fetch(`/youtubei/v1/${endpoint}?key=${encodeURIComponent(apiKey)}&prettyPrint=false`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ context: ctxObj, ...body }),
    });
    if (!res.ok) throw new Error(`YouTube API returned HTTP ${res.status}`);
    return res.json();
  }

  function runsText(obj) {
    if (!obj) return '';
    if (typeof obj === 'string') return obj;
    if (typeof obj.simpleText === 'string') return obj.simpleText;
    if (Array.isArray(obj.runs)) return obj.runs.map((r) => r.text || '').join('');
    return '';
  }

  function bestThumb(obj) {
    const list =
      (obj && obj.thumbnails)
      || (obj && obj.musicThumbnailRenderer && obj.musicThumbnailRenderer.thumbnail && obj.musicThumbnailRenderer.thumbnail.thumbnails)
      || (obj && obj.croppedSquareThumbnailRenderer && obj.croppedSquareThumbnailRenderer.thumbnail && obj.croppedSquareThumbnailRenderer.thumbnail.thumbnails)
      || [];
    if (!list.length) return '';
    let best = list[0];
    for (const t of list) if ((t.width || 0) >= (best.width || 0)) best = t;
    return best.url || '';
  }

  function findEndpoint(node, key) {
    if (!node || typeof node !== 'object') return null;
    if (node[key]) return node[key];
    for (const v of Object.values(node)) {
      if (v && typeof v === 'object') {
        const hit = findEndpoint(v, key);
        if (hit) return hit;
      }
    }
    return null;
  }

  function parseTwoRow(r) {
    if (!r) return null;
    const title = runsText(r.title).trim();
    if (!title) return null;
    const subtitle = runsText(r.subtitle).trim();
    const art = bestThumb(r.thumbnailRenderer);
    const nav = r.navigationEndpoint || {};
    const watch = nav.watchEndpoint || findEndpoint(r.thumbnailOverlay, 'watchEndpoint');
    const watchPl = nav.watchPlaylistEndpoint || findEndpoint(r.thumbnailOverlay, 'watchPlaylistEndpoint');
    const browse = nav.browseEndpoint;
    if (watch && watch.videoId) {
      return { type: 'song', videoId: watch.videoId, playlistId: watch.playlistId || '', browseId: '', title, subtitle, art, duration: '' };
    }
    if (browse && browse.browseId) {
      const pid = (watchPl && watchPl.playlistId) || (browse.browseId.startsWith('VL') ? browse.browseId.slice(2) : '');
      return { type: 'collection', videoId: '', playlistId: pid, browseId: browse.browseId, title, subtitle, art, duration: '' };
    }
    if (watchPl && watchPl.playlistId) {
      return { type: 'collection', videoId: '', playlistId: watchPl.playlistId, browseId: 'VL' + watchPl.playlistId, title, subtitle, art, duration: '' };
    }
    return null;
  }

  function parseListItem(r, fallbackPlaylistId = '') {
    if (!r) return null;
    const cols = Array.isArray(r.flexColumns) ? r.flexColumns : [];
    const col0 = cols[0] && cols[0].musicResponsiveListItemFlexColumnRenderer && cols[0].musicResponsiveListItemFlexColumnRenderer.text;
    const col1 = cols[1] && cols[1].musicResponsiveListItemFlexColumnRenderer && cols[1].musicResponsiveListItemFlexColumnRenderer.text;
    const col2 = cols[2] && cols[2].musicResponsiveListItemFlexColumnRenderer && cols[2].musicResponsiveListItemFlexColumnRenderer.text;
    const title = runsText(col0).trim();
    if (!title) return null;

    const fixed = Array.isArray(r.fixedColumns) ? r.fixedColumns : [];
    let duration = runsText(fixed[0] && fixed[0].musicResponsiveListItemFixedColumnRenderer && fixed[0].musicResponsiveListItemFixedColumnRenderer.text).trim();

    const subRuns = (col1 && Array.isArray(col1.runs) ? col1.runs : []).map((x) => (x.text || '').trim()).filter((t) => t && t !== '•');
    const artistParts = [];
    for (const part of subRuns) {
      if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(part)) {
        if (!duration) duration = part;
      } else if (!/^(Song|Video|Single|EP|Album|Playlist|\d[\d.,]*\s*(plays|views|songs?))$/i.test(part)) {
        artistParts.push(part);
      }
    }
    const artist = artistParts.slice(0, 2).join(' · ') || runsText(col2).trim();
    const art = bestThumb(r.thumbnail);

    const videoId =
      (r.playlistItemData && r.playlistItemData.videoId)
      || (r.navigationEndpoint && r.navigationEndpoint.watchEndpoint && r.navigationEndpoint.watchEndpoint.videoId)
      || (findEndpoint(r.overlay, 'watchEndpoint') || {}).videoId
      || (findEndpoint(col0, 'watchEndpoint') || {}).videoId
      || '';
    const watchEp =
      (r.navigationEndpoint && r.navigationEndpoint.watchEndpoint)
      || findEndpoint(r.overlay, 'watchEndpoint')
      || findEndpoint(col0, 'watchEndpoint')
      || {};
    const browseEp =
      (r.navigationEndpoint && r.navigationEndpoint.browseEndpoint)
      || findEndpoint(col0, 'browseEndpoint');

    if (videoId) {
      return {
        type: 'song',
        videoId,
        playlistId: watchEp.playlistId || fallbackPlaylistId || '',
        browseId: '',
        title,
        subtitle: artist,
        art,
        duration,
      };
    }
    if (browseEp && browseEp.browseId) {
      const watchPl = findEndpoint(r.overlay, 'watchPlaylistEndpoint') || {};
      const pid = watchPl.playlistId || (browseEp.browseId.startsWith('VL') ? browseEp.browseId.slice(2) : '');
      return {
        type: 'collection',
        videoId: '',
        playlistId: pid,
        browseId: browseEp.browseId,
        title,
        subtitle: artist || runsText(col1).trim(),
        art,
        duration: '',
      };
    }
    return null;
  }

  function parseHome(data) {
    const sections = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.musicCarouselShelfRenderer) {
        const s = n.musicCarouselShelfRenderer;
        const header = s.header && s.header.musicCarouselShelfBasicHeaderRenderer;
        const title = runsText(header && header.title).trim() || 'Picks for you';
        const items = [];
        for (const c of (s.contents || [])) {
          const item = c.musicTwoRowItemRenderer
            ? parseTwoRow(c.musicTwoRowItemRenderer)
            : c.musicResponsiveListItemRenderer
              ? parseListItem(c.musicResponsiveListItemRenderer)
              : null;
          if (item) items.push(item);
        }
        if (items.length) sections.push({ title, items: items.slice(0, 18) });
        return;
      }
      if (n.musicShelfRenderer) {
        const s = n.musicShelfRenderer;
        const title = runsText(s.title).trim() || 'Songs';
        const items = [];
        for (const c of (s.contents || [])) {
          const item = c.musicResponsiveListItemRenderer ? parseListItem(c.musicResponsiveListItemRenderer) : null;
          if (item) items.push(item);
        }
        if (items.length) sections.push({ title, items: items.slice(0, 18) });
        return;
      }
      if (Array.isArray(n)) {
        for (const x of n) walk(x);
      } else {
        for (const v of Object.values(n)) walk(v);
      }
    };
    walk(data);
    return { sections: sections.slice(0, 8) };
  }

  function parseLibrary(data) {
    const items = [];
    const seen = new Set();
    const add = (it) => {
      if (!it) return;
      const k = it.browseId || it.playlistId || it.videoId;
      if (!k || seen.has(k)) return;
      seen.add(k);
      items.push(it);
    };
    // Always surface Liked Music first
    add({
      type: 'collection',
      browseId: 'VLLM',
      playlistId: 'LM',
      videoId: '',
      title: 'Liked Music',
      subtitle: 'Your liked songs',
      art: '',
      duration: '',
      liked: true,
    });
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.musicTwoRowItemRenderer) {
        const it = parseTwoRow(n.musicTwoRowItemRenderer);
        if (it && it.browseId && it.browseId !== 'FEmusic_library_privately_owned_tracks') add(it);
        return;
      }
      if (n.musicResponsiveListItemRenderer) {
        const it = parseListItem(n.musicResponsiveListItemRenderer);
        if (it) add(it);
        return;
      }
      if (Array.isArray(n)) for (const x of n) walk(x);
      else for (const v of Object.values(n)) walk(v);
    };
    walk(data);
    return { items };
  }

  function parsePlaylist(data, browseId = '') {
    let title = '';
    let subtitle = '';
    let art = '';
    let playlistId = browseId.startsWith('VL') ? browseId.slice(2) : '';
    const tracks = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      const hdr = n.musicResponsiveHeaderRenderer || n.musicDetailHeaderRenderer;
      if (hdr && !title) {
        title = runsText(hdr.title).trim();
        subtitle = [runsText(hdr.subtitle), runsText(hdr.secondSubtitle)].filter(Boolean).join(' · ');
        art = bestThumb(hdr.thumbnail);
        const wp = findEndpoint(hdr, 'watchPlaylistEndpoint') || findEndpoint(hdr, 'watchEndpoint');
        if (wp && wp.playlistId) playlistId = wp.playlistId;
      }
      if (n.musicResponsiveListItemRenderer) {
        const it = parseListItem(n.musicResponsiveListItemRenderer, playlistId);
        if (it && it.videoId) tracks.push(it);
        return;
      }
      if (Array.isArray(n)) for (const x of n) walk(x);
      else for (const v of Object.values(n)) walk(v);
    };
    walk(data);
    return { title: title || 'Playlist', subtitle, art, playlistId, tracks };
  }

  function parseSearch(data) {
    const songs = [];
    const collections = [];
    const seen = new Set();
    const addItem = (it) => {
      if (!it) return;
      const k = it.videoId || it.browseId;
      if (!k || seen.has(k)) return;
      seen.add(k);
      if (it.type === 'song' && it.videoId) songs.push(it);
      else if (it.browseId) collections.push(it);
    };
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.musicCardShelfRenderer) {
        const c = n.musicCardShelfRenderer;
        const title = runsText(c.title).trim();
        const subtitle = runsText(c.subtitle).trim();
        const art = bestThumb(c.thumbnail);
        const w = findEndpoint(c.onTap, 'watchEndpoint') || findEndpoint(c.buttons, 'watchEndpoint');
        const b = findEndpoint(c.onTap, 'browseEndpoint');
        if (w && w.videoId && title) {
          addItem({ type: 'song', videoId: w.videoId, playlistId: w.playlistId || '', browseId: '', title, subtitle, art, duration: '' });
        } else if (b && b.browseId && title) {
          addItem({ type: 'collection', videoId: '', playlistId: b.browseId.startsWith('VL') ? b.browseId.slice(2) : '', browseId: b.browseId, title, subtitle, art, duration: '' });
        }
        if (Array.isArray(c.contents)) for (const x of c.contents) walk(x);
        return;
      }
      if (n.musicResponsiveListItemRenderer) {
        addItem(parseListItem(n.musicResponsiveListItemRenderer));
        return;
      }
      if (n.musicTwoRowItemRenderer) {
        addItem(parseTwoRow(n.musicTwoRowItemRenderer));
        return;
      }
      if (Array.isArray(n)) for (const x of n) walk(x);
      else for (const v of Object.values(n)) walk(v);
    };
    walk(data);
    return { songs: songs.slice(0, 24), collections: collections.slice(0, 12) };
  }

  function parseQueue(data) {
    const items = [];
    const seen = new Set();
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.playlistPanelVideoRenderer) {
        const r = n.playlistPanelVideoRenderer;
        const videoId = r.videoId || (r.navigationEndpoint && r.navigationEndpoint.watchEndpoint && r.navigationEndpoint.watchEndpoint.videoId) || '';
        if (videoId && !seen.has(videoId)) {
          seen.add(videoId);
          items.push({
            type: 'song',
            videoId,
            playlistId: (r.navigationEndpoint && r.navigationEndpoint.watchEndpoint && r.navigationEndpoint.watchEndpoint.playlistId) || '',
            title: runsText(r.title).trim(),
            subtitle: runsText(r.shortBylineText || r.longBylineText).trim(),
            duration: runsText(r.lengthText).trim(),
            art: bestThumb(r.thumbnail),
            selected: Boolean(r.selected),
          });
        }
        return;
      }
      if (Array.isArray(n)) for (const x of n) walk(x);
      else for (const v of Object.values(n)) walk(v);
    };
    walk(data);
    return { items: items.slice(0, 40) };
  }

  function playYtmItem(payload) {
    const videoId = String(payload.videoId || '').trim();
    const playlistId = String(payload.playlistId || '').trim();
    if (!videoId && !playlistId) return { ok: false, error: 'Missing videoId or playlistId' };
    userSwitchUntil = Date.now() + 6000;
    lockedVideoId = videoId || '';
    maxPosSeen = 0;
    maxPosDur = 0;
    reachedEndAt = 0;
    const endpoint = videoId
      ? { watchEndpoint: playlistId ? { videoId, playlistId } : { videoId } }
      : { watchPlaylistEndpoint: { playlistId } };

    let navigated = false;
    try {
      const appEl = document.querySelector('ytmusic-app');
      if (appEl && typeof appEl.fire === 'function') {
        appEl.fire('yt-navigate', { endpoint });
        navigated = true;
      } else if (appEl && typeof appEl.dispatchEvent === 'function') {
        appEl.dispatchEvent(new CustomEvent('yt-navigate', { bubbles: true, composed: true, detail: { endpoint } }));
        navigated = true;
      }
    } catch {}

    const targetUrl = videoId
      ? `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}${playlistId ? `&list=${encodeURIComponent(playlistId)}` : ''}`
      : `https://music.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;

    const kickPlay = () => {
      try {
        if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
        const mp = document.querySelector('#movie_player');
        const el = playing() || document.querySelector('#movie_player video, video');
        if (el) hook(el);
        const st = mp && typeof mp.getPlayerState === 'function' ? Number(mp.getPlayerState()) : NaN;
        if (st !== 1) {
          if (mp && typeof mp.playVideo === 'function') mp.playVideo();
          if (el) {
            el.muted = false;
            el.play().catch(() => {});
          }
        }
        if (loopTrack) syncYtmNativeRepeat(true);
        reportTrack();
      } catch {}
    };

    if (!navigated) {
      location.href = targetUrl;
    } else if (videoId) {
      // Fallback to direct URL if SPA event was ignored
      setTimeout(() => {
        try {
          const mp = document.querySelector('#movie_player');
          const curVid = mp && typeof mp.getVideoData === 'function' ? mp.getVideoData().video_id : '';
          if (curVid !== videoId) {
            if (mp && typeof mp.loadVideoById === 'function') {
              mp.loadVideoById(videoId);
              kickPlay();
            } else {
              location.href = targetUrl;
            }
          } else {
            kickPlay();
          }
        } catch {}
      }, 900);
    }
    setTimeout(kickPlay, 280);
    setTimeout(kickPlay, 750);
    setTimeout(kickPlay, 1500);
    return { ok: true };
  }

  // ---------- In-App YouTube Client (Video Feeds, Search, Watch Stage & Up Next) ----------
  let ytStageEnabled = false;
  const YT_STAGE_STYLE_ID = 'blowout-yt-stage-css';

  function setYtStageMode(on) {
    ytStageEnabled = Boolean(on);
    if (!isYtHost()) return;
    let style = document.getElementById(YT_STAGE_STYLE_ID);
    if (ytStageEnabled) {
      if (!style) {
        style = document.createElement('style');
        style.id = YT_STAGE_STYLE_ID;
        style.textContent = `
          html, body {
            overflow: hidden !important;
            background: #000 !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          #masthead-container, ytd-masthead, #guide, tp-yt-app-drawer,
          #secondary, #below, #comments, #related, ytd-mini-guide-renderer,
          ytd-merch-shelf-renderer, #chat-container, ytd-popup-container {
            display: none !important;
          }
          #movie_player {
            position: fixed !important;
            inset: 0 !important;
            width: 100vw !important;
            height: 100vh !important;
            max-width: 100vw !important;
            max-height: 100vh !important;
            z-index: 2147483000 !important;
            border-radius: 0 !important;
            background: #000 !important;
          }
          #movie_player .html5-video-container,
          #movie_player video.html5-main-video {
            width: 100% !important;
            height: 100% !important;
            left: 0 !important;
            top: 0 !important;
            object-fit: contain !important;
          }
          .ytp-chrome-bottom {
            width: calc(100% - 24px) !important;
            left: 12px !important;
          }
        `;
        (document.head || document.documentElement).appendChild(style);
      }
      // Force YouTube player to recalculate its video size to match the slot
      setTimeout(() => { try { window.dispatchEvent(new Event('resize')); } catch {} }, 60);
      setTimeout(() => { try { window.dispatchEvent(new Event('resize')); } catch {} }, 260);
    } else if (style) {
      style.remove();
    }
  }

  function ytThumbFromSources(obj, videoId = '') {
    const t = bestThumb(obj);
    if (t) return t.startsWith('//') ? 'https:' + t : t;
    const sources =
      (obj && obj.image && obj.image.sources)
      || (obj && obj.sources)
      || (obj && obj.thumbnailViewModel && obj.thumbnailViewModel.image && obj.thumbnailViewModel.image.sources)
      || [];
    if (sources.length) {
      let best = sources[0];
      for (const s of sources) if ((s.width || 0) >= (best.width || 0)) best = s;
      if (best.url) return best.url.startsWith('//') ? 'https:' + best.url : best.url;
    }
    return videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '';
  }

  function parseYtVideo(r) {
    if (!r || typeof r !== 'object') return null;
    const videoId =
      r.videoId
      || (r.navigationEndpoint && r.navigationEndpoint.watchEndpoint && r.navigationEndpoint.watchEndpoint.videoId)
      || '';
    if (!videoId || videoId.length !== 11) return null;
    const title = runsText(r.title).trim();
    if (!title) return null;
    const channel = runsText(r.ownerText || r.shortBylineText || r.longBylineText).trim();
    const views = runsText(r.shortViewCountText || r.viewCountText).trim();
    const published = runsText(r.publishedTimeText).trim();
    let duration = runsText(r.lengthText).trim();
    if (!duration && Array.isArray(r.thumbnailOverlays)) {
      for (const ov of r.thumbnailOverlays) {
        const t = ov && ov.thumbnailOverlayTimeStatusRenderer && runsText(ov.thumbnailOverlayTimeStatusRenderer.text).trim();
        if (t) { duration = t; break; }
      }
    }
    const isLive = /live/i.test(duration)
      || (Array.isArray(r.badges) && r.badges.some((b) => /live/i.test(runsText(b && b.metadataBadgeRenderer && b.metadataBadgeRenderer.label))));
    const channelAvatar = ytThumbFromSources(
      (r.channelThumbnailSupportedRenderers && r.channelThumbnailSupportedRenderers.channelThumbnailWithLinkRenderer && r.channelThumbnailSupportedRenderers.channelThumbnailWithLinkRenderer.thumbnail)
      || r.channelThumbnail
      || null
    );
    const thumb = ytThumbFromSources(r.thumbnail, videoId);
    return {
      videoId,
      title,
      channel,
      channelAvatar,
      views,
      published,
      duration: isLive ? 'LIVE' : duration,
      isLive,
      thumb,
    };
  }

  function parseYtLockup(l) {
    if (!l || typeof l !== 'object') return null;
    const videoId =
      l.contentId
      || (findEndpoint(l.rendererContext, 'watchEndpoint') || {}).videoId
      || '';
    if (!videoId || videoId.length !== 11) return null;
    const meta = l.metadata && l.metadata.lockupMetadataViewModel;
    const title = (meta && meta.title && meta.title.content) || '';
    if (!title) return null;
    const rows = (meta && meta.metadata && meta.metadata.contentMetadataViewModel && meta.metadata.contentMetadataViewModel.metadataRows) || [];
    const parts = [];
    for (const row of rows) {
      for (const p of (row.metadataParts || [])) {
        const txt = p && p.text && p.text.content;
        if (txt) parts.push(txt.trim());
      }
    }
    const channel = parts[0] || '';
    const views = parts.find((p) => /views|watching/i.test(p)) || parts[1] || '';
    const published = parts.find((p) => /ago|streamed/i.test(p)) || parts[2] || '';
    const imgModel = l.contentImage && (l.contentImage.thumbnailViewModel || l.contentImage.collectionThumbnailViewModel && l.contentImage.collectionThumbnailViewModel.primaryThumbnail && l.contentImage.collectionThumbnailViewModel.primaryThumbnail.thumbnailViewModel);
    let duration = '';
    if (imgModel && Array.isArray(imgModel.overlays)) {
      for (const ov of imgModel.overlays) {
        const badges = ov && ov.thumbnailBottomOverlayViewModel && ov.thumbnailBottomOverlayViewModel.badges;
        if (Array.isArray(badges) && badges[0] && badges[0].thumbnailBadgeViewModel) {
          duration = badges[0].thumbnailBadgeViewModel.text || '';
          break;
        }
      }
    }
    const isLive = /live/i.test(duration);
    const avatarSources = meta && meta.image && meta.image.decoratedAvatarViewModel && meta.image.decoratedAvatarViewModel.avatar && meta.image.decoratedAvatarViewModel.avatar.avatarViewModel && meta.image.decoratedAvatarViewModel.avatar.avatarViewModel.image;
    const channelAvatar = ytThumbFromSources(avatarSources);
    const thumb = ytThumbFromSources(imgModel, videoId);
    return {
      videoId,
      title,
      channel,
      channelAvatar,
      views,
      published,
      duration: isLive ? 'LIVE' : duration,
      isLive,
      thumb,
    };
  }

  function parseYtFeed(data, limit = 36) {
    const videos = [];
    const seen = new Set();
    const add = (v) => {
      if (!v || !v.videoId || seen.has(v.videoId)) return;
      seen.add(v.videoId);
      videos.push(v);
    };
    const walk = (n) => {
      if (!n || typeof n !== 'object' || videos.length >= limit) return;
      if (n.videoRenderer) { add(parseYtVideo(n.videoRenderer)); return; }
      if (n.gridVideoRenderer) { add(parseYtVideo(n.gridVideoRenderer)); return; }
      if (n.compactVideoRenderer) { add(parseYtVideo(n.compactVideoRenderer)); return; }
      if (n.playlistVideoRenderer) { add(parseYtVideo(n.playlistVideoRenderer)); return; }
      if (n.lockupViewModel) { add(parseYtLockup(n.lockupViewModel)); return; }
      if (Array.isArray(n)) { for (const x of n) walk(x); }
      else { for (const v of Object.values(n)) walk(v); }
    };
    walk(data);
    return { videos };
  }

  function parseYtWatchNext(data, videoId) {
    let title = '';
    let views = '';
    let date = '';
    let channel = '';
    let channelAvatar = '';
    let subscribers = '';
    let description = '';
    const related = [];
    const seen = new Set([videoId]);

    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.videoPrimaryInfoRenderer && !title) {
        const p = n.videoPrimaryInfoRenderer;
        title = runsText(p.title).trim();
        views = runsText(p.viewCount && p.viewCount.videoViewCountRenderer && (p.viewCount.videoViewCountRenderer.shortViewCount || p.viewCount.videoViewCountRenderer.viewCount)).trim();
        date = runsText(p.relativeDateText || p.dateText).trim();
      }
      if (n.videoSecondaryInfoRenderer && !channel) {
        const s = n.videoSecondaryInfoRenderer;
        const owner = s.owner && s.owner.videoOwnerRenderer;
        if (owner) {
          channel = runsText(owner.title).trim();
          subscribers = runsText(owner.subscriberCountText).trim();
          channelAvatar = ytThumbFromSources(owner.thumbnail);
        }
        description = (s.attributedDescription && s.attributedDescription.content) || runsText(s.description).trim();
      }
      if (n.compactVideoRenderer) {
        const v = parseYtVideo(n.compactVideoRenderer);
        if (v && !seen.has(v.videoId) && related.length < 24) {
          seen.add(v.videoId);
          related.push(v);
        }
        return;
      }
      if (n.lockupViewModel) {
        const v = parseYtLockup(n.lockupViewModel);
        if (v && !seen.has(v.videoId) && related.length < 24) {
          seen.add(v.videoId);
          related.push(v);
        }
        return;
      }
      if (Array.isArray(n)) { for (const x of n) walk(x); }
      else { for (const v of Object.values(n)) walk(v); }
    };
    walk(data);
    return {
      videoId,
      title,
      views,
      date,
      channel,
      channelAvatar,
      subscribers,
      description,
      related,
    };
  }

  function playYtVideo(payload) {
    const videoId = String(payload.videoId || '').trim();
    if (!videoId) return { ok: false, error: 'Missing videoId' };
    userSwitchUntil = Date.now() + 6000;
    lockedVideoId = videoId;
    maxPosSeen = 0;
    maxPosDur = 0;
    reachedEndAt = 0;
    setYtStageMode(true);

    let navigated = false;
    try {
      const appEl = document.querySelector('ytd-app');
      const endpoint = {
        commandMetadata: { webCommandMetadata: { url: `/watch?v=${videoId}`, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 } },
        watchEndpoint: { videoId },
      };
      if (appEl && typeof appEl.fire === 'function') {
        appEl.fire('yt-navigate', { endpoint });
        navigated = true;
      } else if (appEl && typeof appEl.dispatchEvent === 'function') {
        appEl.dispatchEvent(new CustomEvent('yt-navigate', { bubbles: true, composed: true, detail: { endpoint } }));
        navigated = true;
      }
    } catch {}

    const targetUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    const kickPlay = () => {
      try {
        if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
        const mp = document.querySelector('#movie_player');
        const el = playing() || document.querySelector('#movie_player video, video');
        if (el) hook(el);
        const st = mp && typeof mp.getPlayerState === 'function' ? Number(mp.getPlayerState()) : NaN;
        if (st !== 1) {
          if (mp && typeof mp.playVideo === 'function') mp.playVideo();
          if (el) {
            el.muted = false;
            el.play().catch(() => {});
          }
        }
        window.dispatchEvent(new Event('resize'));
        reportTrack();
      } catch {}
    };

    if (!navigated) {
      location.href = targetUrl;
    } else {
      setTimeout(() => {
        try {
          const mp = document.querySelector('#movie_player');
          const curVid = mp && typeof mp.getVideoData === 'function' ? mp.getVideoData().video_id : '';
          if (curVid !== videoId) {
            if (mp && typeof mp.loadVideoById === 'function') {
              mp.loadVideoById(videoId);
              kickPlay();
            } else {
              location.href = targetUrl;
            }
          } else {
            kickPlay();
          }
        } catch {}
      }, 900);
    }
    setTimeout(kickPlay, 260);
    setTimeout(kickPlay, 750);
    setTimeout(kickPlay, 1450);
    return { ok: true };
  }

  async function handleYtmRequest(id, action, payload) {
    try {
      let result;
      if (action === 'auth') {
        reportYtmAuth(true);
        result = JSON.parse(lastAuthJson || '{"signedIn":false,"ready":false}');
      } else if (action === 'play') {
        result = playYtmItem(payload);
      } else if (action === 'home') {
        const data = await ytmApi('browse', { browseId: 'FEmusic_home' });
        result = parseHome(data);
      } else if (action === 'library') {
        const data = await ytmApi('browse', { browseId: 'FEmusic_liked_playlists' });
        result = parseLibrary(data);
      } else if (action === 'playlist') {
        const browseId = String(payload.browseId || (payload.playlistId ? 'VL' + payload.playlistId : 'VLLM'));
        const data = await ytmApi('browse', { browseId });
        result = parsePlaylist(data, browseId);
      } else if (action === 'search') {
        const query = String(payload.query || '').trim();
        if (!query) result = { songs: [], collections: [] };
        else {
          const data = await ytmApi('search', { query });
          result = parseSearch(data);
        }
      } else if (action === 'queue') {
        const mp = document.querySelector('#movie_player');
        const curVid = String(payload.videoId || (mp && typeof mp.getVideoData === 'function' ? mp.getVideoData().video_id : '') || '');
        const curList = String(payload.playlistId || (mp && typeof mp.getPlaylistId === 'function' ? mp.getPlaylistId() : '') || '');
        if (!curVid) {
          result = { items: [] };
        } else {
          const body = { videoId: curVid, isAudioOnly: true };
          if (curList) body.playlistId = curList;
          const data = await ytmApi('next', body);
          result = parseQueue(data);
        }
      } else if (action === 'yt_home') {
        const data = await ytApi('browse', { browseId: 'FEwhat_to_watch' });
        result = parseYtFeed(data, 36);
      } else if (action === 'yt_subs') {
        const loggedIn = readYtmCfg('LOGGED_IN') === true || Boolean(getCookie('__Secure-3PAPISID') || getCookie('SAPISID'));
        if (!loggedIn) {
          result = { requiresSignIn: true, videos: [] };
        } else {
          const data = await ytApi('browse', { browseId: 'FEsubscriptions' });
          result = parseYtFeed(data, 36);
        }
      } else if (action === 'yt_library') {
        const loggedIn = readYtmCfg('LOGGED_IN') === true || Boolean(getCookie('__Secure-3PAPISID') || getCookie('SAPISID'));
        if (!loggedIn) {
          result = { requiresSignIn: true, videos: [] };
        } else {
          const data = await ytApi('browse', { browseId: 'FEhistory' });
          result = parseYtFeed(data, 36);
        }
      } else if (action === 'yt_search') {
        const query = String(payload.query || '').trim();
        if (!query) result = { videos: [] };
        else {
          const data = await ytApi('search', { query });
          result = parseYtFeed(data, 30);
        }
      } else if (action === 'yt_watch') {
        const videoId = String(payload.videoId || '').trim();
        if (!videoId) throw new Error('Missing videoId');
        playYtVideo({ videoId });
        const data = await ytApi('next', { videoId });
        result = parseYtWatchNext(data, videoId);
      } else if (action === 'yt_watch_info') {
        const videoId = String(payload.videoId || getCurrentVideoId() || '').trim();
        if (!videoId) result = { videoId: '', title: '', related: [] };
        else {
          const data = await ytApi('next', { videoId });
          result = parseYtWatchNext(data, videoId);
        }
      } else if (action === 'yt_stage') {
        setYtStageMode(Boolean(payload && payload.on));
        result = { ok: true };
      } else {
        result = { error: `Unknown action: ${action}` };
      }
      send({ type: 'ytm_res', id, result });
    } catch (err) {
      send({ type: 'ytm_res', id, result: { error: String((err && err.message) || err) } });
    }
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

  setInterval(reportTrack, 90);
  setInterval(() => reportYtmAuth(false), 1200);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(() => reportYtmAuth(true), 400), { once: true });
  } else {
    setTimeout(() => reportYtmAuth(true), 400);
  }
})();
