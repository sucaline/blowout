const $ = (id) => document.getElementById(id);

// ---------- settings (kept in this window's storage) ----------
const OPT_DEFAULTS = { adblock: true, autonow: true, lyrics: true, transcribeEnabled: true, alwaysTranscribe: false, calm: false, snow: false, top: false, login: false, ytInApp: true, ytmInApp: false, ytmAck: false };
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
  const isYt = activeView === 'yt';
  const isMusic = activeView === 'web' || activeView === 'ytm' || activeView === 'ytm-signin';
  for (const b of document.querySelectorAll('.nav-item[data-nav]')) {
    const on = b.dataset.nav === 'home'
      ? isHome
      : b.dataset.nav === 'yt'
        ? isYt
        : b.dataset.nav === 'web'
          ? isMusic
          : b.dataset.nav === activeView;
    b.classList.toggle('active', on);
  }
  const webBtn = $('nav-web');
  if (webBtn) {
    webBtn.title = opt('ytmInApp') ? 'In-App YouTube Music' : 'Web Player (YouTube Music)';
  }
  const ytBtn = $('nav-yt');
  if (ytBtn) {
    ytBtn.title = opt('ytInApp') ? 'YouTube' : 'YouTube (Web)';
  }
  if (address) {
    address.placeholder = activeView === 'yt'
      ? 'Search YouTube or paste a link…'
      : (opt('ytmInApp') && opt('ytmAck'))
        ? 'Search YouTube Music or paste a link…'
        : 'Paste a link or search a song…';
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
  if ($('ytm-bg')) $('ytm-bg').style.backgroundImage = art ? `url(${JSON.stringify(art)})` : '';
  if ($('yt-bg') && isYouTubeTrack(info)) $('yt-bg').style.backgroundImage = art ? `url(${JSON.stringify(art)})` : '';
  if (typeof syncYtmMini === 'function') syncYtmMini();
  if (typeof syncYtMini === 'function') syncYtMini();
  $('now-page').hidden = source !== 'web';
  $('now-page').textContent = opt('ytmInApp') ? 'Music' : 'Source';
  $('loop').hidden = false;
  if (source === 'web' || source === 'chrome') {
    window.boost.control('loop', looping ? 1 : 0, source);
  }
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

function isYouTubeTrack(info = track) {
  if (stage.dataset.view === 'yt' && source === 'web') return true;
  const h = (info && info.host) || '';
  return /^(www\.|m\.)?youtube\.com$/i.test(h);
}

const MUSIC_SITES = /^(music\.youtube\.com|open\.spotify\.com|www\.deezer\.com)$/;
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
    if (opt('autonow') && !isYouTubeTrack(info)) setView('now');
    return;
  }
  const fresh = setTrack({ ...info, at: performance.now() });
  // Picking a song on a music site jumps to Now Playing; YouTube stays in the YouTube client (no lyrics).
  if (fresh && info.clicked && !isYouTubeTrack(info) && (source === 'chrome' || MUSIC_SITES.test(info.host)) && opt('autonow')) setView('now');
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
  const raw = String(text || '').trim();
  if (!raw) return;
  const isDirectUrl = /^https?:\/\//i.test(raw) || /^spotify:/i.test(raw) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(raw);

  // Route YouTube URLs (and searches while in YouTube) into the native In-App YouTube client
  if (opt('ytInApp')) {
    if (/^https?:\/\/(www\.|m\.)?youtube\.com\/?$/i.test(raw)) {
      openYtView();
      return;
    }
    const ytDirectVid = /^https?:\/\/(?:(?:www\.|m\.)?youtube\.com\/watch\?[^#]*\bv=|youtu\.be\/)([A-Za-z0-9_-]{11})/i.exec(raw);
    if (ytDirectVid && !/^https?:\/\/music\.youtube\.com/i.test(raw)) {
      watchYtVideo({ videoId: ytDirectVid[1] });
      return;
    }
    if (!isDirectUrl && stage.dataset.view === 'yt') {
      openYtSearch(raw);
      return;
    }
  }

  // When In-App YouTube Music is enabled, searches & YouTube Music links stay inside the native player
  if (opt('ytmInApp') && opt('ytmAck')) {
    if (!isDirectUrl) {
      openYtmSearch(raw);
      return;
    }
    const ytVid = /(?:youtube\.com\/watch\?[^#]*\bv=|youtu\.be\/)([A-Za-z0-9_-]{11})/i.exec(raw);
    if (ytVid) {
      const listMatch = /[?&]list=([A-Za-z0-9_-]+)/i.exec(raw);
      playYtmTrack({ videoId: ytVid[1], playlistId: listMatch ? listMatch[1] : '' });
      return;
    }
    if (/^https?:\/\/music\.youtube\.com\/?$/i.test(raw)) {
      openYtmView();
      return;
    }
  }
  if (!isDirectUrl && opt('ytInApp')) {
    openYtSearch(raw);
    return;
  }
  const url = toUrl(raw);
  if (!url) return;
  // Spotify's web player needs Widevine DRM, which WebKitGTK does not have
  if (window.boost.isLinux && /^https?:\/\/open\.spotify\.com(\/|$)/i.test(url)) {
    setView('empty', true);
    $('link-steps').hidden = false;
    showStatus("Spotify can't play inside BLOWOUT on Linux. Play it in Chrome with BLOWOUT Link instead.");
    return;
  }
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
$('nav-home').addEventListener('click', () => {
  if (track && isYouTubeTrack() && opt('ytInApp')) {
    openYtView();
    return;
  }
  setView(track ? 'now' : 'empty', true);
});
if ($('nav-yt')) {
  $('nav-yt').addEventListener('click', () => {
    if (opt('ytInApp')) {
      openYtView();
      return;
    }
    openLink('https://www.youtube.com/');
  });
}
$('nav-web').addEventListener('click', () => {
  if (opt('ytmInApp') && opt('ytmAck')) {
    openYtmView();
    return;
  }
  if (hasWeb) setView('web', true);
  else openLink('https://music.youtube.com/');
});
$('back').addEventListener('click', () => {
  if (stage.dataset.view === 'settings') toggleSettings();
  else if (stage.dataset.view === 'ytm-signin') setView(ytmSigninReturnView || 'ytm', true);
  else if (stage.dataset.view === 'yt' && ytWatchVideoId) {
    exitYtWatch();
  } else if (stage.dataset.view === 'ytm' && ytmPlaylistStack) {
    ytmPlaylistStack = null;
    renderYtmTab();
  } else if (stage.dataset.view === 'now' && source === 'web') {
    setView(opt('ytmInApp') && opt('ytmAck') ? 'ytm' : 'web', true);
  } else if (stage.dataset.view === 'web' && view.canGoBack()) view.goBack();
});
$('now-toggle').addEventListener('click', () => setView('now', true));
$('now-page').addEventListener('click', () => setView(opt('ytmInApp') && opt('ytmAck') ? 'ytm' : 'web', true));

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
  // Names the song in the desktop's media controls
  if (window.boost.isLinux) navigator.mediaSession.metadata = new MediaMetadata(named);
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
let looping = false;
function setLooping(on) {
  looping = Boolean(on);
  local.loop = looping;
  $('loop').setAttribute('aria-pressed', String(looping));
  if ($('ytm-mini-loop')) $('ytm-mini-loop').setAttribute('aria-pressed', String(looping));
  if ($('yt-mini-loop')) $('yt-mini-loop').setAttribute('aria-pressed', String(looping));
  if ($('yt-watch-loop')) $('yt-watch-loop').setAttribute('aria-pressed', String(looping));
  window.boost.control('loop', looping ? 1 : 0, 'all');
  showStatus(looping ? 'Looping current song.' : 'Loop off.');
}
$('loop').addEventListener('click', () => setLooping(!looping));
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
  if (isYouTubeTrack()) {
    onlineLyrics = null;
    showingTranscript = false;
    lyricsNote('Lyrics are disabled for YouTube.', true);
    return;
  }
  const mine = track.key;

  // Option: skip online lookup and always transcribe locally
  if (opt('transcribeEnabled') && opt('alwaysTranscribe')) {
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
      if (opt('transcribeEnabled')) startTranscribe();
      else lyricsNote('No lyrics found.', true);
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
    if (opt('transcribeEnabled')) startTranscribe();
    else lyricsNote('No lyrics found.', true);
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
  btn.hidden = !opt('transcribeEnabled');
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
  if (!opt('transcribeEnabled')) {
    if (fromUserClick) showStatus('Local AI transcription is turned off in Settings.');
    return;
  }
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
  const bassStr = calm ? '0' : bass.toFixed(2);
  const clipStr = calm ? '0' : clipAmt.toFixed(2);
  if (bassStr !== lastBassVar) { stage.style.setProperty('--bass', bassStr); lastBassVar = bassStr; }
  if (clipStr !== lastClipVar) { stage.style.setProperty('--clip', clipStr); lastClipVar = clipStr; }
  stage.classList.toggle('clipping', clipAmt > 0.02 && !calm);
  if (shaderBg) shaderBg.setBass(calm ? 0 : bass);
}

let lastBassVar = '';
let lastClipVar = '';
let drawRaf = 0;
let meterIdleFrames = 0;
let displayBars = [];
let lastRms = 0;
function draw() {
  drawRaf = 0;
  if (document.hidden) return;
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
  else if (stage.dataset.view === 'ytm' || stage.dataset.view === 'yt') {
    const low = meter.bars.length ? meter.bars.slice(0, 8).reduce((a, b) => a + b, 0) / (8 * 255) : 0;
    bass += (low - bass) * (low > bass ? 0.5 : 0.12);
    if (shaderBg) shaderBg.setBass(opt('calm') ? 0 : bass);
    if ($('ytm-mini-play')) setText($('ytm-mini-play'), isPaused() ? '▶' : '❚❚');
    if ($('yt-mini-play')) setText($('yt-mini-play'), isPaused() ? '▶' : '❚❚');
  } else if (shaderBg) shaderBg.setBass(0);
  drawRaf = requestAnimationFrame(draw);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !drawRaf) drawRaf = requestAnimationFrame(draw);
});

render();
renderTranslate();
renderLag();
window.boost.setParams(params);
drawRaf = requestAnimationFrame(draw);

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

let accentGen = 0;
async function applyAccent(hex, mode = m3Mode) {
  currentAccent = hex.toLowerCase();
  m3Mode = mode === 'light' ? 'light' : 'dark';
  document.body.dataset.m3Mode = m3Mode;
  localStorage.setItem('accent', currentAccent);
  localStorage.setItem('m3-mode', m3Mode);
  $('accent').value = currentAccent;
  for (const s of document.querySelectorAll('[data-swatch]')) {
    s.classList.toggle('active', s.dataset.swatch.toLowerCase() === currentAccent);
  }
  for (const b of document.querySelectorAll('#m3-brightness button')) {
    b.classList.toggle('active', b.dataset.bright === m3Mode);
  }

  const gen = ++accentGen;
  const scheme = window.boost && window.boost.hctScheme
    ? await window.boost.hctScheme(currentAccent, m3Mode === 'dark')
    : null;
  if (!scheme || gen !== accentGen) return;

  if (Array.isArray(scheme.shaderStops) && scheme.shaderStops.length === 12) {
    window.__blowoutShaderStops = scheme.shaderStops;
  }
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
  const hideForWeb = stage.dataset.view === 'web' || stage.dataset.view === 'ytm-signin';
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

const applyAdblock = async () => {
  const url = await window.boost.adblock(opt('adblock'));
  if (url) view.src = url;
};
bindSwitch('set-adblock', ...flip('adblock', applyAdblock));
applyAdblock();
bindSwitch('set-snow', ...flip('snow', syncSnow));
bindSwitch('set-calm', ...flip('calm', calmBody));
bindSwitch('set-autonow', ...flip('autonow'));
bindSwitch('set-lyrics', ...flip('lyrics', () => { if (track) loadLyrics(); }));
const syncTranscribeEnabled = () => {
  const on = opt('transcribeEnabled');
  if ($('set-always-transcribe')) $('set-always-transcribe').setAttribute('aria-disabled', String(!on));
  updateTranscribeBtn();
  if (!on) {
    transcribeGen++;
    transcribingFile = false;
    showingTranscript = false;
    stopLiveTranscribe();
    if (window.boost.unloadTranscriber) window.boost.unloadTranscriber();
    if (track) loadLyrics();
  } else if (track) {
    loadLyrics();
  }
};
bindSwitch('set-transcribe-enabled', ...flip('transcribeEnabled', syncTranscribeEnabled));
bindSwitch('set-always-transcribe', ...flip('alwaysTranscribe', () => { if (track) loadLyrics(); }));
if ($('set-always-transcribe')) $('set-always-transcribe').setAttribute('aria-disabled', String(!opt('transcribeEnabled')));
updateTranscribeBtn();
bindSwitch('set-top', ...flip('top', hostFlags));
bindSwitch('set-login', ...flip('login', hostFlags));
if (window.boost.isLinux) {
  $('set-login-name').textContent = 'Start at login';
  $('set-login').setAttribute('aria-label', 'Start at login');
  window.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.altKey || e.shiftKey) return;
    const key = e.key.toLowerCase();
    if (key === 'o') $('file-input').click();
    else if (key === 'l') address.select();
    else return;
    e.preventDefault();
  });
}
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
if ($('clear-lyrics-cache')) {
  $('clear-lyrics-cache').addEventListener('click', async () => {
    lyricsCache.clear();
    transcriptCache.clear();
    onlineLyrics = null;
    showingTranscript = false;
    lyrics = null;
    if (window.boost.clearLyricsCache) await window.boost.clearLyricsCache();
    showStatus('Cleared cached lyrics, transcripts, and translations.');
    if (track) loadLyrics();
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

// ---------- In-App YouTube Music Player (Google Sign-In + Native Lyrics-Styled Glass UI) ----------
let ytmAuth = { signedIn: false, ready: false, name: '', handle: '', avatar: '' };
let ytmTab = 'home';
let ytmPlaylistStack = null; // { title, subtitle, art, playlistId, tracks }
let ytmHomeCache = null;
let ytmLibraryCache = null;
let ytmSearchQuery = '';
let ytmSearchCache = null;
let ytmSigninReturnView = 'ytm';
let ytmEngineBooted = false;

const ytmAckBox = $('set-ytm-ack');
const ytmAckRow = $('ytm-ack-row');
const ytmToggle = $('set-ytm-inapp');
const ytmBody = $('ytm-body');

function rescanSnowSoon() {
  if (typeof snowOverlay !== 'undefined' && snowOverlay) {
    requestAnimationFrame(() => snowOverlay.rescan());
  }
}

function renderYtmSettingsUi() {
  const ack = opt('ytmAck');
  const on = ack && opt('ytmInApp');
  if (ytmAckBox) ytmAckBox.checked = ack;
  if (ytmToggle) {
    ytmToggle.setAttribute('aria-checked', String(on));
    ytmToggle.setAttribute('aria-disabled', String(!ack));
  }
  const statusEl = $('ytm-account-status');
  const signinBtn = $('ytm-signin-btn');
  const signoutBtn = $('ytm-signout-btn');
  if (statusEl) {
    if (ytmAuth.signedIn) {
      const who = ytmAuth.name || ytmAuth.handle || 'Google account';
      statusEl.textContent = `Signed in as ${who}.`;
    } else if (on && !ytmAuth.ready) {
      statusEl.textContent = 'Checking YouTube Music session… Sign in with Google if prompted.';
    } else {
      statusEl.textContent = 'Not signed in. Sign in with Google to enable in-app playback.';
    }
  }
  if (signinBtn) signinBtn.textContent = ytmAuth.signedIn ? 'Switch account' : 'Sign in with Google';
  if (signoutBtn) signoutBtn.hidden = !ytmAuth.signedIn;

  // Header account pill + Gate vs App visibility
  const userName = $('ytm-user-name');
  const userAvatar = $('ytm-user-avatar');
  if (userName) userName.textContent = ytmAuth.name || ytmAuth.handle || 'YouTube Music';
  if (userAvatar) {
    if (ytmAuth.avatar && /^https:\/\//.test(ytmAuth.avatar)) {
      userAvatar.src = ytmAuth.avatar;
      userAvatar.hidden = false;
    } else {
      userAvatar.hidden = true;
    }
  }
  if ($('ytm-gate')) $('ytm-gate').hidden = Boolean(ytmAuth.signedIn);
  if ($('ytm-app')) $('ytm-app').hidden = !ytmAuth.signedIn;
  updateNav();
}

function syncYtmMini() {
  const mini = $('ytm-mini');
  if (!mini) return;
  if (!track) {
    mini.hidden = true;
    return;
  }
  mini.hidden = false;
  setText($('ytm-mini-title'), track.title || '');
  setText($('ytm-mini-artist'), track.artist || '');
  setText($('ytm-mini-play'), isPaused() ? '▶' : '❚❚');
  const artEl = $('ytm-mini-art');
  const art = /^https:\/\//.test(track.art || '') ? track.art : '';
  if (artEl) {
    artEl.hidden = !art;
    if (art) artEl.src = art;
  }
  if ($('ytm-bg') && art) $('ytm-bg').style.backgroundImage = `url(${JSON.stringify(art)})`;
  rescanSnowSoon();
}

let activeEngineHost = '';

async function ensureYtmEngine() {
  if (!window.boost.ytmInit) return;
  if (!ytmEngineBooted || activeEngineHost !== 'ytm') {
    ytmEngineBooted = true;
    activeEngineHost = 'ytm';
    await window.boost.ytmInit();
  }
  const st = await window.boost.ytmAuthState();
  if (st) applyYtmAuth(st);
}

function applyYtmAuth(next) {
  const wasSignedIn = ytmAuth.signedIn;
  ytmAuth = { ...ytmAuth, ...(next || {}) };
  renderYtmSettingsUi();
  if (typeof renderYtSettingsUi === 'function') renderYtSettingsUi();
  if (ytmAuth.signedIn && !wasSignedIn) {
    ytmHomeCache = null;
    ytmLibraryCache = null;
    ytHomeCache = null;
    ytSubsCache = null;
    ytLibraryCache = null;
    if (stage.dataset.view === 'ytm-signin') {
      const target = ytmSigninReturnView === 'yt' ? 'yt' : 'ytm';
      showStatus(`Signed in${ytmAuth.name ? ` as ${ytmAuth.name}` : ''} — ready.`);
      setView(target, true);
      if (target === 'yt') renderYtTab(true);
      else renderYtmTab(true);
    } else if (stage.dataset.view === 'ytm') {
      renderYtmTab(true);
    } else if (stage.dataset.view === 'yt' && !ytWatchVideoId) {
      renderYtTab(true);
    }
  }
  rescanSnowSoon();
}

function startYtmSignin(returnTo = 'ytm') {
  ytmSigninReturnView = returnTo;
  ytmEngineBooted = true;
  setView('ytm-signin', true);
  // Wait one frame for layout bounds to settle before positioning the native WebView2
  requestAnimationFrame(async () => {
    if (!window.boost.ytmSignin) return;
    const res = await window.boost.ytmSignin();
    if (res && res.error) showStatus(`Sign-in error: ${res.error}`);
  });
}

async function openYtmView() {
  if (!opt('ytmInApp') || !opt('ytmAck')) {
    setView('settings');
    showStatus('Enable In-App YouTube Music in Settings first.');
    return;
  }
  setView('ytm', true);
  syncYtmMini();
  await ensureYtmEngine();
  if (ytmAuth.signedIn) {
    renderYtmTab();
  } else {
    rescanSnowSoon();
  }
}

async function openYtmSearch(query) {
  ytmSearchQuery = String(query || '').trim();
  ytmTab = 'search';
  ytmPlaylistStack = null;
  if ($('ytm-search-input')) $('ytm-search-input').value = ytmSearchQuery;
  await openYtmView();
  if (ytmAuth.signedIn) {
    ytmSearchCache = null;
    renderYtmTab(true);
  }
}

async function ytmRpcWithRetry(action, payload = {}, tries = 5) {
  for (let i = 0; i < tries; i++) {
    const res = await window.boost.ytmRpc(action, payload);
    if (res && !res.error) return res;
    const msg = (res && res.error) || '';
    if (/still starting|still loading/i.test(msg) && i < tries - 1) {
      await new Promise((r) => setTimeout(r, 900));
      continue;
    }
    return res || { error: 'No response from YouTube Music engine' };
  }
}

async function playYtmTrack(item) {
  if (!item || (!item.videoId && !item.playlistId)) return;
  if (!ytmAuth.signedIn) {
    startYtmSignin('ytm');
    return;
  }
  local.pause();
  window.boost.pause('chrome');
  source = 'web';
  hasWeb = true;
  await ensureYtmEngine();
  showStatus(`Playing ${item.title || 'track'}…`);
  const res = await ytmRpcWithRetry('play', {
    videoId: item.videoId || '',
    playlistId: item.playlistId || '',
  });
  if (res && res.error) {
    showStatus(`Could not start playback: ${res.error}`);
    return;
  }
  if (opt('autonow')) setView('now', true);
}

function makeYtmArtFallback() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '28');
  svg.setAttribute('height', '28');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.innerHTML = '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>';
  return svg;
}

function buildYtmCard(item) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ytm-card';

  const artWrap = document.createElement('div');
  artWrap.className = 'ytm-card-art' + (item.liked ? ' liked' : '');
  if (item.art && /^https:\/\//.test(item.art)) {
    const img = document.createElement('img');
    img.src = item.art;
    img.alt = '';
    img.loading = 'lazy';
    artWrap.appendChild(img);
  } else {
    artWrap.appendChild(makeYtmArtFallback());
  }
  const playDot = document.createElement('span');
  playDot.className = 'ytm-card-play';
  playDot.textContent = '▶';
  artWrap.appendChild(playDot);

  const title = document.createElement('span');
  title.className = 'ytm-card-title';
  title.textContent = item.title || 'Untitled';

  const sub = document.createElement('span');
  sub.className = 'ytm-card-sub';
  sub.textContent = item.subtitle || (item.type === 'song' ? 'Song' : 'Playlist');

  btn.append(artWrap, title, sub);
  btn.addEventListener('click', () => {
    if (item.type === 'song' && item.videoId) {
      playYtmTrack(item);
    } else if (item.browseId || item.playlistId) {
      openYtmPlaylist(item);
    }
  });
  return btn;
}

