# BLOWOUT

Bass boost and loud the hell out of any song, live. Clipping is a feature.

> **Disclaimer:** The Chrome extension (**BLOWOUT Link**) is not on the Chrome Web Store — you load
> it unpacked in Developer mode if you want to link your real Chrome browser. It is open source
> (`extension/`), only runs on `music.youtube.com`, `www.youtube.com`, `open.spotify.com`,
> and `www.deezer.com`, and
> only talks to the BLOWOUT app on `127.0.0.1`. Or skip the extension completely and use the built-in
> **In-App YouTube Music** player. BLOWOUT is not affiliated with YouTube, Google, Spotify, or Deezer.

Play music through the built-in **In-App YouTube Music** player, link your real Chrome, paste any
YouTube / YouTube Music / Spotify / Deezer link, or drop in a local audio file — everything runs live through:

```
media ─► low-shelf (bass) ─► drive (loudness) ─► clipper ─► output volume ─► speakers
```

Nothing is uploaded. Only the audio on its way to your speakers is shaped.

---

## Desktop app (Windows)

Built natively with **Tauri v2 + Rust** (~17 MB installer, low idle RAM, hardware-accelerated GPU Whisper).

**[Download the latest installer (`BLOWOUT_2.3.0_x64-setup.exe`)](https://github.com/sucaline/blowout/releases/latest)** and run it. The installer is not code-signed, so Windows SmartScreen will warn the first time: click **More info** → **Run anyway**.

### Core audio controls

- **Boost & Loudness:** Bass shelf and loudness drive up to `+40 dB` each, adjustable bass reach (`below 60–250 Hz`), three clip curves (**Soft**, **Hard**, **Square**), and four presets (**Warm**, **Boosted**, **Fried**, **Earrape**).
- **Post-clipper output volume:** Keep the crunch and dial the speaker level down safely.
- **Speed & Pitch:** `0.5x` to `2.0x` playback speed on local files, YouTube, YouTube Music, Spotify, Deezer, and Chrome. **Keep pitch** is on by default for clean tempo changes; turn it off for nightcore / slowed-down pitch shifts.
- **Live spectrum meter:** 48-band logarithmic spectrum, dBFS readout, and pre-clip headroom indicator.
- **Local files:** Click the folder icon or drag and drop `.mp3`, `.wav`, `.flac`, `.ogg`, `.m4a`, `.opus`, or `.aac` files directly onto the window.

### YouTube ad blocking

YouTube and YouTube Music play without ads inside BLOWOUT, using the filters from [uBlock Origin Lite](https://github.com/uBlockOrigin/uBOL-home). Turn it off under **Settings → Playback → Block YouTube ads**. On youtube.com the first video can show a loading spinner for 10–20 seconds where the ad would have been; YouTube Music starts right away.

The filters are built in (`src-tauri/adblock/`), so they update with BLOWOUT. Run `node scripts/update-adblock.mjs` before a release to refresh them. BLOWOUT Link does not block ads in your own browser; install uBlock Origin Lite there.

### Native In-App YouTube Music Player

Use YouTube Music directly inside BLOWOUT's native frosted-glass UI without opening Chrome or staring at the raw website:

1. Open **Settings → In-App YouTube Music**.
2. Tick the acknowledgment box confirming that in-app playback requires signing into your Google account inside BLOWOUT, then switch **Use in-app YouTube Music player** on.
3. Click **Sign in with Google** once. Your login session is stored in `%LOCALAPPDATA%\BLOWOUT-Profile\player` so it stays saved across BLOWOUT updates and reinstalls.

Once signed in, you get:
- **Home:** Your personalized Quick Picks, Listen Again, and recommended shelves.
- **Library:** Liked Music and all of your playlists with full tracklists and **Play all**.
- **Live Search:** Always-visible search bar right in the player header (plus BLOWOUT's top bar searches YouTube Music directly from any screen, including Lyrics).
- **Up Next:** Live YouTube Music radio & queue view.
- **Mini-Player Bar:** Frosted glass bar at the bottom with instant jump into Now Playing & synced lyrics.
- Audio flows straight from the background engine through BLOWOUT's live DSP chain with zero Chrome extension required.

### Now Playing, Synced Lyrics & Local AI Whisper Transcription

Pick any song or drop a local file to open the **Now Playing** screen with blurred album-art ambience, bass-reactive motion, word-by-word highlighted lyrics, and live translation:

- **Online synced lyrics:** Fetched automatically from [LRCLIB](https://lrclib.net) → NetEase Cloud Music → lyrics.ovh. Click any line to seek there, or nudge timing with **Lyrics offset**. Slowed and sped-up uploads are automatically tempo-rescaled to match the track duration.
- **Local offline Whisper transcription (CUDA / Vulkan / CPU):**
  - If no online lyrics are found, BLOWOUT automatically transcribes the song locally using native Rust `whisper.cpp` (or enable **Always transcribe locally** in **Settings → Lyrics**).
  - Runs on **NVIDIA CUDA 13** (RTX 20/30/40/50 GPUs), **Vulkan GPU** (AMD / Intel / NVIDIA), or fast SIMD **CPU**, and auto-unloads its GPU/RAM state after 30 seconds of idle.
  - Automatically picks **Large v3 Turbo Q5** on CUDA when installed (reuses existing models from Clide if present) or **Whisper Base** on CPU, and automatically restores `1.25×` pitch/tempo on `slowed` / `daycore` tracks before decoding so Whisper hears normal vocal formants.
  - Fetches full YouTube / YouTube Music audio natively via `yt-dlp` + pure-Rust Symphonia decoding (no `ffmpeg` required) — never fed the bass-boosted output. If YouTube asks to sign in during full-song fetch, pick a browser or drop a `cookies.txt` under **Settings → Lyrics → YouTube sign-in cookies**.
  - Click **Original lyrics** at any time to toggle back from a local transcript.
- **Translation:** Toggle **Translate** to show inline translations beneath every lyric line in 14+ languages.
- **Privacy:** Online lyrics lookups send only the song title, artist, and duration; translation sends lyric lines when enabled. Local Whisper transcription runs 100% offline on your own hardware.

### Appearance, Shaders & Falling Snow

- **Themes:** **Minimal**, **Material 3** (full HCT tonal palette generated from any seed color, Dark & Light modes), and **Star Rail**.
- **WebGL background shaders:** GPU-accelerated OKLab ambient backdrops (**Waves**, **Mesh**, **Silk**) with custom color palettes.
- **Falling snow:** Optional interactive snowfall that gathers along the rims of panels, album cards, pills, and the In-App Music player — sweep your cursor across them to brush snow off into tumbling powder.
- **Calm mode:** Disables bass pulsing, clip glitching, shaders, and snow when you want a still screen.

### Discord Rich Presence

In **Settings → Discord**, enable **Show what I am playing** to show your current track, artist, album art, and live progress timer on your Discord profile:

1. Go to [discord.com/developers/applications](https://discord.com/developers/applications), create a **New Application**, and name it **BLOWOUT**.
2. Copy its **Application ID** and paste it into Settings.

The desktop Discord app must be running (BLOWOUT connects locally over Windows named pipes) with **Display current activity as a status message** enabled in Discord's Activity Privacy settings.

### Using your real Chrome (BLOWOUT Link)

Prefer keeping music in your regular Chrome / Edge / Brave browser? Load the bundled **BLOWOUT Link** extension (`extension/`, also published as `BLOWOUT-extension-<version>.zip` on each release):

1. Open BLOWOUT, click **Use signed-in Chrome** on the Home screen → **Open folder** (or unzip `BLOWOUT-extension-<version>.zip`).
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the folder.
3. Play any song on YouTube Music, YouTube, Spotify, or Deezer (refresh tabs that were already open).

BLOWOUT links automatically over `127.0.0.1:38765`, boosts audio in-tab, and syncs playback controls, spectrum meter, and lyrics. With the desktop app closed, the extension also provides a standalone floating **BLOWOUT** panel on the page.

---

## Desktop app (Linux)

Everything in the Windows section above works on Linux (x86-64), with these differences:

- **Install:** build it yourself (below). `npx tauri build` makes a `.deb`, an `.rpm` and an `.AppImage`.
- **App menu and icon:** the packages install them. The AppImage and a self-built binary add themselves to the app menu on first start; to undo that, delete `~/.local/share/applications/blowout.desktop` and `~/.local/share/icons/hicolor/*/apps/blowout.*`.
- **Open with:** choose BLOWOUT for an audio file in your file manager, or run `blowout song.mp3` or `blowout <link>`. A running window is reused.
- **Media keys** and desktop media controls work through MPRIS. **Ctrl+O** opens a file, **Ctrl+L** goes to the address bar, **Ctrl+Q** quits.
- **Ad blocking** is built in because the Linux web engine (WebKitGTK) cannot install Firefox or Chrome extensions.
- **Spotify** cannot play inside the app: its web player needs Widevine DRM, which WebKitGTK does not have. Play it in Chrome / Chromium / Brave with **BLOWOUT Link** instead.
- **Playback** uses GStreamer. If a file or video stays silent, install the *good* and *libav* plugin packages (Arch: `gst-plugins-good gst-libav`).
- **Whisper** runs on Vulkan or the CPU by default; CUDA needs a CUDA build (below). Pick **Vulkan** under **Settings → Lyrics → Transcription hardware**; its runtime (~55 MB) is downloaded on first use.
- **Discord** works with the native, Flatpak and Snap apps, and with Vesktop.
- **Keep window on top** is ignored by most Wayland compositors. Use a window rule instead.
- **Files:** settings, models, your login session and `cookies.txt` live in `~/.local/share/io.github.sucaline.blowout`.
- **Blank window?** Some NVIDIA driver and WebKitGTK combinations need `WEBKIT_DISABLE_DMABUF_RENDERER=1 blowout`.

---

## One folder for Windows and Linux

Both versions build from this same source folder: each system picks its own code and settings (`tauri.linux.conf.json` is only read on Linux). Build each version on its own system. If you share one folder between them, such as on a dual-boot drive, run `npm install` again after switching, because it only keeps the build tool for the current system.

---

## Building from source (Linux)

Prerequisites: Node.js, Rust, CMake, Clang, a C++ compiler, and the WebKitGTK 4.1 development files:

```bash
# Arch / CachyOS
sudo pacman -S --needed nodejs npm rust cmake clang base-devel webkit2gtk-4.1 gst-plugins-good gst-libav
# Debian / Ubuntu
sudo apt install nodejs npm cmake clang build-essential libwebkit2gtk-4.1-dev librsvg2-dev \
  gstreamer1.0-plugins-good gstreamer1.0-libav
# Fedora
sudo dnf install nodejs npm rust cargo cmake clang gcc-c++ webkit2gtk4.1-devel librsvg2-devel \
  gstreamer1-plugins-good gstreamer1-plugin-libav

npm install
npx tauri dev                    # run it
npx tauri build                  # packages in src-tauri/target/release/bundle/
npx tauri build --bundles deb    # just one kind
```

The AppImage also needs `patchelf`. On Arch and other distros with very new libraries, set `NO_STRIP=true` as well.

For CUDA Whisper, install CUDA 13 and build as below. The result only starts on machines that have the CUDA 13 libraries. Do not set `WHISPER_DONT_GENERATE_BINDINGS` on Linux: the bundled bindings are for Windows.

```bash
GGML_CUDA_FA=OFF CMAKE_CUDA_ARCHITECTURES=75-virtual npx tauri build --features cuda
```

---

## Building from source (Windows)

Prerequisites: [Node.js](https://nodejs.org/), [Rust](https://rustup.rs/), MSVC Build Tools, and (optional, for GPU Whisper) **CUDA Toolkit 13** + **CMake** + **LLVM/Clang**.

```powershell
npm install

# Run in dev mode (CPU/Vulkan)
npx tauri dev

# Build release installer (CPU/Vulkan)
npx tauri build

# Build release installer with native NVIDIA CUDA 13 Whisper (~17 MB PTX build)
$env:WHISPER_DONT_GENERATE_BINDINGS = "1"
$env:GGML_CUDA_FA = "OFF"
$env:GGML_CUDA_FORCE_CUBLAS = "ON"
$env:CMAKE_CUDA_ARCHITECTURES = "75-virtual"
npx tauri build --features cuda
```

The installer outputs to `src-tauri/target/release/bundle/nsis/BLOWOUT_<version>_x64-setup.exe`.

---

## iPhone app (sideload)

`ios/` is a native iPhone app that opens YouTube Music / YouTube with the same live BLOWOUT DSP chain (presets, bass, loud, clip style, speed with pitch kept, output volume) and synced LRCLIB lyrics. It is built via GitHub Actions as an unsigned `.ipa` attached to releases:

1. Install [Sideloadly](https://sideloadly.io) and connect your iPhone.
2. Download `BLOWOUT-iOS-<version>.ipa` from [Releases](https://github.com/sucaline/blowout/releases), drag it into Sideloadly, and sign with your Apple ID.
3. Trust your Apple ID in **Settings → General → VPN & Device Management** (and enable Developer Mode on iOS 16+).

Spotify's web player requires DRM unsupported by iOS web views, so stick to YouTube / YouTube Music on iOS.

## Phone web app (iPhone & Android)

`docs/` hosts an installable offline PWA for boosting local audio files directly on your phone at **[sucaline.github.io/blowout](https://sucaline.github.io/blowout/)**:

- **iPhone / iPad:** Open in Safari → **Share** → **Add to Home Screen**.
- **Android:** Open in Chrome → menu → **Install app** / **Add to Home screen**.

---

## License

[GNU General Public License v3.0](LICENSE) or later.
