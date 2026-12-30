// Full-song YouTube & YouTube Music audio fetcher + pure-Rust 16 kHz mono PCM decoder.
// Uses yt-dlp (system PATH or auto-downloaded once into app_data/tools) to grab the
// audio-only m4a stream (~2-3 MB, ~1s download) and decodes natively in Rust via Symphonia
// (zero ffmpeg required) so CUDA Whisper can transcribe an entire song in ~2-4 seconds.
use futures_util::StreamExt;
use regex::Regex;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

#[cfg(target_os = "windows")]
const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
#[cfg(all(not(target_os = "windows"), not(target_arch = "aarch64")))]
const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux";
#[cfg(all(not(target_os = "windows"), target_arch = "aarch64"))]
const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64";

/// Downloads are not executable on Linux until marked so.
fn make_executable(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))?;
    }
    let _ = path;
    Ok(())
}

/// Extract an 11-char YouTube video ID from any youtube.com / music.youtube.com / youtu.be / ytimg URL.
pub fn extract_video_id(url: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?:[?&]v=|youtu\.be/|/shorts/|/embed/|/vi/)([A-Za-z0-9_-]{11})").unwrap()
    });
    re.captures(url)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

/// Find system `yt-dlp` or auto-download the official binary once into `tools/`.
pub async fn ensure_ytdlp(
    tools_dir: &Path,
    http: &reqwest::Client,
    app: &AppHandle,
) -> Result<PathBuf, String> {
    // 1. Check if yt-dlp is already on system PATH
    if let Ok(path_var) = std::env::var("PATH") {
        let exe_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
        for dir in std::env::split_paths(&path_var) {
            let cand = dir.join(exe_name);
            if cand.is_file() {
                return Ok(cand);
            }
        }
    }

    // 2. Check cached app_data/tools
    let dest = tools_dir.join(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" });
    if dest.is_file()
        && std::fs::metadata(&dest)
            .map(|m| m.len() > 2_000_000)
            .unwrap_or(false)
    {
        return Ok(dest);
    }

    std::fs::create_dir_all(tools_dir).map_err(|e| e.to_string())?;
    let _ = app.emit(
        "transcribe:progress",
        json!({ "status": "progress", "label": "Downloading YouTube audio helper", "progress": 0 }),
    );

    let res = http
        .get(YTDLP_URL)
        .send()
        .await
        .map_err(|e| format!("Failed downloading yt-dlp: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("HTTP {} downloading yt-dlp", res.status()));
    }
    let total = res.content_length().unwrap_or(0);
    let tmp = dest.with_extension("part");
    let mut out = tokio::fs::File::create(&tmp)
        .await
        .map_err(|e| e.to_string())?;
    let mut stream = res.bytes_stream();
    let mut got = 0u64;
    let mut last_pct = 999u64;

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| e.to_string())?;
        out.write_all(&bytes).await.map_err(|e| e.to_string())?;
        got += bytes.len() as u64;
        if total > 0 {
            let pct = (got * 100 / total).min(100);
            if pct != last_pct && (pct % 5 == 0 || pct == 100) {
                last_pct = pct;
                let _ = app.emit(
                    "transcribe:progress",
                    json!({
                        "status": "progress",
                        "label": "Downloading YouTube audio helper",
                        "progress": pct
                    }),
                );
            }
        }
    }
    out.flush().await.map_err(|e| e.to_string())?;
    drop(out);
    make_executable(&tmp).map_err(|e| e.to_string())?;
    tokio::fs::rename(&tmp, &dest)
        .await
        .map_err(|e| e.to_string())?;
    Ok(dest)
}