function buildYtmRow(item, curVideoId = '') {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ytm-row';
  if (item.selected || (curVideoId && item.videoId && item.videoId === curVideoId)) {
    btn.classList.add('playing');
  }

  const img = document.createElement('img');
  img.className = 'ytm-row-art';
  img.alt = '';
  img.loading = 'lazy';
  if (item.art && /^https:\/\//.test(item.art)) img.src = item.art;

  const meta = document.createElement('div');
  meta.className = 'ytm-row-meta';
  const title = document.createElement('span');
  title.className = 'ytm-row-title';
  title.textContent = item.title || 'Untitled';
  const sub = document.createElement('span');
  sub.className = 'ytm-row-sub';
  sub.textContent = item.subtitle || '';
  meta.append(title, sub);

  const dur = document.createElement('span');
  dur.className = 'ytm-row-dur';
  dur.textContent = item.duration || '';

  btn.append(img, meta, dur);
  btn.addEventListener('click', () => playYtmTrack(item));
  return btn;
}

function setYtmNote(text) {
  if (!ytmBody) return;
  const p = document.createElement('p');
  p.className = 'ytm-note';
  p.textContent = text;
  ytmBody.replaceChildren(p);
  rescanSnowSoon();
}

async function openYtmPlaylist(item) {
  setYtmNote(`Loading ${item.title || 'playlist'}…`);
  const res = await ytmRpcWithRetry('playlist', {
    browseId: item.browseId || '',
    playlistId: item.playlistId || '',
  });
  if (!res || res.error) {
    setYtmNote((res && res.error) || 'Could not load playlist.');
    return;
  }
  ytmPlaylistStack = res;
  renderYtmPlaylistView(res);
}

function renderYtmPlaylistView(pl) {
  if (!ytmBody) return;
  const frag = document.createDocumentFragment();

  const head = document.createElement('div');
  head.className = 'ytm-pl-head';
  const art = document.createElement('img');
  art.className = 'ytm-pl-art';
  art.alt = '';
  if (pl.art && /^https:\/\//.test(pl.art)) art.src = pl.art;
  else if (pl.tracks && pl.tracks[0] && pl.tracks[0].art) art.src = pl.tracks[0].art;

  const info = document.createElement('div');
  info.className = 'ytm-pl-info';
  const h2 = document.createElement('h2');
  h2.textContent = pl.title || 'Playlist';
  const sub = document.createElement('p');
  sub.textContent = pl.subtitle || `${(pl.tracks || []).length} tracks`;

  const actions = document.createElement('div');
  actions.className = 'ytm-pl-actions';
  const playAll = document.createElement('button');
  playAll.type = 'button';
  playAll.className = 'btn btn-volt';
  playAll.textContent = 'Play all';
  playAll.addEventListener('click', () => {
    const first = pl.tracks && pl.tracks[0];
    if (first) playYtmTrack({ videoId: first.videoId, playlistId: pl.playlistId || first.playlistId, title: first.title });
    else if (pl.playlistId) playYtmTrack({ playlistId: pl.playlistId, title: pl.title });
  });
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'ghost-pill';
  backBtn.textContent = 'Back';
  backBtn.addEventListener('click', () => {
    ytmPlaylistStack = null;
    renderYtmTab();
  });
  actions.append(playAll, backBtn);
  info.append(h2, sub, actions);
  head.append(art, info);
  frag.appendChild(head);

  const list = document.createElement('div');
  list.className = 'ytm-list';
  const tracks = pl.tracks || [];
  if (!tracks.length) {
    const empty = document.createElement('p');
    empty.className = 'ytm-note';
    empty.textContent = 'No playable tracks found in this playlist.';
    frag.appendChild(empty);
  } else {
    for (const tr of tracks) list.appendChild(buildYtmRow(tr));
    frag.appendChild(list);
  }
  ytmBody.replaceChildren(frag);
  ytmBody.scrollTop = 0;
  rescanSnowSoon();
}

async function renderYtmTab(forceFresh = false) {
  if (!ytmBody || !ytmAuth.signedIn) return;
  for (const b of document.querySelectorAll('.ytm-tab')) {
    const on = b.dataset.ytmTab === ytmTab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  }
  if ($('ytm-search-clear') && $('ytm-search-input')) {
    $('ytm-search-clear').hidden = !$('ytm-search-input').value.trim();
  }

  if (ytmPlaylistStack && (ytmTab === 'home' || ytmTab === 'library')) {
    renderYtmPlaylistView(ytmPlaylistStack);
    return;
  }

  if (ytmTab === 'home') {
    if (!forceFresh && ytmHomeCache) {
      renderYtmHome(ytmHomeCache);
      return;
    }
    setYtmNote('Loading your YouTube Music Home…');
    const res = await ytmRpcWithRetry('home');
    if (ytmTab !== 'home') return;
    if (!res || res.error) return setYtmNote((res && res.error) || 'Could not load Home.');
    ytmHomeCache = res;
    renderYtmHome(res);
  } else if (ytmTab === 'library') {
    if (!forceFresh && ytmLibraryCache) {
      renderYtmLibrary(ytmLibraryCache);
      return;
    }
    setYtmNote('Loading your Library & Playlists…');
    const res = await ytmRpcWithRetry('library');
    if (ytmTab !== 'library') return;
    if (!res || res.error) return setYtmNote((res && res.error) || 'Could not load Library.');
    ytmLibraryCache = res;
    renderYtmLibrary(res);
  } else if (ytmTab === 'search') {
    if (!ytmSearchQuery) {
      setYtmNote('Search for any song, artist, album, or playlist above.');
      if ($('ytm-search-input')) $('ytm-search-input').focus();
      return;
    }
    if (!forceFresh && ytmSearchCache && ytmSearchCache.query === ytmSearchQuery) {
      renderYtmSearch(ytmSearchCache.data);
      return;
    }
    setYtmNote(`Searching YouTube Music for “${ytmSearchQuery}”…`);
    const res = await ytmRpcWithRetry('search', { query: ytmSearchQuery });
    if (ytmTab !== 'search') return;
    if (!res || res.error) return setYtmNote((res && res.error) || 'Search failed.');
    ytmSearchCache = { query: ytmSearchQuery, data: res };
    renderYtmSearch(res);
  } else if (ytmTab === 'queue') {
    setYtmNote('Loading Up Next queue…');
    const res = await ytmRpcWithRetry('queue');
    if (ytmTab !== 'queue') return;
    if (!res || res.error) return setYtmNote((res && res.error) || 'Could not load queue.');
    renderYtmQueue(res);
  }
}

function renderYtmHome(data) {
  const sections = (data && data.sections) || [];
  if (!sections.length) return setYtmNote('Nothing returned from Home yet — try Refresh or Search.');
  const frag = document.createDocumentFragment();
  for (const sec of sections) {
    const wrap = document.createElement('section');
    wrap.className = 'ytm-section';
    const h = document.createElement('h3');
    h.className = 'ytm-section-title';
    h.textContent = sec.title || 'Recommended';
    const grid = document.createElement('div');
    grid.className = 'ytm-grid';
    for (const item of sec.items || []) grid.appendChild(buildYtmCard(item));
    wrap.append(h, grid);
    frag.appendChild(wrap);
  }
  ytmBody.replaceChildren(frag);
  ytmBody.scrollTop = 0;
  rescanSnowSoon();
}

function renderYtmLibrary(data) {
  const items = (data && data.items) || [];
  if (!items.length) return setYtmNote('No playlists found in your library yet.');
  const wrap = document.createElement('section');
  wrap.className = 'ytm-section';
  const h = document.createElement('h3');
  h.className = 'ytm-section-title';
  h.textContent = 'Your Library & Playlists';
  const grid = document.createElement('div');
  grid.className = 'ytm-grid';
  for (const item of items) grid.appendChild(buildYtmCard(item));
  wrap.append(h, grid);
  ytmBody.replaceChildren(wrap);
  ytmBody.scrollTop = 0;
  rescanSnowSoon();
}

function renderYtmSearch(data) {
  const songs = (data && data.songs) || [];
  const collections = (data && data.collections) || [];
  if (!songs.length && !collections.length) return setYtmNote(`No results found for “${ytmSearchQuery}”.`);
  const frag = document.createDocumentFragment();
  if (songs.length) {
    const wrap = document.createElement('section');
    wrap.className = 'ytm-section';
    const h = document.createElement('h3');
    h.className = 'ytm-section-title';
    h.textContent = 'Songs';
    const list = document.createElement('div');
    list.className = 'ytm-list';
    for (const s of songs) list.appendChild(buildYtmRow(s));
    wrap.append(h, list);
    frag.appendChild(wrap);
  }
  if (collections.length) {
    const wrap = document.createElement('section');
    wrap.className = 'ytm-section';
    const h = document.createElement('h3');
    h.className = 'ytm-section-title';
    h.textContent = 'Albums & Playlists';
    const grid = document.createElement('div');
    grid.className = 'ytm-grid';
    for (const c of collections) grid.appendChild(buildYtmCard(c));
    wrap.append(h, grid);
    frag.appendChild(wrap);
  }
  ytmBody.replaceChildren(frag);
  ytmBody.scrollTop = 0;
  rescanSnowSoon();
}

function renderYtmQueue(data) {
  const items = (data && data.items) || [];
  if (!items.length) return setYtmNote('Play a song from Home, Library, or Search to populate Up Next.');
  const wrap = document.createElement('section');
  wrap.className = 'ytm-section';
  const h = document.createElement('h3');
  h.className = 'ytm-section-title';
  h.textContent = 'Up Next';
  const list = document.createElement('div');
  list.className = 'ytm-list';
  for (const item of items) list.appendChild(buildYtmRow(item));
  wrap.append(h, list);
  ytmBody.replaceChildren(wrap);
  ytmBody.scrollTop = 0;
  rescanSnowSoon();
}

// Settings checkbox & gated toggle
if (ytmAckBox) {
  ytmAckBox.addEventListener('change', () => {
    const checked = ytmAckBox.checked;
    setOpt('ytmAck', checked);
    if (!checked && opt('ytmInApp')) {
      setOpt('ytmInApp', false);
    }
    if (ytmAckRow) ytmAckRow.classList.remove('needs-ack');
    renderYtmSettingsUi();
  });
}
if (ytmToggle) {
  ytmToggle.addEventListener('click', async () => {
    if (!opt('ytmAck')) {
      if (ytmAckRow) {
        ytmAckRow.classList.remove('needs-ack');
        void ytmAckRow.offsetWidth;
        ytmAckRow.classList.add('needs-ack');
        setTimeout(() => ytmAckRow.classList.remove('needs-ack'), 1500);
      }
      showStatus('Tick the acknowledgment box above before enabling the in-app player.');
      return;
    }
    const next = !opt('ytmInApp');
    setOpt('ytmInApp', next);
    renderYtmSettingsUi();
    if (next) {
      showStatus('In-App YouTube Music enabled — checking Google sign-in…');
      await ensureYtmEngine();
    } else if (stage.dataset.view === 'ytm' || stage.dataset.view === 'ytm-signin') {
      setView(track ? 'now' : 'empty', true);
    }
  });
}

if ($('ytm-signin-btn')) $('ytm-signin-btn').addEventListener('click', () => startYtmSignin('settings'));
if ($('ytm-gate-signin')) $('ytm-gate-signin').addEventListener('click', () => startYtmSignin('ytm'));
if ($('ytm-gate-settings')) $('ytm-gate-settings').addEventListener('click', () => setView('settings'));
if ($('ytm-signin-cancel')) {
  $('ytm-signin-cancel').addEventListener('click', () => {
    setView(ytmSigninReturnView || 'ytm', true);
  });
}
if ($('ytm-signout-btn')) {
  $('ytm-signout-btn').addEventListener('click', async () => {
    await window.boost.ytmSignout();
    ytmHomeCache = null;
    ytmLibraryCache = null;
    ytmPlaylistStack = null;
    applyYtmAuth({ signedIn: false, ready: false, name: '', handle: '', avatar: '' });
    showStatus('Signed out of YouTube Music.');
  });
}

for (const b of document.querySelectorAll('.ytm-tab')) {
  b.addEventListener('click', () => {
    ytmTab = b.dataset.ytmTab;
    ytmPlaylistStack = null;
    renderYtmTab(ytmTab === 'queue');
  });
}
if ($('ytm-refresh')) {
  $('ytm-refresh').addEventListener('click', () => {
    ytmPlaylistStack = null;
    renderYtmTab(true);
  });
}
let ytmSearchDebounce = 0;
let ytmLastNonSearchTab = 'home';
function runInlineYtmSearch(q, immediate = false) {
  clearTimeout(ytmSearchDebounce);
  const clean = String(q || '').trim();
  if ($('ytm-search-clear')) $('ytm-search-clear').hidden = !clean;
  if (!clean) {
    ytmSearchQuery = '';
    ytmSearchCache = null;
    if (ytmTab === 'search') {
      ytmTab = ytmLastNonSearchTab || 'home';
      renderYtmTab();
    }
    return;
  }
  const exec = () => {
    if (ytmTab !== 'search') ytmLastNonSearchTab = ytmTab;
    ytmTab = 'search';
    ytmPlaylistStack = null;
    ytmSearchQuery = clean;
    ytmSearchCache = null;
    renderYtmTab(true);
  };
  if (immediate) exec();
  else ytmSearchDebounce = setTimeout(exec, 360);
}

if ($('ytm-search-form')) {
  $('ytm-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    runInlineYtmSearch($('ytm-search-input').value, true);
  });
}
if ($('ytm-search-input')) {
  $('ytm-search-input').addEventListener('input', () => {
    runInlineYtmSearch($('ytm-search-input').value, false);
  });
}
if ($('ytm-search-clear')) {
  $('ytm-search-clear').addEventListener('click', () => {
    if ($('ytm-search-input')) {
      $('ytm-search-input').value = '';
      $('ytm-search-input').focus();
    }
    runInlineYtmSearch('', true);
  });
}
if (ytmBody) {
  ytmBody.addEventListener('scroll', () => rescanSnowSoon(), { passive: true });
}
if ($('ytm-mini-open')) $('ytm-mini-open').addEventListener('click', () => setView('now', true));
if ($('ytm-mini-lyrics')) $('ytm-mini-lyrics').addEventListener('click', () => setView('now', true));
if ($('ytm-mini-prev')) $('ytm-mini-prev').addEventListener('click', () => control('prev'));
if ($('ytm-mini-play')) $('ytm-mini-play').addEventListener('click', () => control('toggle'));
if ($('ytm-mini-next')) $('ytm-mini-next').addEventListener('click', () => control('next'));
if ($('ytm-mini-loop')) $('ytm-mini-loop').addEventListener('click', () => setLooping(!looping));

if (window.boost.onYtmAuth) {
  window.boost.onYtmAuth((auth) => applyYtmAuth(auth));
}
renderYtmSettingsUi();
if (opt('ytmInApp') && opt('ytmAck')) {
  setTimeout(() => ensureYtmEngine(), 700);
}

// ---------- In-App YouTube Client (Home, Subscriptions, Library, Search, Watch Stage — Lyrics Disabled) ----------
let ytTab = 'home';
let ytHomeCache = null;
let ytSubsCache = null;
let ytLibraryCache = null;
let ytSearchQuery = '';
let ytSearchCache = null;
let ytWatchVideoId = '';
let ytWatchMeta = null;
let ytTheater = false;
let ytLastNonSearchTab = 'home';
let ytSearchDebounce = 0;

const ytBody = $('yt-body');
const ytToggle = $('set-yt-inapp');

function renderYtSettingsUi() {
  if (ytToggle) ytToggle.setAttribute('aria-checked', String(opt('ytInApp')));
  const userName = $('yt-user-name');
  const userAvatar = $('yt-user-avatar');
  if (userName) userName.textContent = ytmAuth.signedIn ? (ytmAuth.name || ytmAuth.handle || 'YouTube') : 'Sign in';
  if (userAvatar) {
    if (ytmAuth.signedIn && ytmAuth.avatar && /^https:\/\//.test(ytmAuth.avatar)) {
      userAvatar.src = ytmAuth.avatar;
      userAvatar.hidden = false;
    } else {
      userAvatar.hidden = true;
    }
  }
}

function syncYtMini() {
  const mini = $('yt-mini');
  if (!mini) return;
  const showingWatch = stage.dataset.view === 'yt' && Boolean(ytWatchVideoId);
  if (!track || !isYouTubeTrack() || showingWatch) {
    mini.hidden = true;
    return;
  }
  mini.hidden = false;
  setText($('yt-mini-title'), track.title || '');
  setText($('yt-mini-channel'), track.artist || '');
  setText($('yt-mini-play'), isPaused() ? '▶' : '❚❚');
  const thumbEl = $('yt-mini-thumb');
  const art = /^https:\/\//.test(track.art || '') ? track.art : '';
  if (thumbEl) {
    thumbEl.hidden = !art;
    if (art) thumbEl.src = art;
  }
  if ($('yt-bg') && art) $('yt-bg').style.backgroundImage = `url(${JSON.stringify(art)})`;
  rescanSnowSoon();
}

async function ensureYtEngine() {
  if (!window.boost.ytInit) return;
  if (activeEngineHost !== 'yt') {
    activeEngineHost = 'yt';
    await window.boost.ytInit();
  }
  const st = await window.boost.ytmAuthState();
  if (st) {
    applyYtmAuth(st);
    renderYtSettingsUi();
  }
}

async function ytRpcWithRetry(action, payload = {}, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const res = await window.boost.ytRpc(action, payload);
    if (res && !res.error) return res;
    const msg = (res && res.error) || '';
    if (/still starting|still loading|Not on YouTube/i.test(msg) && i < tries - 1) {
      await new Promise((r) => setTimeout(r, 850));
      continue;
    }
    return res || { error: 'No response from YouTube engine' };
  }
}

