# BLOWOUT

Bass boost and loud the hell out of any song, live. Clipping is a feature.

> **Disclaimer: the Chrome extension (BLOWOUT Link) is not on the Chrome Web Store.** You load it
> yourself as an unpacked extension in Developer mode, so Chrome will show a "disable developer
> mode extensions" warning at startup. It is open source (see `extension/`), only runs on
> music.youtube.com, www.youtube.com and open.spotify.com, and only talks to the BLOWOUT app on
> your own PC. Setup steps are [below](#signing-in-and-using-your-real-chrome-blowout-link).
> BLOWOUT is not affiliated with YouTube, Google or Spotify.

Paste a YouTube, YouTube Music or Spotify link (or open an audio file) and it plays inside the
app with its sound pushed through:

```
media ─► low-shelf (bass) ─► drive (loudness) ─► clipper ─► output volume ─► speakers
```

Nothing is downloaded or saved. The real page plays as normal and only the sound on its way to
your speakers is changed.

## Desktop app (Windows)

**[Download the installer](https://github.com/sucaline/blowout/releases/latest)** and run it. It is
not code-signed, so Windows SmartScreen will warn the first time: More info, then Run anyway.

Or run it from source:

```bash
npm install
npm start
```

`npm run build` builds the native Tauri v2 + Rust binary (`src-tauri/target/release/blowout.exe`) and
one-click NSIS installer (`src-tauri/target/release/bundle/nsis/BLOWOUT_<version>_x64-setup.exe`)
that puts BLOWOUT in the Start menu and on the desktop, with an uninstaller. It is not code-signed,
so Windows SmartScreen will warn the first time it runs (More info, then Run anyway).

- **Links:** the address bar takes a link, a `spotify:` URI, or plain words (searches YouTube).
- **Files:** OPEN FILE or drag one in (.mp3, .wav, .flac, .ogg, .m4a).
- **Controls:** BASS and LOUD go to +40 dB each, three clip styles, four presets.
- **Speed:** 0.5x to 2x for anything playing (files, YouTube, YouTube Music, Spotify, your Chrome). Pitch is kept by default, so slowed or sped-up songs stay clean instead of chipmunk or slurred; turn KEEP PITCH off for nightcore style (faster and higher).
- **Output volume** comes after the clipper, so you can keep the crunch and turn the level down.
- **Settings** (the gear in the top bar): pick a look (BLOWOUT, STAR RAIL or MATERIAL 3, which builds
  its colors from an accent you choose), calm mode (no pulsing or glitching), auto-open Now Playing,
  keep on top, start with Windows, turn lyrics lookup off, the translation language, and Discord.

### Discord status

Settings, then Discord: turn on **Show what I am playing** and your Discord profile shows
"Listening to BLOWOUT" with the song, artist, cover and a running timer (it also follows pausing and
seeking). Discord only shows this for an application you own, so once:

1. Go to [discord.com/developers/applications](https://discord.com/developers/applications),
   click **New Application** and name it **BLOWOUT** (that is the name people see).
2. Copy its **Application ID** and paste it into the Application ID box in Settings.

The desktop Discord app has to be running; BLOWOUT talks to it over a local pipe on your PC and
nothing else leaves it. Discord must also have "Display current activity as a status message" on
(Discord settings, Activity Privacy).

### Now Playing and lyrics

Pick a song on YouTube Music or Spotify, or open a file, and the app switches to a Now Playing
screen: artwork, transport, and timed lyrics that follow the song. Everything on it moves with the
bass and glitches when the signal clips. NOW PLAYING in the top bar brings it up for any page
that reports a song (including plain YouTube); OPEN PAGE goes back to the site.

- **Lyrics** come from [LRCLIB](https://lrclib.net), a free open lyrics database. Click a line to
  jump there. LYRICS TIMING nudges them when a video has an intro the album version doesn't.
- **TRANSLATE** shows a translation under each line, using Google Translate's free web endpoint.
  That endpoint is unofficial and may be rate limited or stop working; `translate()` in
  `lyrics.js` is the one place to swap in another service.
- **Privacy:** to do this the app sends the song's title and artist to LRCLIB, and the lyric lines
  to Google when TRANSLATE is on. Nothing else leaves your PC.
- If LRCLIB has nothing, lookups fall back to a looser LRCLIB search, then NetEase Cloud Music (timed
  lyrics), then lyrics.ovh (plain text, no timing). Turn lookups off in Settings to send nothing.
- Files only have their name to go on, so name them `Artist - Song.mp3` for lyrics to be found.

### Standalone extension (no app needed, also for iPhone browsers)

The extension also works on its own. On YouTube Music, YouTube or Spotify in Chrome, Edge or any
browser that takes Chrome extensions (on iPhone, Orion does), a **BLOWOUT** button sits in the corner of
the page. Click it for presets, bass, loud, clip style and output volume. If the BLOWOUT desktop app is
running it links up and takes over, with lyrics and the full controls. iPhone Safari and Chrome do not
allow extensions like this; Orion is the one that does (not tested by me).

### Signing in, and using your real Chrome (BLOWOUT Link)

Spotify: sign in on Spotify's own page inside the app. Your details go straight to Spotify.

Google (YouTube, YouTube Music): Google tries to refuse sign-ins from browsers embedded in apps
("This browser or app may not be secure"). On Google's sign-in pages only, the app introduces itself
as Firefox, which gets past that some of the time (in my tests roughly half of the attempts): if you
see the message, click **Try again**. Once you are in, YouTube and YouTube Music stay signed in. Signed
out, they still play in the app, with ads and without your library.

For a sign-in that always works, play the music in your real Chrome and let the app run it from
there. The **BLOWOUT Link** extension (the `extension/` folder, also bundled with the installed
app) boosts the audio inside Chrome and connects to the app, which stays the control panel:
sliders, presets, Now Playing, lyrics, play/pause/seek/skip.

1. Open the BLOWOUT app, click **USE MY SIGNED-IN CHROME INSTEAD**, then **SHOW THE FOLDER**.
2. In Chrome open `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and choose that BLOWOUT Link folder.
4. Open YouTube Music (or YouTube, or Spotify) in Chrome and play something. Tabs that were
   already open need one refresh.

The app shows **CHROME LINKED** and jumps to Now Playing. Edge and other Chromium browsers work
the same way. How it's wired:

- The extension only runs on music.youtube.com, www.youtube.com and open.spotify.com.
- It talks to the app over a connection that never leaves your PC (`127.0.0.1:38765`), and the
  app only accepts browser extensions on it, not websites.
- With the app closed, the extension leaves the page's audio untouched.
- Chrome may nag about "developer mode extensions" at startup; that is the price of loading an
  extension that isn't from the Chrome Web Store.

### Spotify

Spotify's web player is DRM-protected, so the app runs on the
[castlabs Electron build](https://github.com/castlabs/electron-releases), which adds Google's
Widevine module (fetched from Google on first launch). The build here is not VMP-signed; if
Spotify ever refuses to play, that is the first thing to look at.

## iPhone app (sideload)

`ios/` is a native iPhone app: a small browser that opens YouTube Music (or YouTube, or any link) and
runs the same BLOWOUT engine as the extension inside the page, so you get the BLOWOUT panel
(presets, bass, loud, clip style, speed with pitch kept, output volume) on the real site. A LYRICS
button shows timed lyrics from LRCLIB with play, pause and skip. It is built on GitHub (the repo's
**iOS app** workflow, on a free Mac runner) as an unsigned `.ipa` attached to the releases; there is
no App Store version.

To install it from Windows:

1. Install [Sideloadly](https://sideloadly.io) (it needs iTunes from apple.com, not the Microsoft
   Store version) and plug the iPhone in.
2. Download `BLOWOUT-iOS-<version>.ipa` from the [latest release](https://github.com/sucaline/blowout/releases/latest),
   drag it into Sideloadly, enter your Apple ID and click Start. A free Apple ID works.
3. On the iPhone: Settings, General, VPN & Device Management, trust your Apple ID. (On iOS 16 and later
   also switch on Developer Mode in Settings, Privacy & Security.)
4. A free Apple ID signs the app for **7 days**; reinstall from Sideloadly weekly, or use
   [AltStore](https://altstore.io), which refreshes it for you while your PC is on.

Good to know:

- The app presents itself as Safari, which is what lets Google sign-in work inside it. Sign in once and
  you stay signed in.
- It sends the song's title, artist and length to LRCLIB when you open LYRICS, nothing else.
- Spotify's web player needs DRM that iOS web views don't have, so Spotify won't play in it.
- Not tested by me on a real iPhone (I have no Mac or iPhone). If something is off, open an issue.

## Phone web app (iPhone, Android)

`docs/` is a small installable web app with the same chain for audio files on your phone, live at
**https://sucaline.github.io/blowout/**. It cannot do links: phone browsers don't let a page touch
another site's audio.

### Install on iPhone / iPad

There is no App Store download. It installs from Safari in under a minute:

1. On the iPhone, open **https://sucaline.github.io/blowout/** in **Safari**.
2. Tap the **Share** button (the square with an arrow pointing up).
3. Scroll down and tap **Add to Home Screen**, then **Add**.
4. Open **BLOWOUT** from the Home Screen. It runs full screen like a normal app and works offline
   after the first launch.

Using it:

1. Tap **CHOOSE A SONG** and pick an audio file from the Files app (.mp3, .m4a, .wav).
2. Pick a preset or drag BASS and LOUD. Start with OUTPUT VOLUME low: it comes after the clipper,
   so the crunch stays and only the level drops.

Good to know:

- **It needs actual audio files.** Songs inside Apple Music, Spotify or YouTube are not files and
  can't be picked. Get files onto the phone with AirDrop, iCloud Drive, or by saving a download to
  Files.
- **Nothing is uploaded.** The song is processed on the phone.
- **Updates are automatic.** Opening the app with a connection picks up the latest version.
- **To remove it,** press and hold the icon and tap Remove App.
- If there is no sound, tap the play button once more (iOS only starts audio from a tap) and check
  the phone's volume.
- Playback may pause when the screen locks or you switch apps; iOS decides that for web apps.

On Android the same link works in Chrome: menu, then **Add to Home screen** / **Install app**.

## Self-test

`npm run selftest` opens the app muted and checks that sound really flows through the chain for a
file, a YouTube video, an off-page player, and DRM-protected audio. It uses a throwaway profile.

## License

[GNU General Public License v3.0](LICENSE) or later.
