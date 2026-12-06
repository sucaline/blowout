const $ = (id) => document.getElementById(id);

// ---------- settings (kept in this window's storage) ----------
const OPT_DEFAULTS = { autonow: true, lyrics: true, alwaysTranscribe: false, calm: false, snow: false, top: false, login: false };
const opt = (name) => {
  const saved = localStorage.getItem('opt-' + name);
  return saved === null ? OPT_DEFAULTS[name] : saved === 'on';
};
const setOpt = (name, on) => localStorage.setItem('opt-' + name, on ? 'on' : 'off');

const stage = $('stage');
const view = $('view');
const local = $('local');
const address = $('address');

// ---------- settings ----------
const PRESETS = {
  warm: { bass: 8, freq: 100, loud: 3, clip: 'soft' },
  boosted: { bass: 16, freq: 120, loud: 9, clip: 'soft' },
  fried: { bass: 26, freq: 140, loud: 20, clip: 'hard' },
  earrape: { bass: 40, freq: 180, loud: 40, clip: 'square' },
};
const DEFAULTS = { on: true, ...PRESETS.fried, out: 0.5, speed: 1, keepPitch: true };

let params = { ...DEFAULTS };
try {
  Object.assign(params, JSON.parse(localStorage.getItem('params')) || {});
} catch { /* first run or unreadable settings: keep defaults */ }

const sliders = {
  bass: { el: $('bass'), out: $('bass-out'), text: (v) => `+${v} dB` },
  freq: { el: $('freq'), out: $('freq-out'), text: (v) => `below ${v} Hz` },
  loud: { el: $('loud'), out: $('loud-out'), text: (v) => `+${v} dB` },
  out: { el: $('out'), out: $('out-out'), text: (v) => `${v}%`, scale: 100 },
  speed: { el: $('speed'), out: $('speed-out'), text: (v) => `${(v / 100).toFixed(2)}x`, scale: 100 },
};

function render() {
  for (const [key, s] of Object.entries(sliders)) {
    const value = Math.round(params[key] * (s.scale || 1));
    s.el.value = value;
    s.out.textContent = s.text(value);
    const fill = ((value - s.el.min) / (s.el.max - s.el.min)) * 100;
    s.el.style.setProperty('--fill', `${fill}%`);
  }
  $('keep-pitch').setAttribute('aria-checked', String(params.keepPitch !== false));
  for (const b of document.querySelectorAll('[data-speed]')) {
    b.classList.toggle('active', Math.abs(Number(b.dataset.speed) - params.speed) < 0.001);
  }
  $('power').setAttribute('aria-pressed', String(params.on));
  $('power').setAttribute('aria-checked', String(params.on));
  setText($('power-sub'), params.on ? 'Active' : 'Bypassed');
  for (const b of document.querySelectorAll('[data-clip]')) {
    b.classList.toggle('active', b.dataset.clip === params.clip);
  }
  for (const b of document.querySelectorAll('[data-preset]')) {
    const p = PRESETS[b.dataset.preset];
    const match = params.on && p && p.bass === params.bass && p.freq === params.freq && p.loud === params.loud && p.clip === params.clip;
    b.classList.toggle('active', Boolean(match));
  }
  updateEngineStatus(false);
}

function update(changes) {
  Object.assign(params, changes);
  localStorage.setItem('params', JSON.stringify(params));
  window.boost.setParams(params);
  render();
}

for (const [key, s] of Object.entries(sliders)) {
  s.el.addEventListener('input', () => update({ [key]: Number(s.el.value) / (s.scale || 1) }));
}
$('power').addEventListener('click', () => update({ on: !params.on }));
$('keep-pitch').addEventListener('click', () => update({ keepPitch: params.keepPitch === false }));
for (const b of document.querySelectorAll('[data-speed]')) {
  b.addEventListener('click', () => update({ speed: Number(b.dataset.speed) }));
}
for (const b of document.querySelectorAll('[data-clip]')) {
  b.addEventListener('click', () => update({ clip: b.dataset.clip }));
}
for (const b of document.querySelectorAll('[data-preset]')) {
  // Presets leave the output volume alone: that one is yours.
  b.addEventListener('click', () => update({ on: true, ...PRESETS[b.dataset.preset] }));
}

// ---------- what's on screen, and what's playing ----------
// The stage shows one of: 'empty', 'web' (the site itself) or 'now' (the Now Playing screen).
// `source` is where the current song comes from: the page inside the app ('web'), your real
// Chrome through the BLOWOUT Link extension ('chrome'), or a local file.
let source = null; // 'web' | 'chrome' | 'file'
let track = null; // { key, title, artist, art, time, duration, paused, at }
let hasWeb = false;

const appShell = $('app-shell');

function updateNav() {
  const activeView = stage.dataset.view;
  const isHome = activeView === 'empty' || activeView === 'now';
  for (const b of document.querySelectorAll('.nav-item[data-nav]')) {
    b.classList.toggle('active', b.dataset.nav === 'home' ? isHome : b.dataset.nav === activeView);
  }
  syncShaderPause();
}

function updateEngineStatus(clipping) {
  const pill = $('rack-toggle');
  if (!pill) return;
  pill.classList.toggle('boost-on', Boolean(params.on));
  pill.classList.toggle('clipping', Boolean(clipping));
}

let viewBefore = 'empty';
function setView(name, leaving) {
  // While Settings is open, pages changing songs don't pull you out of it.
  if (stage.dataset.view === 'settings' && name !== 'settings' && !leaving) {
    viewBefore = name;
    return;
  }
  stage.dataset.view = name;
  if (appShell) appShell.classList.remove('nav-open');
  updateNav();
  if (typeof snowOverlay !== 'undefined' && snowOverlay) snowOverlay.rescan();
}