function startYtSignin() {
  ytmSigninReturnView = 'yt';
  activeEngineHost = 'yt';
  stage.dataset.ytWatch = '0';
  setView('ytm-signin', true);
  requestAnimationFrame(async () => {
    if (!window.boost.ytSignin) return;
    const res = await window.boost.ytSignin();
    if (res && res.error) showStatus(`Sign-in error: ${res.error}`);
  });
}

async function openYtView() {
  if (!opt('ytInApp')) {
    openLink('https://www.youtube.com/');
    return;
  }
  setView('yt', true);
  stage.dataset.ytWatch = ytWatchVideoId ? '1' : '0';
  renderYtSettingsUi();
  syncYtMini();
  await ensureYtEngine();
  if (ytWatchVideoId) {
    renderYtWatchView();
    if (window.boost.syncBounds) requestAnimationFrame(() => window.boost.syncBounds(true));
  } else {
    renderYtTab();
  }
}

async function openYtSearch(query) {
  ytSearchQuery = String(query || '').trim();
  ytTab = 'search';
  ytWatchVideoId = '';
  stage.dataset.ytWatch = '0';
  if ($('yt-search-input')) $('yt-search-input').value = ytSearchQuery;
  if ($('yt-search-clear')) $('yt-search-clear').hidden = !ytSearchQuery;
  await openYtView();
  ytSearchCache = null;
  renderYtTab(true);
}