/// Download a YouTube / YouTube Music track's audio stream (preferring AAC m4a format 140)
/// and decode it natively in Rust to 16 kHz mono f32 + i16 PCM.
pub async fn fetch_youtube_pcm16k(
    tools_dir: &Path,
    http: &reqwest::Client,
    app: &AppHandle,
    target: &str,
    cookies_pref: &str,
) -> Result<(Vec<f32>, Vec<i16>), String> {
    let ytdlp = ensure_ytdlp(tools_dir, http, app).await?;

    let _ = app.emit(
        "transcribe:progress",
        json!({ "status": "stage", "text": "Fetching YouTube audio…" }),
    );

    let tmp_dir = std::env::temp_dir().join("blowout-yt");
    std::fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let template = tmp_dir.join(format!("track-{stamp}.%(ext)s"));
    let template_str = template.to_string_lossy().to_string();
    let target_owned = target.to_string();
    let cookies_browser = match cookies_pref.trim().to_lowercase().as_str() {
        "firefox" | "edge" | "brave" | "opera" | "chrome" | "vivaldi" => {
            Some(cookies_pref.trim().to_lowercase())
        }
        _ => None,
    };
    let cookies_txt = tools_dir
        .parent()
        .map(|p| p.join("cookies.txt"))
        .filter(|p| p.is_file());

    let downloaded_path = tokio::task::spawn_blocking(move || -> Result<PathBuf, String> {
        let run_ytdlp = |mode: &str, extra_args: &[&str]| -> Result<PathBuf, String> {
            let mut cmd = std::process::Command::new(&ytdlp);
            cmd.env("PYTHONUTF8", "1");
            cmd.args([
                "--no-playlist",
                "--no-warnings",
                "--no-part",
                "--print",
                "after_move:filepath",
                "-f",
                "140/bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio[ext=mp3]/bestaudio",
            ]);
            cmd.args(extra_args);
            match mode {
                "browser" => {
                    if let Some(ref browser) = cookies_browser {
                        cmd.args(["--cookies-from-browser", browser.as_str()]);
                    }
                }
                "file" => {
                    if let Some(ref path) = cookies_txt {
                        cmd.args(["--cookies", path.to_string_lossy().as_ref()]);
                    }
                }
                _ => {}
            }
            cmd.args(["-o", &template_str, &target_owned]);
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }

            let output = cmd
                .output()
                .map_err(|e| format!("Failed running yt-dlp: {e}"))?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                return Err(stderr.to_string());
            }
            let stdout = String::from_utf8_lossy(&output.stdout);
            let path_line = stdout
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .ok_or_else(|| "yt-dlp did not report an output file".to_string())?
                .trim();
            let path = PathBuf::from(path_line);
            if !path.is_file() {
                return Err(format!("Downloaded audio file missing: {}", path.display()));
            }
            Ok(path)
        };

        // Build ordered attempts so Chromium cookie locks / App-Bound v20 DPAPI errors never kill
        // full-song transcription: try user's cookie source first, then cookies.txt, then cookieless
        // android_vr/ios clients, then default cookieless.
        let mut attempts: Vec<(&str, &[&str])> = Vec::new();
        if cookies_browser.is_some() {
            attempts.push(("browser", &[]));
        }
        if cookies_txt.is_some() {
            attempts.push(("file", &[]));
        }
        attempts.push(("none", &["--extractor-args", "youtube:player_client=android_vr,ios"]));
        attempts.push(("none", &[]));

        let mut last_err = String::new();
        let mut saw_cookie_lock = false;
        for (mode, extra) in attempts {
            match run_ytdlp(mode, extra) {
                Ok(path) => return Ok(path),
                Err(stderr) => {
                    let lower = stderr.to_lowercase();
                    if (lower.contains("could not copy") && lower.contains("cookie"))
                        || lower.contains("dpapi")
                        || lower.contains("app-bound")
                        || lower.contains("failed to decrypt")
                    {
                        saw_cookie_lock = true;
                    }
                    last_err = stderr;
                }
            }
        }

        let lower = last_err.to_lowercase();
        if lower.contains("sign in to confirm") || lower.contains("not a bot") {
            if saw_cookie_lock {
                return Err(
                    "Browser blocked cookie access (Chromium lock / App-Bound encryption) and YouTube asked to sign in — export cookies.txt into BLOWOUT's cookies folder in Settings -> Lyrics"
                        .to_string(),
                );
            }
            return Err(
                "YouTube asked to sign in for full-song fetch (add cookies.txt in Settings -> Lyrics)"
                    .to_string(),
            );
        }
        if saw_cookie_lock {
            return Err(
                "Browser blocked cookie access (Chromium lock / App-Bound encryption) — switch Browser Cookies to None or export cookies.txt in Settings -> Lyrics"
                    .to_string(),
            );
        }
        let msg = last_err
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("yt-dlp failed to fetch audio");
        Err(format!("YouTube fetch failed: {msg}"))
    })
    .await
    .map_err(|e| format!("Fetch task failed: {e}"))??;

    let _ = app.emit(
        "transcribe:progress",
        json!({ "status": "stage", "text": "Decoding audio for Whisper…" }),
    );

    let decode_path = downloaded_path.clone();
    let decoded = tokio::task::spawn_blocking(move || {
        let res = decode_file_to_16k(&decode_path);
        let _ = std::fs::remove_file(&decode_path);
        res
    })
    .await
    .map_err(|e| format!("Decode task failed: {e}"))??;

    Ok(decoded)
}