let statusTimer;
function showStatus(text) {
  const el = $('status');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

let seekLockUntil = 0;
let seekLockTarget = 0;
function capMap(map, max = 25) {
  while (map.size > max) map.delete(map.keys().next().value);
}

// Returns true when this is a different song from the one before.
function setTrack(info) {
  const key = `${info.title}\n${info.artist}`;
  const fresh = !track || track.key !== key;
  if (!fresh && performance.now() < seekLockUntil && typeof info.time === 'number') {
    if (Math.abs(info.time - seekLockTarget) > 2.0) {
      info = { ...info, time: track.time, at: track.at };
    } else {
      seekLockUntil = 0;
    }
  }
  track = { ...info, key };
  if (!fresh) return false;
  seekLockUntil = 0;

  $('now-title').textContent = info.title;
  $('now-artist').textContent = info.artist;
  const art = /^https:\/\//.test(info.art || '') ? info.art : '';
  $('now-art').hidden = !art;
  if (art) $('now-art').src = art;
  $('now-bg').style.backgroundImage = art ? `url(${JSON.stringify(art)})` : '';
  $('now-page').hidden = source !== 'web';
  $('loop').hidden = source !== 'file';
  $('now-next').disabled = source === 'file';
  transcribeGen++;
  transcribingFile = false;
  showingTranscript = false;
  onlineLyrics = null;
  stopLiveTranscribe();
  updateNav();
  updateEngineStatus(false);
  lag = 0;
  renderLag();
  loadLyrics();
  return true;
}

// Pages report their position frequently + immediately on play/seek/track switch; fill the gaps
// smoothly and clamp to [0, duration] so song switches never overshoot or drift.
function position() {
  if (!track) return 0;
  if (source === 'file') return local.currentTime;
  const dur = track.duration || 0;
  if (track.paused) return dur > 0 ? Math.min(dur, Math.max(0, track.time)) : Math.max(0, track.time);
  const effRate = params.speed && params.speed !== 1 ? params.speed : (track.rate || 1);
  const ageSec = Math.max(0, Math.min(8.0, (performance.now() - track.at) / 1000));
  const est = Math.max(0, track.time + ageSec * effRate);
  return dur > 0 ? Math.min(dur, est) : est;
}
const duration = () => (source === 'file' ? local.duration || 0 : track ? track.duration : 0);
const isPaused = () => (source === 'file' ? local.paused : !track || track.paused);

function control(action, time) {
  if (source === 'file') {
    if (action === 'toggle') {
      if (local.paused) local.play().catch(() => {});
      else local.pause();
    } else if (action === 'seek') local.currentTime = time;
    else if (action === 'prev') local.currentTime = 0;
    return;
  }
  window.boost.control(action, time, source);
  if (action === 'seek' && track) {
    seekLockTarget = time;
    seekLockUntil = performance.now() + 550;
    Object.assign(track, { time, at: performance.now() });
  }
}

const MUSIC_SITES = /^(music\.youtube\.com|open\.spotify\.com)$/;
window.boost.onTrack((info) => {
  if (info.via !== source) {
    // Something started playing in Chrome while nothing is playing here: follow it.
    const busyHere = source === 'file' ? !local.paused : source === 'web' && track && !track.paused;
    if (info.via !== 'chrome' || info.paused || busyHere) return;
    local.pause();
    window.boost.pause('web');
    source = 'chrome';
    track = null;
    setTrack({ ...info, at: performance.now() });
    if (opt('autonow')) setView('now');
    return;
  }
  const fresh = setTrack({ ...info, at: performance.now() });
  // Picking a song on a music site jumps to Now Playing; autoplay moving on doesn't yank you.
  if (fresh && info.clicked && (source === 'chrome' || MUSIC_SITES.test(info.host)) && opt('autonow')) setView('now');
});

// ---------- link to your real Chrome ----------
const showLink = (linked) => { $('chrome-link').hidden = !linked; };
window.boost.onLink(showLink);
window.boost.linked().then(showLink);
$('link-help').addEventListener('click', () => { $('link-steps').hidden = !$('link-steps').hidden; });
$('link-folder').addEventListener('click', () => window.boost.showExtension());

// ---------- links ----------
function toUrl(text) {
  const t = text.trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) return t;
  const spotify = /^spotify:(\w+):(\w+)$/i.exec(t); // "Copy Spotify URI" links
  if (spotify) return `https://open.spotify.com/${spotify[1]}/${spotify[2]}`;
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t)) return `https://${t}`;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(t)}`;
}

function openLink(text) {
  const url = toUrl(text);
  if (!url) return;
  local.pause();
  window.boost.pause('chrome');
  source = 'web';
  hasWeb = true;
  track = null;
  setView('web', true);
  view.src = url;
}

$('go-form').addEventListener('submit', (e) => {
  e.preventDefault();
  openLink(address.value);
  address.blur();
});
for (const b of document.querySelectorAll('[data-url]')) {
  b.addEventListener('click', () => openLink(b.dataset.url));
}
$('nav-home').addEventListener('click', () => setView(track ? 'now' : 'empty', true));
$('nav-web').addEventListener('click', () => {
  if (hasWeb) setView('web', true);
  else openLink('https://music.youtube.com/');
});
$('back').addEventListener('click', () => {
  if (stage.dataset.view === 'settings') toggleSettings();
  else if (stage.dataset.view === 'now' && source === 'web') setView('web', true);
  else if (stage.dataset.view === 'web' && view.canGoBack()) view.goBack();
});
$('now-toggle').addEventListener('click', () => setView('now', true));
$('now-page').addEventListener('click', () => setView('web', true));

const toggleRack = () => {
  const hidden = appShell.classList.toggle('rack-hidden');
  $('rack-toggle').classList.toggle('active', !hidden);
  $('rack-toggle').setAttribute('aria-pressed', String(!hidden));
  if (typeof snowOverlay !== 'undefined' && snowOverlay) {
    setTimeout(() => snowOverlay.rescan(), 120);
  }
};
$('rack-toggle').addEventListener('click', toggleRack);

for (const b of document.querySelectorAll('[data-rack-tab]')) {
  b.addEventListener('click', () => {
    $('rack').dataset.tab = b.dataset.rackTab;
    for (const tab of document.querySelectorAll('[data-rack-tab]')) {
      tab.classList.toggle('active', tab === b);
    }
  });
}

function showCurrentUrl(e) {
  if (e.isMainFrame === false || e.url === 'about:blank') return;
  if (document.activeElement !== address) address.value = e.url;
}
view.addEventListener('did-navigate', showCurrentUrl);
view.addEventListener('did-navigate-in-page', showCurrentUrl);
view.addEventListener('did-fail-load', (e) => {
  if (e.isMainFrame && e.errorCode !== -3) showStatus(`Couldn't load that page (${e.errorDescription}).`);
});

// ---------- local files ----------
let objectUrl = null;
let currentFile = null;

function openFile(file) {
  if (!file) return;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  currentFile = file;
  objectUrl = URL.createObjectURL(file);
  window.boost.pause('all');
  source = 'file';
  // "Artist - Song.mp3" is the only hint a bare file gives us.
  const name = file.name.replace(/\.[^.]+$/, '');
  const parts = name.split(/\s+[-–—]\s+/);
  const named = parts.length === 2 ? { artist: parts[0], title: parts[1] } : { artist: '', title: name };
  track = null;
  setTrack({ ...named, art: '' });
  setView('now');
  local.src = objectUrl;
  local.play().catch(() => {});
}

$('open-file').addEventListener('click', () => $('file-input').click());
$('empty-open-file').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', (e) => {
  openFile(e.target.files[0]);
  e.target.value = '';
});
local.addEventListener('error', () => {
  if (local.src) showStatus("Couldn't play that file. Try an .mp3, .wav, .flac, .ogg or .m4a.");
});

let dragDepth = 0;
const hasFiles = (e) => [...e.dataTransfer.types].includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  document.body.classList.add('dragging');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('dragging');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  openFile(e.dataTransfer.files[0]);
});

// ---------- Now Playing: transport ----------
const fmt = (s) => {
  if (!Number.isFinite(s)) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};
const seek = $('now-seek');
let seeking = false;