function exitYtWatch() {
  ytWatchVideoId = '';
  stage.dataset.ytWatch = '0';
  if (window.boost.syncBounds) window.boost.syncBounds(true);
  renderYtTab();
  syncYtMini();
}

function buildYtVideoCard(v) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'yt-card';

  const thumbWrap = document.createElement('div');
  thumbWrap.className = 'yt-thumb';
  if (v.thumb && /^https:\/\//.test(v.thumb)) {
    const img = document.createElement('img');
    img.src = v.thumb;
    img.alt = '';
    img.loading = 'lazy';
    thumbWrap.appendChild(img);
  }
  if (v.duration) {
    const dur = document.createElement('span');
    dur.className = 'yt-dur' + (v.isLive ? ' live' : '');
    dur.textContent = v.duration;
    thumbWrap.appendChild(dur);
  }
  const playDot = document.createElement('span');
  playDot.className = 'yt-card-play';
  playDot.textContent = '▶';
  thumbWrap.appendChild(playDot);
  btn.appendChild(thumbWrap);

  const foot = document.createElement('div');
  foot.className = 'yt-card-foot';
  if (v.channelAvatar && /^https:\/\//.test(v.channelAvatar)) {
    const av = document.createElement('img');
    av.className = 'yt-ch-avatar';
    av.src = v.channelAvatar;
    av.alt = '';
    av.loading = 'lazy';
    foot.appendChild(av);
  }
  const meta = document.createElement('div');
  meta.className = 'yt-card-meta';
  const title = document.createElement('span');
  title.className = 'yt-card-title';
  title.textContent = v.title || 'Untitled';
  const sub = document.createElement('span');
  sub.className = 'yt-card-sub';
  sub.textContent = [v.channel, v.views, v.published].filter(Boolean).join(' · ');
  meta.append(title, sub);
  foot.appendChild(meta);
  btn.appendChild(foot);

  btn.addEventListener('click', () => watchYtVideo(v));
  return btn;
}

