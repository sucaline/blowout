// Works around two WebKitGTK (Linux) problems with media elements routed into Web Audio.
// Shared by tauri-bridge.js (local files) and guest.js (embedded player, injected by lib.rs).
//
// 1. After every start, seek or speed change, the sound comes out about a second behind the
//    playhead, because that much audio piles up in front of the graph. If the element rests while
//    the graph keeps playing, the pile drains without a break in the sound. watch() does that.
// 2. Turning preservesPitch off breaks tempo, so elements always keep it on and route() moves the
//    pitch with a worklet instead (see pitch-worklet.js).
// eslint-disable-next-line no-unused-vars, no-var
var makeWebkitAudio = (workletUrl) => {
  const SETTLE_MS = 500; // steady sound needed before a rest, or the pile isn't complete yet
  const REST_MS = 950; // just under the pile: draining it completely makes it build up again
  const TICK_MS = 25;
  const proto = HTMLMediaElement.prototype;
  const nativePlay = proto.play;
  const nativePause = proto.pause;
  const quiet = new Set(); // resting elements, whose events the page must not see

  for (const type of ['pause', 'play', 'playing', 'waiting']) {
    window.addEventListener(type, (e) => {
      if (quiet.has(e.target)) e.stopImmediatePropagation();
    }, true);
  }

  function watch(el, source, ctx) {
    const tap = ctx.createAnalyser();
    tap.fftSize = 256;
    source.connect(tap);
    const data = new Float32Array(tap.fftSize);
    const silent = () => {
      tap.getFloatTimeDomainData(data);
      return data.every((v) => v === 0);
    };

    let timer = 0, tries = 0, steadyAt = 0, restAt = 0, dry = 0, pauseWanted = false, rate = 0;

    function rest() {
      restAt = performance.now();
      dry = 0;
      pauseWanted = false;
      quiet.add(el);
      // To the page the element is still playing, and pausing it now takes effect after the rest.
      Object.defineProperty(el, 'paused', { configurable: true, get: () => pauseWanted });
      el.pause = () => { pauseWanted = true; };
      el.play = () => { pauseWanted = false; return Promise.resolve(); };
      nativePause.call(el);
    }

    function wake() {
      restAt = 0;
      steadyAt = 0;
      delete el.paused;
      delete el.pause;
      delete el.play;
      if (pauseWanted) {
        quiet.delete(el);
        el.dispatchEvent(new Event('pause'));
        return;
      }
      nativePlay.call(el).catch(() => {});
      setTimeout(() => { if (!restAt) quiet.delete(el); }, 150); // let our own events pass
    }

    function stop() {
      clearInterval(timer);
      timer = 0;
    }

    function tick() {
      const now = performance.now();
      if (restAt) {
        dry = silent() ? dry + 1 : 0;
        const done = now - restAt >= REST_MS;
        if (!done && dry < 2 && !pauseWanted && !el.seeking) return;
        const interrupted = pauseWanted || el.seeking;
        wake();
        if (done || (!interrupted && ++tries >= 3)) stop();
        return;
      }
      if (el.paused || el.ended || el.seeking || el.readyState < 3 || ctx.state !== 'running' || silent()) {
        steadyAt = 0;
        if (el.paused || el.ended) stop(); // 'playing' starts it again
        return;
      }
      if (!steadyAt) steadyAt = now;
      else if (now - steadyAt >= SETTLE_MS) rest();
    }

    let piled = true;
    const start = () => {
      if (!piled || timer) return;
      piled = false;
      tries = 0;
      steadyAt = 0;
      timer = setInterval(tick, TICK_MS);
    };
    const mark = () => {
      piled = true;
      if (timer) { tries = 0; steadyAt = 0; piled = false; } else if (!el.paused) start();
    };
    el.addEventListener('emptied', mark);
    el.addEventListener('seeking', mark);
    el.addEventListener('ratechange', () => {
      if (el.playbackRate === rate) return;
      rate = el.playbackRate;
      mark();
    });
    el.addEventListener('playing', start);
    if (!el.paused) start();
  }

  // Connects from -> to, through the pitch shifter when ratio is not 1.
  let node = null, loading = null, wanted = 1, shifted = false;
  function route(ctx, from, to, ratio) {
    wanted = ratio;
    if (ratio !== 1 && !node) {
      loading = loading || ctx.audioWorklet.addModule(workletUrl).then(() => {
        node = new AudioWorkletNode(ctx, 'blowout-pitch', { outputChannelCount: [2] });
        route(ctx, from, to, wanted);
      }).catch((err) => console.error('BLOWOUT pitch shifter unavailable:', err));
      return;
    }
    if (node) node.parameters.get('ratio').value = ratio;
    const next = ratio !== 1;
    if (next === shifted) return;
    shifted = next;
    if (next) {
      from.disconnect(to);
      from.connect(node).connect(to);
    } else {
      from.disconnect(node);
      node.disconnect(to);
      from.connect(to);
    }
  }

  return { watch, route };
};