$('now-play').addEventListener('click', () => control('toggle'));
$('now-prev').addEventListener('click', () => control('prev'));
$('now-next').addEventListener('click', () => control('next'));
seek.addEventListener('input', () => { seeking = true; });
seek.addEventListener('change', () => {
  if (duration()) control('seek', (seek.value / 1000) * duration());
  seeking = false;
});
$('loop').addEventListener('click', (e) => {
  local.loop = !local.loop;
  e.currentTarget.setAttribute('aria-pressed', String(local.loop));
});
window.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|BUTTON|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
  if (e.code === 'Space' && !typing && stage.dataset.view === 'now') {
    e.preventDefault();
    control('toggle');
  } else if (e.key === 'e' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
    toggleRack();
  }
});

// ---------- Now Playing: lyrics ----------
const box = $('lyrics');
let lyrics = null; // { timed, lines: [{ t, text }], els: [<p>] }
let active = -1;
let lag = 0; // seconds to delay the lyrics by, for videos with intros
let scrolledAt = 0;

function lyricsNote(text, showTranscribeCta = false) {
  lyrics = null;
  active = -1;
  const note = document.createElement('p');
  note.className = 'lyrics-note';
  note.textContent = text;
  if (showTranscribeCta && track) {
    const btn = document.createElement('button');
    btn.className = 'ghost-pill lyrics-cta';
    btn.textContent = 'Transcribe locally';
    btn.addEventListener('click', () => startTranscribe());
    box.replaceChildren(note, btn);
  } else {
    box.replaceChildren(note);
  }
  box.classList.remove('untimed');
  $('sync-row').hidden = true;
}

function estimateWordTimings(raw) {
  const parts = raw.split(/(\s+)/);
  const tokens = [];
  let total = 0;
  for (const part of parts) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      tokens.push({ space: true, text: part });
      continue;
    }
    // Weight by syllables/characters (supports Latin + CJK) plus natural punctuation pauses
    const core = part.replace(/[^\p{L}\p{N}]/gu, '');
    const cjk = (core.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) || []).length;
    const vowels = (core.match(/[aeiouyáéíóúàèìòùâêîôûäëïöü]+/gi) || []).length;
    const w = Math.max(1.1, core.length * 0.55 + Math.max(vowels, cjk) * 1.15);
    const pause = /[.!?…—]$/.test(part) ? 2.2 : /[,;:]$/.test(part) ? 1.4 : 0;
    tokens.push({ space: false, text: part, startW: total, endW: total + w });
    total += w + pause;
  }
  const norm = Math.max(total, 1) * 1.06; // leave ~6% gentle breathing room at line end
  return { tokens, norm };
}

function makeLyricElement(line, timed) {
  const p = document.createElement('p');
  p.className = 'line';
  const text = document.createElement('span');
  const raw = (line.text || '').trim();
  if (!raw || raw === '♪') {
    p.classList.add('vocal-dots');
    text.innerHTML = '<i class="vocal-dot"></i><i class="vocal-dot"></i><i class="vocal-dot"></i>';
  } else if (timed) {
    const { tokens, norm } = estimateWordTimings(raw);
    const words = [];
    for (const tok of tokens) {
      if (tok.space) {
        text.appendChild(document.createTextNode(tok.text));
      } else {
        const el = document.createElement('i');
        el.className = 'w';
        el.textContent = tok.text;
        text.appendChild(el);
        words.push({ el, start: tok.startW / norm, end: Math.min(1, tok.endW / norm), state: 0, pct: -1 });
      }
    }
    p._words = words;
  } else {
    text.textContent = raw;
  }
  const translated = document.createElement('span');
  translated.className = 'line-tr';
  p.append(text, translated);
  if (timed) p.addEventListener('click', () => control('seek', Math.max(0, line.t + lag)));
  return p;
}

function resetLineWords(el, allDone) {
  const words = el && el._words;
  if (!words) return;
  const target = allDone ? 2 : 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.state === target) continue;
    w.el.classList.toggle('w-done', allDone);
    w.el.classList.remove('w-cur');
    w.state = target;
    w.pct = -1;
  }
}

function updateActiveWords(el, frac) {
  const words = el && el._words;
  if (!words || !words.length) return;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (frac >= w.end) {
      if (w.state !== 2) {
        w.el.classList.remove('w-cur');
        w.el.classList.add('w-done');
        w.state = 2;
      }
    } else if (frac >= w.start) {
      if (w.state !== 1) {
        w.el.classList.remove('w-done');
        w.el.classList.add('w-cur');
        w.state = 1;
      }
    } else if (w.state !== 0) {
      w.el.classList.remove('w-cur', 'w-done');
      w.state = 0;
    }
  }
}

function renderLyricsList(lines, timed, skipTranslate = false) {
  const els = lines.map((line) => makeLyricElement(line, timed));
  lyrics = { timed, lines, els };
  active = -1;
  box.replaceChildren(...els);
  box.classList.toggle('untimed', !timed);
  box.scrollTop = 0;
  $('sync-row').hidden = !timed;
  if (translating && !skipTranslate) loadTranslation();
}

const lyricsCache = new Map();

async function loadLyrics() {
  const mine = track.key;

  // Option: skip online lookup and always transcribe locally
  if (opt('alwaysTranscribe')) {
    startTranscribe();
    return;
  }

  if (!opt('lyrics')) return lyricsNote('Lyrics are turned off in Settings.', true);

  // Instant hit if we already fetched lyrics for this song
  if (lyricsCache.has(mine)) {
    const cached = lyricsCache.get(mine);
    if (cached.instrumental) return lyricsNote('Instrumental. Just vibes.', true);
    if (!cached.lines) {
      onlineLyrics = null;
      startTranscribe();
      return;
    }
    onlineLyrics = { lines: cached.lines, timed: cached.timed };
    showingTranscript = false;
    updateTranscribeBtn();
    renderLyricsList(cached.lines, cached.timed);
    return;
  }

  lyricsNote('Looking for lyrics…');
  // Wait briefly (up to 350ms) for player metadata duration so song switches stay snappy
  for (let waited = 0; waited < 350 && !duration(); waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (!track || track.key !== mine) return;
  }
  if (!track || track.key !== mine) return;
  const fetchedDur = duration();
  const hit = await window.boost.lyrics({
    title: track.title,
    artist: track.artist,
    duration: fetchedDur,
    strict: source === 'file',
  });
  if (!track || track.key !== mine) return;
  if (hit && hit.instrumental) {
    lyricsCache.set(mine, { instrumental: true });
    return lyricsNote('Instrumental. Just vibes.', true);
  }
  if (!hit || (!hit.synced && !hit.plain)) {
    lyricsCache.set(mine, { lines: null });
    onlineLyrics = null;
    startTranscribe();
    return;
  }

  const timed = Boolean(hit.synced && hit.synced.length);
  const lines = timed ? hit.synced : hit.plain.split('\n').map((text) => ({ t: 0, text }));
  lyricsCache.set(mine, { lines, timed });
  capMap(lyricsCache, 25);
  onlineLyrics = { lines, timed };
  showingTranscript = false;
  updateTranscribeBtn();
  renderLyricsList(lines, timed);
}