function renderYtWatchView() {
  if (!ytBody) return;
  ytBody.innerHTML = '';
  ytBody.scrollTop = 0;

  const bar = document.createElement('div');
  bar.className = 'yt-watch-bar';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'ghost-pill';
  backBtn.textContent = '← Back to feed';
  backBtn.addEventListener('click', exitYtWatch);

  const actions = document.createElement('div');
  actions.className = 'yt-watch-bar-actions';

  const theaterBtn = document.createElement('button');
  theaterBtn.type = 'button';
  theaterBtn.className = 'ghost-pill';
  theaterBtn.textContent = ytTheater ? 'Default view' : 'Theater';
  theaterBtn.addEventListener('click', () => {
    ytTheater = !ytTheater;
    const layout = ytBody.querySelector('.yt-watch-layout');
    if (layout) layout.classList.toggle('theater', ytTheater);
    theaterBtn.textContent = ytTheater ? 'Default view' : 'Theater';
    if (window.boost.syncBounds) requestAnimationFrame(() => window.boost.syncBounds(true));
  });

  const loopBtn = document.createElement('button');
  loopBtn.id = 'yt-watch-loop';
  loopBtn.type = 'button';
  loopBtn.className = 'ghost-pill';
  loopBtn.setAttribute('aria-pressed', String(looping));
  loopBtn.textContent = 'Loop';
  loopBtn.addEventListener('click', () => setLooping(!looping));

  actions.append(theaterBtn, loopBtn);
  bar.append(backBtn, actions);
  ytBody.appendChild(bar);

  const layout = document.createElement('div');
  layout.className = 'yt-watch-layout' + (ytTheater ? ' theater' : '');

  const mainCol = document.createElement('div');
  mainCol.className = 'yt-watch-main';

  const slot = document.createElement('div');
  slot.id = 'yt-video-slot';
  slot.className = 'yt-video-slot';
  const hint = document.createElement('div');
  hint.className = 'yt-video-slot-hint';
  hint.textContent = 'Loading YouTube player…';
  slot.appendChild(hint);
  mainCol.appendChild(slot);

  const info = document.createElement('div');
  info.className = 'yt-info-card';
  const titleEl = document.createElement('h2');
  titleEl.className = 'yt-watch-title';
  titleEl.textContent = (ytWatchMeta && ytWatchMeta.title) || (track && track.title) || 'Loading…';
  info.appendChild(titleEl);

  const metaRow = document.createElement('div');
  metaRow.className = 'yt-watch-meta-row';
  const chWrap = document.createElement('div');
  chWrap.className = 'yt-watch-channel';
  if (ytWatchMeta && ytWatchMeta.channelAvatar && /^https:\/\//.test(ytWatchMeta.channelAvatar)) {
    const av = document.createElement('img');
    av.src = ytWatchMeta.channelAvatar;
    av.alt = '';
    chWrap.appendChild(av);
  }
  const chText = document.createElement('div');
  const chName = document.createElement('div');
  chName.className = 'yt-watch-ch-name';
  chName.textContent = (ytWatchMeta && ytWatchMeta.channel) || (track && track.artist) || '';
  chText.appendChild(chName);
  if (ytWatchMeta && ytWatchMeta.subscribers) {
    const chSubs = document.createElement('div');
    chSubs.className = 'yt-watch-ch-subs';
    chSubs.textContent = ytWatchMeta.subscribers;
    chText.appendChild(chSubs);
  }
  chWrap.appendChild(chText);

  const stats = document.createElement('div');
  stats.className = 'yt-watch-stats';
  stats.textContent = ytWatchMeta ? [ytWatchMeta.views, ytWatchMeta.date].filter(Boolean).join(' · ') : '';
  metaRow.append(chWrap, stats);
  info.appendChild(metaRow);

  if (ytWatchMeta && ytWatchMeta.description) {
    const desc = document.createElement('p');
    desc.className = 'yt-watch-desc';
    desc.textContent = ytWatchMeta.description;
    desc.title = 'Click to expand or collapse description';
    desc.addEventListener('click', () => desc.classList.toggle('expanded'));
    info.appendChild(desc);
  }
  mainCol.appendChild(info);
  layout.appendChild(mainCol);

  const upNext = document.createElement('div');
  upNext.className = 'yt-upnext';
  const upHead = document.createElement('div');
  upHead.className = 'yt-upnext-head';
  upHead.textContent = 'Up Next';
  upNext.appendChild(upHead);

  const related = (ytWatchMeta && ytWatchMeta.related) || [];
  if (!related.length) {
    const loading = document.createElement('div');
    loading.className = 'yt-card-sub';
    loading.textContent = ytWatchMeta ? 'No related videos.' : 'Loading Up Next…';
    upNext.appendChild(loading);
  } else {
    for (const rv of related) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'yt-upnext-card';
      const th = document.createElement('div');
      th.className = 'yt-upnext-thumb';
      if (rv.thumb && /^https:\/\//.test(rv.thumb)) {
        const img = document.createElement('img');
        img.src = rv.thumb;
        img.alt = '';
        img.loading = 'lazy';
        th.appendChild(img);
      }
      if (rv.duration) {
        const d = document.createElement('span');
        d.className = 'yt-dur' + (rv.isLive ? ' live' : '');
        d.textContent = rv.duration;
        th.appendChild(d);
      }
      const rm = document.createElement('div');
      rm.className = 'yt-upnext-meta';
      const rt = document.createElement('span');
      rt.className = 'yt-upnext-title';
      rt.textContent = rv.title;
      const rs = document.createElement('span');
      rs.className = 'yt-upnext-sub';
      rs.textContent = [rv.channel, rv.views].filter(Boolean).join(' · ');
      rm.append(rt, rs);
      card.append(th, rm);
      card.addEventListener('click', () => watchYtVideo(rv));
      upNext.appendChild(card);
    }
  }
  layout.appendChild(upNext);
  ytBody.appendChild(layout);

  if (window.boost.syncBounds) {
    requestAnimationFrame(() => window.boost.syncBounds(true));
    setTimeout(() => window.boost.syncBounds(true), 120);
  }
  rescanSnowSoon();
}