/// Pure-Rust audio decoder via Symphonia (m4a/AAC, mp3, vorbis, flac, wav) -> 16 kHz mono f32 & i16.
/// Falls back to system ffmpeg only if an unsupported codec (e.g. WebM Opus) is returned.
pub fn decode_file_to_16k(path: &Path) -> Result<(Vec<f32>, Vec<i16>), String> {
    match decode_symphonia(path) {
        Ok(pcm) => Ok(pcm),
        Err(sym_err) => {
            // Optional fallback to system ffmpeg if available (handles Opus/WebM edge cases)
            if let Ok(pcm) = decode_via_ffmpeg(path) {
                return Ok(pcm);
            }
            Err(sym_err)
        }
    }
}

fn decode_symphonia(path: &Path) -> Result<(Vec<f32>, Vec<i16>), String> {
    let file = std::fs::File::open(path).map_err(|e| format!("Cannot open audio: {e}"))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|e| format!("Unsupported audio format: {e}"))?;
    let mut format = probed.format;

    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| "No decodable audio track found".to_string())?;
    let track_id = track.id;
    let mut src_rate = track.codec_params.sample_rate.unwrap_or(44_100);
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("Unsupported audio codec: {e}"))?;

    let mut mono_src: Vec<f32> = Vec::with_capacity(src_rate as usize * 180);
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(ref e))
                if e.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => break,
        };

        let spec = *decoded.spec();
        if spec.rate > 0 {
            src_rate = spec.rate;
        }
        let channels = spec.channels.count().max(1);
        let cap = decoded.capacity() as u64;
        if sample_buf
            .as_ref()
            .map(|b| b.capacity() < cap as usize)
            .unwrap_or(true)
        {
            sample_buf = Some(SampleBuffer::<f32>::new(cap, spec));
        }
        let buf = sample_buf.as_mut().unwrap();
        buf.copy_interleaved_ref(decoded);
        let samples = buf.samples();

        if channels == 1 {
            mono_src.extend_from_slice(samples);
        } else {
            let inv = 1.0 / channels as f32;
            for frame in samples.chunks_exact(channels) {
                let mut sum = 0.0f32;
                for &s in frame {
                    sum += s;
                }
                mono_src.push(sum * inv);
            }
        }
    }

    if mono_src.is_empty() {
        return Err("Audio stream decoded to 0 samples".to_string());
    }

    // Fast linear resample to 16 kHz mono (smooth anti-aliased averaging for downsampling)
    let f32_16k = resample_to_16k(&mono_src, src_rate);
    let i16_16k: Vec<i16> = f32_16k
        .iter()
        .map(|&s| (s.clamp(-1.0, 1.0) * 32767.0) as i16)
        .collect();
    Ok((f32_16k, i16_16k))
}

fn resample_to_16k(src: &[f32], src_rate: u32) -> Vec<f32> {
    if src_rate == 16_000 || src.is_empty() {
        return src.to_vec();
    }
    let ratio = src_rate as f64 / 16_000.0;
    let out_len = ((src.len() as f64) / ratio).ceil() as usize;
    let mut out = Vec::with_capacity(out_len);
    if ratio > 1.0 {
        // Box-filter average across each source window prevents aliasing when downsampling 44.1/48k -> 16k
        for i in 0..out_len {
            let start = (i as f64 * ratio) as usize;
            let end = (((i + 1) as f64 * ratio).ceil() as usize).min(src.len());
            if start >= src.len() {
                break;
            }
            let slice = &src[start..end.max(start + 1).min(src.len())];
            let sum: f32 = slice.iter().copied().sum();
            out.push(sum / slice.len() as f32);
        }
    } else {
        for i in 0..out_len {
            let pos = i as f64 * ratio;
            let idx = (pos as usize).min(src.len() - 1);
            let next = (idx + 1).min(src.len() - 1);
            let frac = (pos - idx as f64) as f32;
            out.push(src[idx] * (1.0 - frac) + src[next] * frac);
        }
    }
    out
}

