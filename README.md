<p align="center">
  <img src="src-tauri/icons/icon.png" width="128" alt="BLOWOUT logo">
</p>

<h1 align="center">BLOWOUT</h1>

<p align="center">
  Native Material 3 YouTube &amp; YouTube Music client with live bass boost, loudness drive, clipping, built-in ad blocking, synced lyrics, and local AI Whisper transcription.
</p>

<p align="center">
  <img alt="Version 2.3.0" src="https://img.shields.io/badge/version-v2.3.0-blue?style=flat-square">
  <img alt="Platform Windows & Linux" src="https://img.shields.io/badge/platform-Windows%20%7C%20Linux-black?style=flat-square">
  <img alt="Framework Tauri v2 + Rust" src="https://img.shields.io/badge/built%20with-Tauri%20v2%20%2B%20Rust-orange?style=flat-square">
  <img alt="UI Material 3" src="https://img.shields.io/badge/UI-Material%203-purple?style=flat-square">
  <img alt="License GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-green?style=flat-square">
</p>

## Overview

BLOWOUT is a lightweight desktop media client built natively with **Tauri v2 + Rust** (~17 MB installer, low idle RAM). Watch ad-free YouTube videos, browse your YouTube Music library, play Spotify or Deezer, link your real Chrome browser, or drop in local audio files — everything runs live through BLOWOUT's Web Audio DSP chain:

```text
media ─► low-shelf (bass) ─► drive (loudness) ─► clipper ─► output volume ─► speakers
```

Nothing is uploaded. Only the audio on its way to your speakers is shaped.

## Key Features

- **In-App YouTube Client**: Browse **Home**, **Subscriptions**, **Library (Watch History)**, and live **Search** inside BLOWOUT's frosted Material 3 UI. Clicking any video opens a clean 16:9 **Watch Stage** with expandable details, Theater mode, Loop, and a live **Up Next** sidebar — with lyrics and auto-transcription disabled so YouTube stays distraction-free.
- **In-App YouTube Music Player**: Native frosted-glass player for **Home**, **Library**, **Playlists**, **Search**, and **Up Next** with a persistent Google login profile that survives updates and reinstalls.
- **Live Audio DSP & Speed/Pitch**:
  - Bass shelf and loudness drive up to `+40 dB` each, adjustable bass reach (`60–250 Hz`), three clip curves (**Soft**, **Hard**, **Square**), and four presets (**Warm**, **Boosted**, **Fried**, **Earrape**).
  - Post-clipper output volume to keep the crunch at a safe listening level.
  - `0.5x–2.0x` playback speed with **Keep pitch** toggle (turn off for nightcore / slowed+pitch shifts).
  - 48-band logarithmic live spectrum meter, dBFS readout, and pre-clip headroom indicator.