// ---------- Local Whisper Transcription ----------
const transcriptCache = new Map();
let transcribeGen = 0;
let transcribingFile = false;
let showingTranscript = false;
let onlineLyrics = null;
let liveTranscribing = false;
let liveTarget = null;
let liveTrackKey = null;
let liveQueue = [];
let liveBusy = false;
let liveAnnounced = false;

const whisperModel = () => localStorage.getItem('whisper-model') || 'auto';
const whisperDevice = () => localStorage.getItem('whisper-device') || 'auto';
const whisperLang = () => localStorage.getItem('whisper-lang') || 'auto';
const ytCookies = () => localStorage.getItem('yt-cookies') || 'auto';

function updateTranscribeBtn() {
  const btn = $('transcribe');
  if (!btn) return;
  const activeState = transcribingFile || liveTranscribing || showingTranscript;
  btn.setAttribute('aria-pressed', String(activeState));
  if (transcribingFile) {
    btn.textContent = 'Transcribing…';
    btn.title = 'Transcribing full song locally…';
  } else if (liveTranscribing) {
    btn.textContent = 'Stop live';
    btn.title = 'Stop live transcription';
  } else if (showingTranscript && onlineLyrics) {
    btn.textContent = 'Original lyrics';
    btn.title = 'Switch back to online lyrics';
  } else {
    btn.textContent = 'Transcribe';
    btn.title = 'Transcribe full song locally with Whisper';
  }
}

function stopLiveTranscribe() {
  if (liveTranscribing && liveTarget) {
    window.boost.setCapture(false, liveTarget);
  }
  liveTranscribing = false;
  liveTarget = null;
  liveTrackKey = null;
  liveQueue = [];
  updateTranscribeBtn();
}

async function decodeFileTo16kInt16(file) {
  const buf = await file.arrayBuffer();
  const tempCtx = new AudioContext();
  try {
    const decoded = await tempCtx.decodeAudioData(buf);
    const targetLen = Math.max(1, Math.ceil(decoded.duration * 16000));
    const offline = new OfflineAudioContext(1, targetLen, 16000);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    const f32 = rendered.getChannelData(0);
    const out = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) {
      const s = Math.max(-1, Math.min(1, f32[i]));
      out[i] = (s * 32767) | 0;
    }
    return out;
  } finally {
    tempCtx.close().catch(() => {});
  }
}

async function transcribeLocalFile(forceFresh = false) {
  if (!currentFile || !track) return;
  const mine = track.key;
  const model = whisperModel();
  const device = whisperDevice();
  const language = whisperLang();
  const cacheKey = `${mine}\n${model}\n${language}`;
  if (!forceFresh && transcriptCache.has(cacheKey)) {
    showingTranscript = true;
    updateTranscribeBtn();
    renderLyricsList(transcriptCache.get(cacheKey), true);
    showStatus('Loaded cached local transcript.');
    return;
  }

  const myGen = ++transcribeGen;
  transcribingFile = true;
  updateTranscribeBtn();
  lyricsNote('Decoding audio locally…');
  try {
    const pcm16 = await decodeFileTo16kInt16(currentFile);
    if (myGen !== transcribeGen || !track || track.key !== mine) return;

    // Decode opening 8s first so lyrics pop in immediately, then stream in full 30s Whisper windows
    const FIRST_CHUNK = 16000 * 8;
    const CHUNK_SAMPLES = 16000 * 30;
    const totalSec = pcm16.length / 16000;
    const allLines = [];
    let backend = '';

    lyricsNote('Transcribing locally with Whisper…');
    for (let pos = 0; pos < pcm16.length;) {
      if (myGen !== transcribeGen || !track || track.key !== mine) return;
      const step = pos === 0 ? FIRST_CHUNK : CHUNK_SAMPLES;
      const end = Math.min(pcm16.length, pos + step);
      const slice = pcm16.subarray(pos, end);
      const offsetSec = pos / 16000;
      pos = end;
      const res = await window.boost.transcribe({
        pcm: new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength),
        model,
        device,
        language,
        title: track.title || '',
        artist: track.artist || '',
        offsetSec,
      });
      if (myGen !== transcribeGen || !track || track.key !== mine) return;
      if (res && res.error) {
        lyricsNote(`Local transcription failed: ${res.error}`, true);
        return;
      }
      if (res && res.backend) backend = res.backend;
      const chunkLines = (res && res.lines) || [];
      if (chunkLines.length) {
        if (!allLines.length) {
          allLines.push(...chunkLines);
          renderLyricsList(allLines, true, true);
        } else {
          for (const line of chunkLines) {
            allLines.push(line);
            const el = makeLyricElement(line, true);
            lyrics.lines.push(line);
            lyrics.els.push(el);
            box.appendChild(el);
          }
        }
      }
      const doneSec = Math.min(totalSec, pos / 16000);
      const via = backend ? ` (${backend})` : '';
      showStatus(`Transcribing ${fmt(doneSec)} / ${fmt(totalSec)}${via}…`);
    }

    if (!allLines.length) {
      lyricsNote('No vocals detected in this track.', true);
      return;
    }
    transcriptCache.set(cacheKey, allLines);
    capMap(transcriptCache, 25);
    showingTranscript = true;
    renderLyricsList(allLines, true);
    const via = backend ? ` (${backend})` : '';
    showStatus(`Transcribed ${allLines.length} lines locally${via}.`);
  } catch (err) {
    if (myGen === transcribeGen) lyricsNote(`Couldn't decode audio: ${err.message || err}`, true);
  } finally {
    if (myGen === transcribeGen) {
      transcribingFile = false;
      updateTranscribeBtn();
    }
  }
}

async function drainLiveQueue() {
  if (liveBusy || !liveQueue.length || !liveTranscribing) return;
  liveBusy = true;
  const chunk = liveQueue.shift();
  const mine = liveTrackKey;
  try {
    const res = await window.boost.transcribe({
      pcm: chunk.pcm,
      model: whisperModel(),
      device: whisperDevice(),
      language: whisperLang(),
      title: (track && track.title) || '',
      artist: (track && track.artist) || '',
      offsetSec: chunk.startTime || 0,
    });
    if (!liveTranscribing || !track || track.key !== mine) return;
    if (res && res.error) {
      showStatus(`Transcribe error: ${res.error}`);
      stopLiveTranscribe();
      return;
    }
    if (res && res.backend && !liveAnnounced) {
      liveAnnounced = true;
      showStatus(`Live transcription active (${res.backend}).`);
    }
    const incoming = (res && res.lines) || [];
    if (incoming.length) {
      if (!lyrics || !lyrics.timed) {
        renderLyricsList(incoming, true);
      } else {
        for (const line of incoming) {
          const el = makeLyricElement(line, true);
          lyrics.lines.push(line);
          lyrics.els.push(el);
          box.appendChild(el);
        }
      }
    }
  } finally {
    liveBusy = false;
    if (liveQueue.length && liveTranscribing) drainLiveQueue();
  }
}