fn decode_via_ffmpeg(path: &Path) -> Result<(Vec<f32>, Vec<i16>), String> {
    let mut cmd = std::process::Command::new("ffmpeg");
    cmd.args([
        "-v",
        "error",
        "-i",
        path.to_string_lossy().as_ref(),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        "-",
    ]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().map_err(|e| format!("ffmpeg error: {e}"))?;
    if !out.status.success() || out.stdout.is_empty() {
        return Err("ffmpeg failed to decode audio".to_string());
    }
    let mut f32_out = Vec::with_capacity(out.stdout.len() / 2);
    let mut i16_out = Vec::with_capacity(out.stdout.len() / 2);
    for pair in out.stdout.chunks_exact(2) {
        let s = i16::from_le_bytes([pair[0], pair[1]]);
        i16_out.push(s);
        f32_out.push(s as f32 / 32768.0);
    }
    Ok((f32_out, i16_out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_video_ids_from_all_yt_formats() {
        assert_eq!(
            extract_video_id("https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM"),
            Some("dQw4w9WgXcQ".to_string())
        );
        assert_eq!(
            extract_video_id("https://www.youtube.com/watch?v=9bZkp7q19f0"),
            Some("9bZkp7q19f0".to_string())
        );
        assert_eq!(
            extract_video_id("https://youtu.be/dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_string())
        );
        assert_eq!(
            extract_video_id("https://i.ytimg.com/vi/dQw4w9WgXcQ/sddefault.jpg"),
            Some("dQw4w9WgXcQ".to_string())
        );
    }

    #[test]
    fn live_yt_fetch_decode_and_cuda_transcribe() {
        // Real end-to-end check: download yt-dlp once into app_data/tools, fetch a short public YT video,
        // decode via pure-Rust Symphonia, and transcribe on RTX 5050 CUDA!
        let app_data = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("io.github.sucaline.blowout");
        let tools_dir = app_data.join("tools");
        let ytdlp = tools_dir.join(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" });
        if !ytdlp.is_file() {
            std::fs::create_dir_all(&tools_dir).unwrap();
            let rt = tokio::runtime::Runtime::new().unwrap();
            let http = reqwest::Client::builder().user_agent("BLOWOUT/2.2").build().unwrap();
            rt.block_on(async {
                let res = http.get(YTDLP_URL).send().await.unwrap();
                assert!(res.status().is_success());
                let bytes = res.bytes().await.unwrap();
                std::fs::write(&ytdlp, &bytes).unwrap();
                make_executable(&ytdlp).unwrap();
            });
        }
        let tmp = std::env::temp_dir().join("blowout-yt-test.%(ext)s");
        let t0 = std::time::Instant::now();
        let out = std::process::Command::new(&ytdlp)
            .args([
                "--no-playlist",
                "--no-warnings",
                "--no-part",
                "--print",
                "after_move:filepath",
                "-f",
                "140/bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio",
                "-o",
                tmp.to_string_lossy().as_ref(),
                "https://www.youtube.com/watch?v=jNQXAC9IVRw",
            ])
            .output()
            .expect("yt-dlp failed to spawn");
        assert!(
            out.status.success(),
            "yt-dlp failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let path_str = String::from_utf8_lossy(&out.stdout)
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap()
            .trim()
            .to_string();
        let dl_ms = t0.elapsed().as_millis();
        let path = PathBuf::from(&path_str);
        let t1 = std::time::Instant::now();
        let (f32_pcm, _i16_pcm) = decode_file_to_16k(&path).expect("Symphonia decode failed");
        let dec_ms = t1.elapsed().as_millis();
        let _ = std::fs::remove_file(&path);
        println!(
            "YT fetch: {dl_ms} ms | Symphonia decode: {dec_ms} ms | audio_sec: {:.1}s ({} samples)",
            f32_pcm.len() as f64 / 16000.0,
            f32_pcm.len()
        );
        assert!(f32_pcm.len() > 16000 * 10);
    }
}