async function watchYtVideo(item) {
  if (!item || !item.videoId) return;
  local.pause();
  window.boost.pause('chrome');
  source = 'web';
  hasWeb = true;
  ytWatchVideoId = item.videoId;
  ytWatchMeta = {
    videoId: item.videoId,
    title: item.title || '',
    channel: item.channel || '',
    channelAvatar: item.channelAvatar || '',
    views: item.views || '',
    date: item.published || '',
    description: '',
    related: [],
  };
  if ($('yt-bg') && item.thumb) $('yt-bg').style.backgroundImage = `url(${JSON.stringify(item.thumb)})`;
  setView('yt', true);
  stage.dataset.ytWatch = '1';
  syncYtMini();
  renderYtWatchView();
  await ensureYtEngine();
  const res = await ytRpcWithRetry('yt_watch', { videoId: item.videoId });
  if (res && !res.error && ytWatchVideoId === item.videoId) {
    ytWatchMeta = { ...ytWatchMeta, ...res };
    renderYtWatchView();
  } else if (res && res.error) {
    showStatus(`Could not load video: ${res.error}`);
  }
}

async function renderYtTab(force = false) {
  if (!ytBody) return;
  for (const b of document.querySelectorAll('.yt-tab[data-yt-tab]')) {
    const on = b.dataset.ytTab === ytTab && !ytWatchVideoId;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  }
  if (ytWatchVideoId) {
    renderYtWatchView();
    return;
  }

  const showMsg = (msg, withSignIn = false) => {
    ytBody.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'yt-empty';
    const p = document.createElement('p');
    p.textContent = msg;
    box.appendChild(p);
    if (withSignIn) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-volt';
      btn.textContent = 'Sign in with Google';
      btn.addEventListener('click', startYtSignin);
      box.appendChild(btn);
    }
    ytBody.appendChild(box);
  };

  const renderGrid = (videos, emptyMsg) => {
    ytBody.innerHTML = '';
    if (!videos || !videos.length) {
      showMsg(emptyMsg);
      return;
    }
    const grid = document.createElement('div');
    grid.className = 'yt-grid';
    for (const v of videos) grid.appendChild(buildYtVideoCard(v));
    ytBody.appendChild(grid);
    rescanSnowSoon();
  };

  if (ytTab === 'home') {
    if (!ytHomeCache || force) {
      showMsg('Loading YouTube Home…');
      const res = await ytRpcWithRetry('yt_home');
      if (res && res.error) return showMsg(`Could not load Home: ${res.error}`);
      ytHomeCache = res;
    }
    renderGrid(ytHomeCache && ytHomeCache.videos, 'No videos found. Try searching above.');
  } else if (ytTab === 'subs') {
    if (!ytSubsCache || force) {
      showMsg('Loading Subscriptions…');
      const res = await ytRpcWithRetry('yt_subs');
      if (res && res.error) return showMsg(`Could not load Subscriptions: ${res.error}`);
      ytSubsCache = res;
    }
    if (ytSubsCache && ytSubsCache.requiresSignIn) {
      return showMsg('Sign in with your Google account to see your Subscriptions.', true);
    }
    renderGrid(ytSubsCache && ytSubsCache.videos, 'No recent subscription videos.');
  } else if (ytTab === 'library') {
    if (!ytLibraryCache || force) {
      showMsg('Loading Watch History…');
      const res = await ytRpcWithRetry('yt_library');
      if (res && res.error) return showMsg(`Could not load Library: ${res.error}`);
      ytLibraryCache = res;
    }
    if (ytLibraryCache && ytLibraryCache.requiresSignIn) {
      return showMsg('Sign in with your Google account to see your Watch History.', true);
    }
    renderGrid(ytLibraryCache && ytLibraryCache.videos, 'Your Watch History is empty.');
  } else if (ytTab === 'search') {
    if (!ytSearchQuery) {
      showMsg('Type in the search bar above to search YouTube.');
      return;
    }
    if (!ytSearchCache || force) {
      showMsg(`Searching YouTube for "${ytSearchQuery}"…`);
      const res = await ytRpcWithRetry('yt_search', { query: ytSearchQuery });
      if (res && res.error) return showMsg(`Search failed: ${res.error}`);
      ytSearchCache = res;
    }
    renderGrid(ytSearchCache && ytSearchCache.videos, `No results for "${ytSearchQuery}".`);
  }
}