window.boost.onPcm((chunk) => {
  if (!liveTranscribing || chunk.via !== liveTarget) return;
  // Keep queue bounded if CPU is slower than real-time
  if (liveQueue.length > 4) liveQueue.shift();
  liveQueue.push(chunk);
  drainLiveQueue();
});

window.boost.onTranscribeProgress((p) => {
  if (!p || (!transcribingFile && !liveTranscribing)) return;
  if (p.status === 'chunk' && transcribingFile) {
    if (Array.isArray(p.lines) && p.lines.length) {
      if (!lyrics || !lyrics.timed) {
        renderLyricsList(p.lines, true, true);
      } else {
        for (const line of p.lines) {
          const el = makeLyricElement(line, true);
          lyrics.lines.push(line);
          lyrics.els.push(el);
          box.appendChild(el);
        }
      }
    }
    if (typeof p.doneSec === 'number' && typeof p.totalSec === 'number' && p.totalSec > 0) {
      const via = p.backend ? ` (${p.backend})` : '';
      showStatus(`Transcribing ${fmt(p.doneSec)} / ${fmt(p.totalSec)}${via}…`);
    }
  } else if (p.status === 'stage' && p.text && transcribingFile) {
    if (!lyrics) lyricsNote(p.text);
    showStatus(p.text);
  } else if (p.status === 'progress' && typeof p.progress === 'number') {
    const label = `${p.label || 'Downloading Whisper model'}… ${p.progress}%`;
    if (!lyrics) lyricsNote(label);
    showStatus(label);
  } else if (p.status === 'transcribing' && transcribingFile && !lyrics) {
    lyricsNote('Transcribing vocals locally…');
  }
});

async function transcribeYouTubeTrack(forceFresh = false) {
  if (!track) return;
  const mine = track.key;
  const model = whisperModel();
  const device = whisperDevice();
  const language = whisperLang();
  const cacheKey = `${mine}\n${model}\n${language}`;
  if (!forceFresh && transcriptCache.has(cacheKey)) {
    showingTranscript = true;
    updateTranscribeBtn();
    renderLyricsList(transcriptCache.get(cacheKey), true);
    showStatus('Loaded cached local transcript.');
    return;
  }

  const myGen = ++transcribeGen;
  transcribingFile = true;
  updateTranscribeBtn();
  lyricsNote('Fetching YouTube audio…');
  try {
    const res = await window.boost.transcribeUrl({
      url: track.url || (source === 'web' ? view.getURL() : ''),
      art: track.art || '',
      title: track.title || '',
      artist: track.artist || '',
      model,
      device,
      language,
      cookies: ytCookies(),
    });
    if (myGen !== transcribeGen || !track || track.key !== mine) return;
    if (res && res.error) {
      if (res.error === 'Cancelled') return;
      showStatus(`${res.error} — falling back to live capture.`);
      transcribingFile = false;
      updateTranscribeBtn();
      startLiveCapture();
      return;
    }
    const lines = (res && res.lines) || [];
    if (!lines.length) {
      lyricsNote('No vocals detected in this track.', true);
      return;
    }
    transcriptCache.set(cacheKey, lines);
    capMap(transcriptCache, 25);
    showingTranscript = true;
    renderLyricsList(lines, true);
    const via = [res && res.model, res && res.backend].filter(Boolean).join(' · ');
    showStatus(`Transcribed full song (${lines.length} lines${via ? ` · ${via}` : ''}).`);
  } finally {
    if (myGen === transcribeGen) {
      transcribingFile = false;
      updateTranscribeBtn();
    }
  }
}

function startLiveCapture() {
  if (!track || (source !== 'web' && source !== 'chrome')) return;
  liveTranscribing = true;
  liveTarget = source;
  liveTrackKey = track.key;
  liveQueue = [];
  liveAnnounced = false;
  updateTranscribeBtn();
  lyricsNote('Listening to clean audio and transcribing locally…');
  window.boost.setCapture(true, source);
}

function startTranscribe(fromUserClick = false) {
  if (!track) return;
  if (transcribingFile) return;
  if (liveTranscribing) {
    stopLiveTranscribe();
    if (onlineLyrics) {
      showingTranscript = false;
      updateTranscribeBtn();
      renderLyricsList(onlineLyrics.lines, onlineLyrics.timed);
      showStatus('Restored online lyrics.');
    }
    return;
  }
  if (fromUserClick && showingTranscript) {
    if (onlineLyrics) {
      showingTranscript = false;
      updateTranscribeBtn();
      renderLyricsList(onlineLyrics.lines, onlineLyrics.timed);
      showStatus('Restored online lyrics.');
      return;
    }
    // No online lyrics exist: force a fresh re-transcribe instead of staying stuck on cache
    transcriptCache.delete(`${track.key}\n${whisperModel()}\n${whisperLang()}`);
  }
  const forceFresh = Boolean(fromUserClick && showingTranscript);
  if (source === 'file') {
    transcribeLocalFile(forceFresh);
  } else if (source === 'web' || source === 'chrome') {
    const isYouTube = /(youtube\.com|youtu\.be)/i.test(`${track.host || ''} ${track.url || ''}`);
    if (isYouTube && window.boost.transcribeUrl) {
      transcribeYouTubeTrack(forceFresh);
    } else {
      startLiveCapture();
    }
  }
}

$('transcribe').addEventListener('click', () => startTranscribe(true));

function showActiveLine(index) {
  const prev = active;
  active = index;
  if (prev >= 0 && lyrics.els[prev] && prev !== index) {
    resetLineWords(lyrics.els[prev], prev < index);
  }
  lyrics.els.forEach((el, i) => {
    const dist = Math.abs(i - index);
    el.classList.toggle('active', i === index);
    el.classList.toggle('near', dist === 1);
    el.classList.toggle('mid', dist === 2);
    el.classList.toggle('past', i < index);
    if (i !== index && el._words) resetLineWords(el, i < index);
  });
  // Follow along, unless you scrolled away yourself a moment ago.
  if (index >= 0 && performance.now() - scrolledAt > 3000) {
    const el = lyrics.els[index];
    box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2, behavior: 'smooth' });
  }
}
box.addEventListener('wheel', () => { scrolledAt = performance.now(); }, { passive: true });

function renderLag() {
  $('sync-out').textContent = `${lag > 0 ? '+' : ''}${lag.toFixed(1)}s`;
}
$('sync-earlier').addEventListener('click', () => { lag -= 0.5; renderLag(); });
$('sync-later').addEventListener('click', () => { lag += 0.5; renderLag(); });

// ---------- Now Playing: translation ----------
const langSelect = $('lang');
const saved = localStorage.getItem('lang') || navigator.language;
langSelect.value = [...langSelect.options].some((o) => o.value === saved) ? saved
  : [...langSelect.options].some((o) => o.value === saved.split('-')[0]) ? saved.split('-')[0] : 'en';