- **Built-In YouTube Ad Blocking**: Ad-free YouTube and YouTube Music using [uBlock Origin Lite](https://github.com/uBlockOrigin/uBOL-home) filters bundled directly in `src-tauri/adblock/` (toggleable under **Settings → Playback → Block YouTube ads**).
- **Synced Lyrics & Local AI Whisper Transcription** *(Music & Local Files)*:
  - Automatic synced lyrics from [LRCLIB](https://lrclib.net) → NetEase Cloud Music → lyrics.ovh, click-to-seek lines, manual **Lyrics offset**, and inline translation in 14+ languages.
  - Automatic offline fallback to native Rust `whisper.cpp` on **NVIDIA CUDA 13**, **Vulkan GPU**, or **CPU** (with full clean audio fetch via `yt-dlp` + pure-Rust Symphonia decoding and automatic 30s GPU/RAM unload).
- **Material 3 UI, Shaders & Native-Hz Snow**:
  - **Minimal**, **Material 3** (CAM16 HCT tonal palettes from any seed color, Dark & Light modes), and **Star Rail** themes.
  - Optional GPU-accelerated OKLab background shaders (**Waves**, **Mesh**, **Silk**) and interactive falling snow running at your monitor's native refresh rate with surface accumulation and cursor wiping.
- **Discord Rich Presence & Chrome Link**:
  - Local Discord RPC showing track, artist, album art, and live progress timer.
  - Optional **BLOWOUT Link** Chrome extension (`extension/`) for boosting YouTube, YouTube Music, Spotify, and Deezer directly in your regular browser over `127.0.0.1:38765`.

## Download & Install

### Windows

Download **[BLOWOUT_2.3.0_x64-setup.exe](https://github.com/sucaline/blowout/releases/latest)** and run it. Because the installer is not code-signed, Windows SmartScreen may prompt on first launch: click **More info** → **Run anyway**.

### Linux (x86-64)

Everything in the Windows build works on Linux via WebKitGTK + GStreamer + MPRIS media controls, with a few platform notes:

- **Packages**: `npx tauri build` produces `.deb`, `.rpm`, and `.AppImage` bundles.
- **Audio codecs**: Install GStreamer *good* and *libav* plugins if a file or video is silent (e.g., `gst-plugins-good gst-libav` on Arch).
- **Spotify**: WebKitGTK lacks Widevine DRM, so play Spotify in Chrome/Brave with **BLOWOUT Link** instead.
- **Whisper GPU**: Pick **Vulkan** under **Settings → Lyrics → Transcription hardware** (runtime downloads on first use), or build with `--features cuda`.
- **NVIDIA blank window**: Run with `WEBKIT_DISABLE_DMABUF_RENDERER=1 blowout`.
- **Data directory**: Settings, models, login session, and `cookies.txt` live in `~/.local/share/io.github.sucaline.blowout`.

### iPhone & Mobile Web

- **iPhone (sideload)**: Download `BLOWOUT-iOS-<version>.ipa` from [Releases](https://github.com/sucaline/blowout/releases) and sideload via [Sideloadly](https://sideloadly.io) (YouTube & YouTube Music with live DSP + LRCLIB lyrics).
- **Phone Web App (iOS & Android)**: Open **[sucaline.github.io/blowout](https://sucaline.github.io/blowout/)** and add to Home Screen for offline local-file boosting.

## Quick Start (Build from Source)

Both Windows and Linux build from the same repository (`tauri.linux.conf.json` is applied automatically on Linux).

### Windows

Prerequisites: [Node.js](https://nodejs.org/), [Rust](https://rustup.rs/), MSVC Build Tools, and optionally **CUDA Toolkit 13** + **CMake** + **LLVM/Clang** for CUDA Whisper.

```powershell
git clone https://github.com/sucaline/blowout.git
cd blowout
npm install

# Run in dev mode
npx tauri dev

# Build release installer (CPU / Vulkan)
npx tauri build

# Build release installer with NVIDIA CUDA 13 Whisper
$env:WHISPER_DONT_GENERATE_BINDINGS = "1"
$env:GGML_CUDA_FA = "OFF"
$env:GGML_CUDA_FORCE_CUBLAS = "ON"
$env:CMAKE_CUDA_ARCHITECTURES = "75-virtual"
npx tauri build --features cuda
```

### Linux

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
npx tauri dev
npx tauri build
```

> **Note:** On Arch/rolling distros, set `NO_STRIP=true` when building AppImages. For CUDA Whisper on Linux, run `GGML_CUDA_FA=OFF CMAKE_CUDA_ARCHITECTURES=75-virtual npx tauri build --features cuda`.

## First Launch & Usage

1. Click **YouTube** on the left sidebar to browse and watch ad-free videos immediately (sign in via the top-right pill to unlock Subscriptions and Watch History).
2. To enable the **In-App YouTube Music** player, open **Settings → In-App YouTube & YouTube Music**, check the Google sign-in acknowledgment, toggle it on, and click **Sign in with Google** once.
3. Drop any `.mp3`, `.wav`, `.flac`, `.ogg`, `.m4a`, `.opus`, or `.aac` file onto the window to play locally with live DSP and synced lyrics.
4. To link your regular Chrome/Edge/Brave browser instead, click **Use signed-in Chrome** on Home → **Open folder**, and load `extension/` unpacked in `chrome://extensions` with Developer mode enabled.

## Privacy & Disclaimer

- Online lyrics lookups send only song title, artist, and duration; translation sends lyric lines when enabled. Local Whisper transcription runs 100% offline on your hardware.
- **BLOWOUT Link** (`extension/`) is open source, runs only on YouTube, YouTube Music, Spotify, and Deezer, and communicates solely with BLOWOUT on `127.0.0.1`.
- BLOWOUT is not affiliated with YouTube, Google, Spotify, or Deezer.

## License

[GNU General Public License v3.0](LICENSE) or later.