if (ytToggle) {
  ytToggle.addEventListener('click', () => {
    const next = !opt('ytInApp');
    setOpt('ytInApp', next);
    renderYtSettingsUi();
    updateNav();
  });
}

for (const b of document.querySelectorAll('.yt-tab[data-yt-tab]')) {
  b.addEventListener('click', () => {
    ytTab = b.dataset.ytTab;
    if (ytTab !== 'search') ytLastNonSearchTab = ytTab;
    ytWatchVideoId = '';
    stage.dataset.ytWatch = '0';
    if (window.boost.syncBounds) window.boost.syncBounds(true);
    renderYtTab();
    syncYtMini();
  });
}

if ($('yt-refresh')) {
  $('yt-refresh').addEventListener('click', () => {
    if (ytWatchVideoId) {
      watchYtVideo({ videoId: ytWatchVideoId, title: ytWatchMeta && ytWatchMeta.title });
      return;
    }
    if (ytTab === 'home') ytHomeCache = null;
    else if (ytTab === 'subs') ytSubsCache = null;
    else if (ytTab === 'library') ytLibraryCache = null;
    else if (ytTab === 'search') ytSearchCache = null;
    renderYtTab(true);
  });
}

if ($('yt-user-btn')) {
  $('yt-user-btn').addEventListener('click', () => {
    if (!ytmAuth.signedIn) startYtSignin();
    else setView('settings', true);
  });
}