let translating = localStorage.getItem('translate') === 'on';
const translations = new Map(); // song + language -> translated lines

function renderTranslate() {
  $('translate').setAttribute('aria-pressed', String(translating));
  box.classList.toggle('translated', translating);
}

async function loadTranslation() {
  if (!lyrics || !lyrics.lines.length) return;
  const lang = langSelect.value;
  const wanted = lyrics;
  const firstTxt = (wanted.lines[0] && wanted.lines[0].text) || '';
  const lastTxt = (wanted.lines[wanted.lines.length - 1] && wanted.lines[wanted.lines.length - 1].text) || '';
  const mine = `${track.key}\n${lang}\n${wanted.lines.length}\n${firstTxt}\n${lastTxt}`;
  if (!translations.has(mine)) {
    // Stored as a promise so asking twice in a row sends one request, not two.
    translations.set(mine, window.boost.translate(wanted.lines.map((line) => line.text), lang).then((result) => {
      if (!result || !Array.isArray(result.lines)) return null;
      return result.lines;
    }));
    capMap(translations, 25);
  }
  const lines = await translations.get(mine);
  if (!lines) {
    translations.delete(mine); // let it be tried again
    return showStatus("The translator isn't answering (it limits how often you can ask). Try again in a few minutes.");
  }
  if (lyrics !== wanted || !translating || langSelect.value !== lang) return;
  let shownAny = false;
  wanted.els.forEach((el, i) => {
    const text = (lines[i] || '').trim();
    const same = !text || text.toLowerCase() === (wanted.lines[i].text || '').trim().toLowerCase();
    el.lastChild.textContent = same ? '' : text;
    if (!same) shownAny = true;
  });
  if (!shownAny) showStatus(`These lyrics are already in ${langSelect.selectedOptions[0].textContent}.`);
}

$('translate').addEventListener('click', () => {
  translating = !translating;
  localStorage.setItem('translate', translating ? 'on' : 'off');
  renderTranslate();
  if (translating) loadTranslation();
});
langSelect.addEventListener('change', () => {
  localStorage.setItem('lang', langSelect.value);
  if (translating) loadTranslation();
});

// ---------- meter + per-frame updates ----------
// ---------- look (theme) ----------
let barColors = { hot: '#ff3d1f', mid: '#ff9a1f', low: '#ffd600' };
function applyLook(name) {
  if (name !== 'starrail' && name !== 'material') name = 'blowout';
  document.body.dataset.theme = name;
  localStorage.setItem('look', name);
  for (const b of document.querySelectorAll('#look button')) b.classList.toggle('active', b.dataset.theme === name);
  const css = getComputedStyle(document.body);
  barColors = { hot: css.getPropertyValue('--hot').trim(), mid: css.getPropertyValue('--mid').trim(), low: css.getPropertyValue('--volt').trim() };
}
for (const b of document.querySelectorAll('#look button')) b.addEventListener('click', () => applyLook(b.dataset.theme));
applyLook(localStorage.getItem('look'));

const canvas = $('bars');
const g = canvas.getContext('2d');
let meter = { bars: [], peak: 0 };
let clipUntil = 0;
let meterAt = 0;
let shownDb = -60;
let bass = 0;
let clipAmt = 0;

window.boost.onMeter((m) => {
  meter = m;
  meterAt = performance.now();
  if (m.peak >= 1) {
    clipUntil = performance.now() + 250;
    $('over').textContent = `${(20 * Math.log10(m.peak)).toFixed(1)} dB over`;
  }
});

const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

function drawNowPlaying(clipping) {
  if (!track || stage.dataset.view !== 'now') return;
  const pos = position();
  const dur = duration();
  setText($('now-time'), fmt(pos));
  setText($('now-total'), fmt(dur));
  setText($('now-play'), isPaused() ? '▶' : '❚❚');
  if (!seeking) seek.value = dur ? (pos / dur) * 1000 : 0;
  seek.style.setProperty('--fill', `${seek.value / 10}%`);

  if (lyrics && lyrics.timed) {
    const t = pos - lag;
    let index = -1;
    while (index + 1 < lyrics.lines.length && lyrics.lines[index + 1].t <= t) index++;
    if (index !== active) showActiveLine(index);
    // Lightweight word-by-word highlight on ONLY the active line (skipped in calm mode)
    if (index >= 0 && lyrics.els[index] && !opt('calm')) {
      const start = lyrics.lines[index].t;
      const nextT = index + 1 < lyrics.lines.length ? lyrics.lines[index + 1].t : (dur || start + 5);
      // Cap estimated vocal duration so long instrumental pauses don't stretch a short line
      const wordCount = lyrics.els[index]._words ? lyrics.els[index]._words.length : 4;
      const maxVocal = Math.max(2.2, wordCount * 0.72);
      const span = Math.max(0.7, Math.min(nextT - start, maxVocal));
      const frac = Math.max(0, Math.min(1, (t - start) / span));
      updateActiveWords(lyrics.els[index], frac);
    }
  }

  // Everything on this screen breathes with the low end; clip effects smoothly fade in and dissolve out.
  const low = meter.bars.length ? meter.bars.slice(0, 8).reduce((a, b) => a + b, 0) / (8 * 255) : 0;
  bass += (low - bass) * (low > bass ? 0.5 : 0.12);
  const calm = opt('calm');
  const clipTarget = clipping && !calm ? 1 : 0;
  clipAmt += (clipTarget - clipAmt) * (clipTarget > clipAmt ? 0.24 : 0.055);
  if (clipAmt < 0.005) clipAmt = 0;
  stage.style.setProperty('--bass', calm ? '0' : bass.toFixed(3));
  stage.style.setProperty('--clip', calm ? '0' : clipAmt.toFixed(3));
  stage.classList.toggle('clipping', clipAmt > 0.02 && !calm);
  if (shaderBg) shaderBg.setBass(calm ? 0 : bass);
}

let meterIdleFrames = 0;
let displayBars = [];
let lastRms = 0;
function draw() {
  if (document.hidden) {
    requestAnimationFrame(draw);
    return;
  }
  const nowTs = performance.now();
  const age = nowTs - meterAt;
  const stale = age > 2200;
  if (stale) meter = { bars: [], peak: 0, rms: 0 };
  const activeNow = Boolean(track && stage.dataset.view === 'now');
  const clipping = nowTs < clipUntil;
  const targetBars = meter.bars || [];
  const hasBars = targetBars.length > 0;

  if (hasBars && age <= 450) {
    if (displayBars.length !== targetBars.length) displayBars = targetBars.slice();
    else {
      for (let i = 0; i < targetBars.length; i++) {
        const tgt = targetBars[i];
        displayBars[i] += (tgt - displayBars[i]) * (tgt > displayBars[i] ? 0.55 : 0.16);
      }
    }
    if (meter.rms > 0) lastRms = meter.rms;
  } else if (displayBars.length) {
    // Smooth natural decay instead of freezing rigidly then snapping blank
    let anyLeft = false;
    const decay = stale ? 0.84 : 0.96;
    for (let i = 0; i < displayBars.length; i++) {
      displayBars[i] *= decay;
      if (displayBars[i] > 1.5) anyLeft = true;
      else displayBars[i] = 0;
    }
    if (!anyLeft) {
      displayBars = [];
      lastRms = 0;
    }
  } else {
    lastRms = 0;
  }

  const barsVisible = displayBars.length > 0;
  // Performance optimization: skip redundant canvas redraws once idle and cleared
  if (barsVisible || clipping || meterIdleFrames < 2) {
    meterIdleFrames = barsVisible || clipping ? 0 : meterIdleFrames + 1;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (w > 0 && h > 0) {
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      g.clearRect(0, 0, w, h);
      const n = displayBars.length;
      if (n) {
        const gap = Math.max(dpr * 1.5, Math.round(dpr * 2));
        const bw = Math.max(dpr, (w - gap * (n - 1)) / n);
        const radius = Math.min(bw / 2, 3 * dpr);
        for (let i = 0; i < n; i++) {
          const level = displayBars[i] / 255;
          const bh = Math.max(2 * dpr, level * h);
          const x = i * (bw + gap);
          const y = h - bh;
          g.fillStyle = level > 0.9 ? barColors.hot : level > 0.72 ? barColors.mid : barColors.low;
          g.beginPath();
          g.roundRect(x, y, bw, bh, [radius, radius, radius, radius]);
          g.fill();
        }
      }
    }
    // Output level in dBFS (0 = digital maximum). Estimate from bars if older Chrome extension omits rms.
    let rmsVal = meter.rms > 0 ? meter.rms : (barsVisible ? lastRms : 0);
    if (rmsVal <= 0 && barsVisible) {
      let sq = 0;
      for (let i = 0; i < displayBars.length; i++) {
        const v = displayBars[i] / 255;
        sq += v * v;
      }
      rmsVal = Math.sqrt(sq / displayBars.length) * 0.7;
    }
    const target = rmsVal > 0 ? Math.max(-60, 20 * Math.log10(rmsVal)) : -60;
    shownDb += (target - shownDb) * (target > shownDb ? 0.5 : 0.15);
    setText($('level'), rmsVal > 0 ? `${shownDb.toFixed(1)} dBFS` : '— dBFS');
    $('level').classList.toggle('hot', rmsVal > 0 && shownDb > -6);
    $('clip-light').classList.toggle('on', clipping);
    if (!clipping && $('over').textContent.trim()) $('over').innerHTML = '&nbsp;';
    updateEngineStatus(clipping);
  }

  if (activeNow) drawNowPlaying(clipping);
  else if (shaderBg) shaderBg.setBass(0);
  requestAnimationFrame(draw);
}

render();
renderTranslate();
renderLag();
window.boost.setParams(params);
requestAnimationFrame(draw);

// ---------- Discord Rich Presence ----------
const discordOn = () => localStorage.getItem('discord') === 'on';
const discordNotes = {
  off: 'Show what you are playing on your Discord profile.',
  connecting: 'Connecting to Discord...',
  on: 'Showing on your Discord profile.',
  'no-discord': 'Waiting for the Discord app. Open it and this will connect by itself.',
  'bad-id': 'Paste your Discord application ID below first.',
};
function renderDiscord(state) {
  const on = discordOn();
  $('discord-toggle').setAttribute('aria-checked', on);
  $('discord-note').textContent = discordNotes[on ? state : 'off'] || discordNotes.off;
  if (on && state === 'bad-id') $('discord-setup').open = true;
}
function sendDiscordConfig() {
  window.boost.discordConfig({ enabled: discordOn(), clientId: $('discord-id').value.trim() });
}
$('discord-id').value = localStorage.getItem('discordId') || '';
$('discord-toggle').addEventListener('click', () => {
  localStorage.setItem('discord', discordOn() ? 'off' : 'on');
  sendDiscordConfig();
  renderDiscord(discordOn() ? 'connecting' : 'off');
  sentPresence = null;
});
$('discord-id').addEventListener('change', () => {
  localStorage.setItem('discordId', $('discord-id').value.trim());
  sendDiscordConfig();
});
window.boost.onDiscordState(renderDiscord);
sendDiscordConfig();
renderDiscord('off');
window.boost.discordState().then(renderDiscord);

// Tell Discord about the song, but only when something changed (a new song, pause/play, or a
// seek), because it's rate limited and its timer runs by itself in between.
let sentPresence = null;
setInterval(() => {
  if (!discordOn()) return;
  const playing = track && (source === 'file' ? Boolean(local.src) : true);
  const now = Date.now();
  const next = playing
    ? { key: track.key, paused: isPaused(), start: now - position() * 1000 }
    : null;
  const same = (!next && !sentPresence) || (next && sentPresence && next.key === sentPresence.key
    && next.paused === sentPresence.paused && Math.abs(next.start - sentPresence.start) < 2500);
  if (same) return;
  sentPresence = next;
  window.boost.discordPresence(next && {
    title: track.title, artist: track.artist, art: track.art, paused: next.paused,
    position: position(), duration: duration() || 0,
  });
}, 1000);

// ---------- Settings page (Material 3 HCT palette + swatches + brightness) ----------
let m3Mode = localStorage.getItem('m3-mode') === 'light' ? 'light' : 'dark';
let currentAccent = localStorage.getItem('accent') || '#6496f0';

function applyAccent(hex, mode = m3Mode) {
  currentAccent = hex.toLowerCase();
  m3Mode = mode === 'light' ? 'light' : 'dark';
  document.body.dataset.m3Mode = m3Mode;

  const scheme = window.MaterialHCT.materialScheme(currentAccent, m3Mode === 'dark');
  const vars = {
    '--m-primary': scheme.primary,
    '--m-on-primary': scheme.onPrimary,
    '--m-primary-container': scheme.primaryContainer,
    '--m-on-primary-container': scheme.onPrimaryContainer,
    '--m-secondary': scheme.secondary,
    '--m-secondary-container': scheme.secondaryContainer,
    '--m-on-secondary-container': scheme.onSecondaryContainer,
    '--m-tertiary': scheme.tertiary,
    '--m-error': scheme.error,
    '--m-on-error': scheme.onError,
    '--m-surface': scheme.surface,
    '--m-surface-lowest': scheme.surfaceContainerLowest,
    '--m-surface-1': scheme.surfaceContainerLow,
    '--m-surface-2': scheme.surfaceContainer,
    '--m-surface-3': scheme.surfaceContainerHigh,
    '--m-surface-highest': scheme.surfaceContainerHighest,
    '--m-on-surface': scheme.onSurface,
    '--m-on-surface-variant': scheme.onSurfaceVariant,
    '--m-outline': scheme.outline,
    '--m-outline-variant': scheme.outlineVariant,
  };
  for (const [k, v] of Object.entries(vars)) document.body.style.setProperty(k, v);
  localStorage.setItem('accent', currentAccent);
  localStorage.setItem('m3-mode', m3Mode);
  $('accent').value = currentAccent;
  for (const s of document.querySelectorAll('[data-swatch]')) {
    s.classList.toggle('active', s.dataset.swatch.toLowerCase() === currentAccent);
  }
  for (const b of document.querySelectorAll('#m3-brightness button')) {
    b.classList.toggle('active', b.dataset.bright === m3Mode);
  }
  applyLook(document.body.dataset.theme); // the meter reads its colors from the theme
}