function runInlineYtSearch(q, immediate = false) {
  clearTimeout(ytSearchDebounce);
  const clean = String(q || '').trim();
  if ($('yt-search-clear')) $('yt-search-clear').hidden = !clean;
  if (!clean) {
    ytSearchQuery = '';
    ytSearchCache = null;
    if (ytTab === 'search' && !ytWatchVideoId) {
      ytTab = ytLastNonSearchTab || 'home';
      renderYtTab();
    }
    return;
  }
  const exec = () => {
    if (ytTab !== 'search') ytLastNonSearchTab = ytTab;
    ytTab = 'search';
    ytWatchVideoId = '';
    stage.dataset.ytWatch = '0';
    if (window.boost.syncBounds) window.boost.syncBounds(true);
    ytSearchQuery = clean;
    ytSearchCache = null;
    renderYtTab(true);
    syncYtMini();
  };
  if (immediate) exec();
  else ytSearchDebounce = setTimeout(exec, 360);
}

if ($('yt-search-form')) {
  $('yt-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    runInlineYtSearch($('yt-search-input').value, true);
  });
}
if ($('yt-search-input')) {
  $('yt-search-input').addEventListener('input', () => {
    runInlineYtSearch($('yt-search-input').value, false);
  });
}
if ($('yt-search-clear')) {
  $('yt-search-clear').addEventListener('click', () => {
    if ($('yt-search-input')) {
      $('yt-search-input').value = '';
      $('yt-search-input').focus();
    }
    runInlineYtSearch('', true);
  });
}
if (ytBody) {
  ytBody.addEventListener('scroll', () => rescanSnowSoon(), { passive: true });
}
const reopenYtWatch = () => {
  const m = /[?&]v=([A-Za-z0-9_-]{11})/.exec((track && track.url) || '');
  const vid = ytWatchVideoId || (ytWatchMeta && ytWatchMeta.videoId) || (m && m[1]) || '';
  if (vid) {
    ytWatchVideoId = vid;
    stage.dataset.ytWatch = '1';
    setView('yt', true);
    renderYtWatchView();
    syncYtMini();
  }
};
if ($('yt-mini-open')) $('yt-mini-open').addEventListener('click', reopenYtWatch);
if ($('yt-mini-watch')) $('yt-mini-watch').addEventListener('click', reopenYtWatch);
if ($('yt-mini-prev')) $('yt-mini-prev').addEventListener('click', () => control('prev'));
if ($('yt-mini-play')) $('yt-mini-play').addEventListener('click', () => control('toggle'));
if ($('yt-mini-next')) $('yt-mini-next').addEventListener('click', () => control('next'));
if ($('yt-mini-loop')) $('yt-mini-loop').addEventListener('click', () => setLooping(!looping));

renderYtSettingsUi();

// Files and links opened from the desktop ("Open with BLOWOUT", or `blowout song.mp3`)
window.boost.onOpened(({ file, url }) => (file ? openFile(file) : openLink(url)));