// a switch row: shows the saved value, saves and reports changes
function bindSwitch(id, get, set) {
  const el = $(id);
  const show = () => el.setAttribute('aria-checked', get());
  el.addEventListener('click', () => { set(!get()); show(); });
  show();
}
const flip = (name, after) => [() => opt(name), (on) => { setOpt(name, on); if (after) after(on); }];
const calmBody = () => {
  document.body.classList.toggle('calm', opt('calm'));
  syncShaderPause();
  syncSnow();
};
const hostFlags = () => window.boost.appSettings({ alwaysOnTop: opt('top'), openAtLogin: opt('login') });

// ---------- Falling Snow Overlay (surface-accumulating + cursor-wipeable) ----------
const snowOverlay = window.createSnowOverlay ? window.createSnowOverlay($('snow-canvas')) : null;
function syncSnow() {
  if (!snowOverlay) return;
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  snowOverlay.setEnabled(opt('snow'));
  snowOverlay.setPaused(opt('calm') || reduced);
}

// ---------- WebGL Background Shaders (Waves / Mesh / Silk + custom color) ----------
const shaderBg = window.createShaderBg ? window.createShaderBg($('shader-bg')) : null;
let shaderMode = localStorage.getItem('shader-mode') || 'waves';
let shaderColor = localStorage.getItem('shader-color') || '#689794';

function syncShaderPause() {
  if (!shaderBg) return;
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hideForWeb = stage.dataset.view === 'web';
  shaderBg.setPaused(opt('calm') || reduced || hideForWeb);
}

function applyShader(mode = shaderMode, hex = shaderColor) {
  shaderMode = ['off', 'waves', 'mesh', 'silk'].includes(mode) ? mode : 'off';
  shaderColor = String(hex || '#689794').toLowerCase();
  localStorage.setItem('shader-mode', shaderMode);
  localStorage.setItem('shader-color', shaderColor);
  document.body.classList.toggle('shader-on', shaderMode !== 'off');
  stage.style.setProperty('--shader-glow', `${shaderColor}88`);
  if ($('shader-color')) $('shader-color').value = shaderColor;
  for (const b of document.querySelectorAll('#shader-mode button')) {
    b.classList.toggle('active', b.dataset.shader === shaderMode);
  }
  for (const s of document.querySelectorAll('.shader-swatch')) {
    s.classList.toggle('active', s.dataset.shaderColor.toLowerCase() === shaderColor);
  }
  if (shaderBg) shaderBg.set(shaderMode, shaderColor);
  syncShaderPause();
}

for (const b of document.querySelectorAll('#shader-mode button')) {
  b.addEventListener('click', () => applyShader(b.dataset.shader, shaderColor));
}
for (const s of document.querySelectorAll('.shader-swatch')) {
  s.addEventListener('click', () => applyShader(shaderMode, s.dataset.shaderColor));
}
if ($('shader-color')) {
  $('shader-color').addEventListener('input', () => applyShader(shaderMode, $('shader-color').value));
}

bindSwitch('set-snow', ...flip('snow', syncSnow));
bindSwitch('set-calm', ...flip('calm', calmBody));
bindSwitch('set-autonow', ...flip('autonow'));
bindSwitch('set-lyrics', ...flip('lyrics', () => { if (track) loadLyrics(); }));
bindSwitch('set-always-transcribe', ...flip('alwaysTranscribe', () => { if (track) loadLyrics(); }));
bindSwitch('set-top', ...flip('top', hostFlags));
bindSwitch('set-login', ...flip('login', hostFlags));
calmBody();
syncSnow();
applyShader(shaderMode, shaderColor);
if (opt('top')) hostFlags();

$('accent').addEventListener('input', () => applyAccent($('accent').value));
for (const s of document.querySelectorAll('[data-swatch]')) {
  s.addEventListener('click', () => applyAccent(s.dataset.swatch));
}
for (const b of document.querySelectorAll('#m3-brightness button')) {
  b.addEventListener('click', () => applyAccent(currentAccent, b.dataset.bright));
}
applyAccent(currentAccent, m3Mode);
updateNav();

// the language list is the one on Now Playing; this is a second handle on it
for (const o of langSelect.options) $('set-lang').add(new Option(o.textContent, o.value));
$('set-lang').value = langSelect.value;
$('set-lang').addEventListener('change', () => {
  langSelect.value = $('set-lang').value;
  langSelect.dispatchEvent(new Event('change'));
});
langSelect.addEventListener('change', () => { $('set-lang').value = langSelect.value; });

const whisperSelect = $('set-whisper');
if (whisperSelect) {
  whisperSelect.value = whisperModel();
  whisperSelect.addEventListener('change', () => {
    localStorage.setItem('whisper-model', whisperSelect.value);
  });
}
const whisperDeviceSelect = $('set-whisper-device');
if (whisperDeviceSelect) {
  whisperDeviceSelect.value = whisperDevice();
  whisperDeviceSelect.addEventListener('change', () => {
    localStorage.setItem('whisper-device', whisperDeviceSelect.value);
  });
}
const whisperLangSelect = $('set-whisper-lang');
if (whisperLangSelect) {
  whisperLangSelect.value = whisperLang();
  whisperLangSelect.addEventListener('change', () => {
    localStorage.setItem('whisper-lang', whisperLangSelect.value);
  });
}
const ytCookiesSelect = $('set-yt-cookies');
if (ytCookiesSelect) {
  ytCookiesSelect.value = ytCookies();
  ytCookiesSelect.addEventListener('change', () => {
    localStorage.setItem('yt-cookies', ytCookiesSelect.value);
  });
}
if ($('open-cookies-folder')) {
  $('open-cookies-folder').addEventListener('click', () => {
    if (window.boost.showCookiesFolder) window.boost.showCookiesFolder();
  });
}

function toggleSettings() {
  if (stage.dataset.view === 'settings') return setView(viewBefore, true);
  viewBefore = stage.dataset.view;
  setView('settings');
}
$('settings-btn').addEventListener('click', toggleSettings);
$('settings-done').addEventListener('click', toggleSettings);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && stage.dataset.view === 'settings') toggleSettings();
});

$('set-reset').addEventListener('click', () => {
  if (!confirm('Reset every setting, including boost levels?')) return;
  for (const k of Object.keys(localStorage)) localStorage.removeItem(k);
  window.boost.appSettings({ alwaysOnTop: false, openAtLogin: false });
  window.boost.discordConfig({ enabled: false, clientId: '' });
  location.reload();
});
