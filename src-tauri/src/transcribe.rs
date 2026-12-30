// Local offline Whisper transcription engine adapted from sucaline/clide_stt.
// Uses whisper.cpp via whisper-rs (CUDA 13 accelerated on RTX 20/30/40/50 GPUs with delay-loaded
// DLL auto-discovery, Vulkan GPU fallback for AMD/Intel, and fast SIMD CPU fallback).
use crate::speech;
use crate::whisper_vulkan::{has_vulkan_runtime, VulkanWhisperEngine};
use crate::yt_audio;
use base64::Engine as _;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperState};

#[derive(Debug, Deserialize)]
pub struct TranscribeRequest {
    pub pcm: String, // base64 Int16LE 16 kHz mono
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default = "default_device")]
    pub device: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(rename = "offsetSec", default)]
    pub offset_sec: f64,
}

#[derive(Debug, Deserialize)]
pub struct TranscribeUrlRequest {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub art: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default = "default_device")]
    pub device: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub cookies: String,
}

fn default_model() -> String {
    "auto".to_string()
}
fn default_device() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize)]
pub struct TranscribeLine {
    pub t: f64,
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct TranscribeResponse {
    pub lines: Vec<TranscribeLine>,
    pub model: String,
    pub backend: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

struct ModelSpec {
    id: &'static str,
    filename: &'static str,
    clide_subdir: &'static str,
}

fn find_local_model(cache_dir: &Path, spec: &ModelSpec) -> Option<PathBuf> {
    if let Ok(roaming) = std::env::var("APPDATA") {
        let clide_path = PathBuf::from(roaming)
            .join("com.staraep.clide")
            .join("models")
            .join(spec.clide_subdir)
            .join(spec.filename);
        if clide_path.is_file()
            && std::fs::metadata(&clide_path)
                .map(|m| m.len() > 1_000_000)
                .unwrap_or(false)
        {
            return Some(clide_path);
        }
    }
    let local = cache_dir.join("ggml").join(spec.filename);
    if local.is_file()
        && std::fs::metadata(&local)
            .map(|m| m.len() > 1_000_000)
            .unwrap_or(false)
    {
        return Some(local);
    }
    None
}

fn model_spec(id: &str, cache_dir: &Path, has_cuda: bool) -> ModelSpec {
    let tiny = ModelSpec {
        id: "tiny",
        filename: "ggml-tiny-q5_1.bin",
        clide_subdir: "whisper-tiny-q5",
    };
    let base = ModelSpec {
        id: "base",
        filename: "ggml-base.bin",
        clide_subdir: "whisper-base",
    };
    let turbo = ModelSpec {
        id: "turbo",
        filename: "ggml-large-v3-turbo-q5_0.bin",
        clide_subdir: "whisper-large-v3-turbo-q5",
    };
    match id {
        "tiny" | "tiny-q5" | "whisper-tiny-q5" => tiny,
        "base" | "whisper-base" => base,
        "turbo" | "turbo-q5" | "whisper-large-v3-turbo-q5" => turbo,
        // "auto": prefer Large v3 Turbo Q5 whenever CUDA is available and it's already installed
        // (dramatically better for singing & non-English songs), otherwise Whisper Base.
        _ => {
            if has_cuda && find_local_model(cache_dir, &turbo).is_some() {
                turbo
            } else {
                base
            }
        }
    }
}

fn clean_language(lang: &str) -> Option<String> {
    let s = lang.trim().to_lowercase();
    if s.is_empty() || s == "auto" {
        return None;
    }
    let code = s.split('-').next().unwrap_or(&s);
    if code.len() >= 2 && code.len() <= 3 && code.chars().all(|c| c.is_ascii_alphabetic()) {
        Some(code.to_string())
    } else {
        None
    }
}

/// Infer an unmistakable script language from song title/artist when language is set to Auto,
/// preventing Whisper from misdetecting e.g. Cyrillic Russian songs as Hindi on sped-up audio.
fn infer_language_from_metadata(title: &str, artist: &str) -> Option<String> {
    let text = format!("{title} {artist}");
    let mut cyrillic = 0usize;
    let mut kana = 0usize;
    let mut hangul = 0usize;
    let mut arabic = 0usize;
    let mut devanagari = 0usize;
    let mut cjk = 0usize;
    for c in text.chars() {
        match c as u32 {
            0x0400..=0x04FF => cyrillic += 1,
            0x3040..=0x30FF => kana += 1,
            0xAC00..=0xD7AF => hangul += 1,
            0x0600..=0x06FF => arabic += 1,
            0x0900..=0x097F => devanagari += 1,
            0x4E00..=0x9FFF => cjk += 1,
            _ => {}
        }
    }
    if kana >= 2 {
        return Some("ja".to_string());
    }
    if hangul >= 2 {
        return Some("ko".to_string());
    }
    if cyrillic >= 3 {
        return Some("ru".to_string());
    }
    if arabic >= 3 {
        return Some("ar".to_string());
    }
    if devanagari >= 3 {
        return Some("hi".to_string());
    }
    if cjk >= 2 {
        return Some("zh".to_string());
    }
    None
}

/// Encoder frames per second of audio (from clide_stt).
/// Short clips shrink the 30-second window so Whisper doesn't waste time encoding silence.
const ENCODER_FRAMES_PER_SECOND: f32 = 50.0;
const FULL_WINDOW_FRAMES: i32 = 1500;
const ENCODER_MARGIN_FRAMES: i32 = 150;
const MIN_ENCODER_FRAMES: i32 = 500;

pub fn audio_context_for(samples: usize) -> Option<i32> {
    let seconds = samples as f32 / 16_000.0;
    let needed = (seconds * ENCODER_FRAMES_PER_SECOND).ceil() as i32 + ENCODER_MARGIN_FRAMES;
    let rounded = (needed + 7) / 8 * 8;
    let context = rounded.max(MIN_ENCODER_FRAMES);
    (context < FULL_WINDOW_FRAMES).then_some(context)
}

/// Preload and pin CUDA 13 runtime DLLs in dependency order so MSVC `/DELAYLOAD:cublas64_13.dll`
/// always resolves instantly (whether launched from Explorer, Start Menu, or terminal) without
/// calling SetDefaultDllDirectories (which strips %PATH%).
fn cuda_runtime_available() -> bool {
    static LOADED_LIBS: OnceLock<Option<Vec<libloading::Library>>> = OnceLock::new();
    LOADED_LIBS
        .get_or_init(|| {
            if !cfg!(feature = "cuda") {
                return None;
            }
            #[cfg(target_os = "windows")]
            {
                let mut candidate_dirs: Vec<PathBuf> = Vec::new();
                if let Ok(cuda_path) = std::env::var("CUDA_PATH") {
                    candidate_dirs.push(PathBuf::from(&cuda_path).join("bin").join("x64"));
                    candidate_dirs.push(PathBuf::from(&cuda_path).join("bin"));
                }
                if let Ok(entries) =
                    std::fs::read_dir(r"C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA")
                {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        if p.file_name()
                            .and_then(|n| n.to_str())
                            .map(|n| n.starts_with("v13."))
                            .unwrap_or(false)
                        {
                            candidate_dirs.push(p.join("bin").join("x64"));
                            candidate_dirs.push(p.join("bin"));
                        }
                    }
                }
                if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
                    candidate_dirs.push(PathBuf::from(&local_app).join("clide"));
                }

                // LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR (0x100) | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS (0x1000)
                const FLAGS: u32 = 0x0000_0100 | 0x0000_1000;
                let load_one = |name: &str| -> Option<libloading::Library> {
                    if let Ok(lib) = unsafe { libloading::Library::new(name) } {
                        return Some(lib);
                    }
                    for dir in &candidate_dirs {
                        let p = dir.join(name);
                        if p.exists() {
                            if let Ok(lib) = unsafe {
                                libloading::os::windows::Library::load_with_flags(&p, FLAGS)
                                    .map(libloading::Library::from)
                            } {
                                return Some(lib);
                            }
                        }
                    }
                    None
                };

                // Load in strict dependency order and KEEP handles alive for the process lifetime:
                // cudart is linked statically; cublas64_13 depends on cublasLt64_13.
                let mut pinned = Vec::new();
                for name in ["nvcuda.dll", "cublasLt64_13.dll", "cublas64_13.dll"] {
                    match load_one(name) {
                        Some(lib) => pinned.push(lib),
                        None => return None,
                    }
                }
                Some(pinned)
            }
            #[cfg(not(target_os = "windows"))]
            {
                // The CUDA libraries are linked normally here, so they are present if we got this
                // far; whether there is a GPU to use them is a separate question.
                Path::new("/dev/nvidiactl").exists().then(Vec::new)
            }
        })
        .is_some()
}

/// Resident model state cached across calls (same design as clide_stt's LocalWhisperProvider).
struct ResidentWhisper {
    weights: PathBuf,
    use_gpu: bool,
    state: WhisperState,
}

pub struct Transcriber {
    cache_dir: PathBuf,
    tools_dir: PathBuf,
    http: reqwest::Client,
    loaded: Arc<Mutex<Option<ResidentWhisper>>>,
    vulkan: Arc<VulkanWhisperEngine>,
    job_seq: Arc<AtomicU64>,
}

impl Transcriber {
    pub fn new(app_data_dir: PathBuf) -> Arc<Self> {
        let http = reqwest::Client::builder()
            .user_agent("BLOWOUT/2.2")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let cache_dir = app_data_dir.join("whisper-models");
        let tools_dir = app_data_dir.join("tools");
        let vulkan = Arc::new(VulkanWhisperEngine::new(&cache_dir));
        Arc::new(Self {
            cache_dir,
            tools_dir,
            http,
            loaded: Arc::new(Mutex::new(None)),
            vulkan,
            job_seq: Arc::new(AtomicU64::new(0)),
        })
    }

    /// Reuse an already-downloaded Clide model if present on disk, otherwise download once.
    async fn resolve_model(&self, spec: &ModelSpec, app: &AppHandle) -> Result<PathBuf, String> {
        if let Some(existing) = find_local_model(&self.cache_dir, spec) {
            return Ok(existing);
        }

        let dir = self.cache_dir.join("ggml");
        let dest = dir.join(spec.filename);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let url = format!(
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{}",
            spec.filename
        );
        let res = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("Failed downloading {}: {e}", spec.filename))?;
        if !res.status().is_success() {
            return Err(format!("HTTP {} downloading {}", res.status(), spec.filename));
        }

        let total = res.content_length().unwrap_or(0);
        let tmp = dest.with_extension("part");
        let mut out = tokio::fs::File::create(&tmp).await.map_err(|e| e.to_string())?;
        let mut stream = res.bytes_stream();
        let mut got = 0u64;
        let mut last_pct = 999u64;

        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| e.to_string())?;
            out.write_all(&bytes).await.map_err(|e| e.to_string())?;
            got += bytes.len() as u64;
            if total > 0 {
                let pct = (got * 100 / total).min(100);
                if pct != last_pct && (pct % 3 == 0 || pct == 100) {
                    last_pct = pct;
                    let _ = app.emit(
                        "transcribe:progress",
                        json!({
                            "status": "progress",
                            "label": "Downloading Whisper model",
                            "file": spec.filename,
                            "progress": pct
                        }),
                    );
                }
            }
        }
        out.flush().await.map_err(|e| e.to_string())?;
        drop(out);
        tokio::fs::rename(&tmp, &dest).await.map_err(|e| e.to_string())?;
        Ok(dest)
    }

    pub async fn transcribe(&self, app: AppHandle, req: TranscribeRequest) -> TranscribeResponse {
        match self.transcribe_inner(&app, &req).await {
            Ok(resp) => resp,
            Err(err) => TranscribeResponse {
                lines: Vec::new(),
                model: req.model,
                backend: "CPU".to_string(),
                error: Some(err),
            },
        }
    }

    pub async fn transcribe_url(
        &self,
        app: AppHandle,
        req: TranscribeUrlRequest,
    ) -> TranscribeResponse {
        let job_id = self.job_seq.fetch_add(1, Ordering::SeqCst) + 1;
        match self.transcribe_url_inner(&app, &req, job_id).await {
            Ok(resp) => resp,
            Err(err) => TranscribeResponse {
                lines: Vec::new(),
                model: req.model,
                backend: "CPU".to_string(),
                error: Some(err),
            },
        }
    }

    async fn transcribe_url_inner(
        &self,
        app: &AppHandle,
        req: &TranscribeUrlRequest,
        job_id: u64,
    ) -> Result<TranscribeResponse, String> {
        let target = if let Some(id) = yt_audio::extract_video_id(&req.url) {
            format!("https://www.youtube.com/watch?v={id}")
        } else if let Some(id) = yt_audio::extract_video_id(&req.art) {
            format!("https://www.youtube.com/watch?v={id}")
        } else {
            let query = format!("{} {}", req.artist.trim(), req.title.trim())
                .trim()
                .to_string();
            if query.is_empty() {
                return Err("No YouTube URL or song title available".to_string());
            }
            format!("ytsearch1:{query}")
        };

        let has_cuda = cuda_runtime_available();
        let spec = model_spec(&req.model, &self.cache_dir, has_cuda);
        let weights = self.resolve_model(&spec, app).await?;
        let (pcm, samples_i16) = yt_audio::fetch_youtube_pcm16k(
            &self.tools_dir,
            &self.http,
            app,
            &target,
            &req.cookies,
        )
        .await?;

        if self.job_seq.load(Ordering::SeqCst) != job_id {
            return Err("Cancelled".to_string());
        }

        let stats = speech::analyze(&samples_i16);
        if !stats.has_speech() {
            return Ok(TranscribeResponse {
                lines: Vec::new(),
                model: spec.id.to_string(),
                backend: if has_cuda { "CUDA" } else { "CPU" }.to_string(),
                error: None,
            });
        }

        let pref = req.device.to_lowercase();
        let use_vulkan = pref == "vulkan" && has_vulkan_runtime();
        let use_gpu = match pref.as_str() {
            "cpu" => false,
            "cuda" => {
                if !has_cuda {
                    return Err(
                        "No CUDA 13 runtime or NVIDIA GPU was found. Switch hardware to Auto or CPU."
                            .to_string(),
                    );
                }
                true
            }
            "vulkan" => false,
            _ => has_cuda,
        };
        let backend_label = if use_vulkan {
            "Vulkan"
        } else if use_gpu {
            "CUDA"
        } else {
            "CPU"
        }
        .to_string();

        let _ = app.emit(
            "transcribe:progress",
            json!({
                "status": "stage",
                "text": format!("Transcribing with Whisper {} ({backend_label})…", spec.id)
            }),
        );

        let lang = clean_language(&req.language)
            .or_else(|| infer_language_from_metadata(&req.title, &req.artist));
        let speed_scale = whisper_speed_scale(&req.title);
        let lines = if use_vulkan {
            let (raw, _) = self
                .vulkan
                .transcribe_with_weights(&self.http, app, pcm, &weights, 0.0, true)
                .await?;
            dedupe_and_filter(raw, stats.speech)
        } else {
            // Single-pass whole-song Whisper decode:
            // - Detects language consistently across the song instead of flip-flopping per chunk
            // - Never slices sung words in half at arbitrary 30s boundaries
            // - Streams every decoded lyric line live via set_segment_callback_safe_lossy
            // - Cancels immediately if the user switches songs
            let loaded = Arc::clone(&self.loaded);
            let job_seq = Arc::clone(&self.job_seq);
            let app_clone = app.clone();
            let backend_clone = backend_label.clone();
            let w = weights.clone();
            let total_sec = pcm.len() as f64 / 16_000.0;
            let speech_dur = stats.speech;
            tauri::async_runtime::spawn_blocking(move || {
                run_whisper_streaming(
                    &loaded,
                    &w,
                    &pcm,
                    0.0,
                    speed_scale,
                    use_gpu,
                    lang.as_deref(),
                    Some(StreamHooks {
                        app: app_clone,
                        total_sec,
                        backend: backend_clone,
                        job_seq,
                        job_id,
                        speech_dur,
                    }),
                )
            })
            .await
            .map_err(|e| format!("Transcription worker failed: {e}"))??
        };

        self.schedule_idle_unload(job_id);

        if self.job_seq.load(Ordering::SeqCst) != job_id {
            return Err("Cancelled".to_string());
        }

        Ok(TranscribeResponse {
            lines,
            model: spec.id.to_string(),
            backend: backend_label,
            error: None,
        })
    }

    async fn transcribe_inner(
        &self,
        app: &AppHandle,
        req: &TranscribeRequest,
    ) -> Result<TranscribeResponse, String> {
        let raw_bytes = base64::engine::general_purpose::STANDARD
            .decode(req.pcm.as_bytes())
            .map_err(|e| format!("Invalid PCM payload: {e}"))?;

        let mut samples_i16 = Vec::with_capacity(raw_bytes.len() / 2);
        let mut pcm = Vec::with_capacity(raw_bytes.len() / 2);
        for pair in raw_bytes.chunks_exact(2) {
            let s = i16::from_le_bytes([pair[0], pair[1]]);
            samples_i16.push(s);
            pcm.push(s as f32 / 32768.0);
        }
        if pcm.is_empty() {
            return Ok(TranscribeResponse {
                lines: Vec::new(),
                model: req.model.clone(),
                backend: "CPU".to_string(),
                error: None,
            });
        }

        let speech_stats = speech::analyze(&samples_i16);
        let has_cuda = cuda_runtime_available();
        if !speech_stats.has_speech() {
            return Ok(TranscribeResponse {
                lines: Vec::new(),
                model: req.model.clone(),
                backend: if has_cuda { "CUDA" } else { "CPU" }.to_string(),
                error: None,
            });
        }

        let spec = model_spec(&req.model, &self.cache_dir, has_cuda);
        let weights = self.resolve_model(&spec, app).await?;
        let pref = req.device.to_lowercase();

        if pref == "vulkan" && has_vulkan_runtime() {
            match self
                .vulkan
                .transcribe_with_weights(&self.http, app, pcm.clone(), &weights, req.offset_sec, true)
                .await
            {
                Ok((lines, backend)) => {
                    let filtered = dedupe_and_filter(lines, speech_stats.speech);
                    return Ok(TranscribeResponse {
                        lines: filtered,
                        model: spec.id.to_string(),
                        backend,
                        error: None,
                    });
                }
                Err(err) => return Err(err),
            }
        }

        let use_gpu = match pref.as_str() {
            "cpu" => false,
            "cuda" => {
                if !has_cuda {
                    return Err(
                        "No CUDA 13 runtime or NVIDIA GPU was found. Switch hardware to Auto or CPU."
                            .to_string(),
                    );
                }
                true
            }
            _ => has_cuda,
        };

        let _ = app.emit("transcribe:progress", json!({ "status": "transcribing" }));

        let loaded = Arc::clone(&self.loaded);
        let offset_sec = req.offset_sec;
        let speech_dur = speech_stats.speech;
        let lang = clean_language(&req.language)
            .or_else(|| infer_language_from_metadata(&req.title, &req.artist));
        let speed_scale = whisper_speed_scale(&req.title);
        let my_seq = self.job_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let lines = tauri::async_runtime::spawn_blocking(move || {
            run_whisper_streaming(
                &loaded,
                &weights,
                &pcm,
                offset_sec,
                speed_scale,
                use_gpu,
                lang.as_deref(),
                None,
            )
        })
        .await
        .map_err(|e| format!("Transcription worker failed: {e}"))??;

        self.schedule_idle_unload(my_seq);

        let filtered = dedupe_and_filter(lines, speech_dur);
        Ok(TranscribeResponse {
            lines: filtered,
            model: spec.id.to_string(),
            backend: if use_gpu { "CUDA" } else { "CPU" }.to_string(),
            error: None,
        })
    }

    /// Immediately cancel any pending idle-unload, drop the loaded Whisper model & GPU/CPU state,
    /// and trim the process working set so RAM drops right away when the user disables transcription.
    pub fn unload(&self) {
        self.job_seq.fetch_add(1, Ordering::SeqCst);
        let loaded = Arc::clone(&self.loaded);
        tauri::async_runtime::spawn_blocking(move || {
            if let Ok(mut guard) = loaded.lock() {
                *guard = None;
            }
            trim_process_memory();
        });
    }

    /// Release Whisper's ~380 MB RAM + ~950 MB VRAM state after 30s of inactivity so BLOWOUT
    /// returns to minimal idle memory while keeping back-to-back song switches instant.
    fn schedule_idle_unload(&self, expected_seq: u64) {
        let loaded = Arc::clone(&self.loaded);
        let job_seq = Arc::clone(&self.job_seq);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            if job_seq.load(Ordering::SeqCst) != expected_seq {
                return;
            }
            let _ = tauri::async_runtime::spawn_blocking(move || {
                if let Ok(mut guard) = loaded.try_lock() {
                    if job_seq.load(Ordering::SeqCst) == expected_seq && guard.is_some() {
                        *guard = None;
                        trim_process_memory();
                    }
                }
            })
            .await;
        });
    }
}

#[cfg(target_os = "windows")]
fn trim_process_memory() {
    extern "system" {
        fn GetCurrentProcess() -> *mut std::ffi::c_void;
        fn SetProcessWorkingSetSize(
            process: *mut std::ffi::c_void,
            min: usize,
            max: usize,
        ) -> i32;
    }
    unsafe {
        let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
    }
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn trim_process_memory() {
    extern "C" {
        fn malloc_trim(pad: usize) -> std::ffi::c_int;
    }
    unsafe {
        malloc_trim(0);
    }
}

#[cfg(not(any(target_os = "windows", all(target_os = "linux", target_env = "gnu"))))]
fn trim_process_memory() {}

/// Detect slowed/daycore uploads from title so Whisper hears vocals near normal human pitch/speed
/// (resampling 1.25x before Whisper and scaling output timestamps back by 1.25x).
fn whisper_speed_scale(title: &str) -> f64 {
    let lower = title.to_lowercase();
    if lower.contains("slowed") || lower.contains("daycore") {
        1.25
    } else {
        1.0
    }
}

fn resample_speed(audio: &[f32], speed: f64) -> Vec<f32> {
    if audio.len() < 4 || (speed - 1.0).abs() < 0.01 {
        return audio.to_vec();
    }
    let out_len = ((audio.len() as f64) / speed).max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = i as f64 * speed;
        let idx = (pos as usize).min(audio.len() - 1);
        let next = (idx + 1).min(audio.len() - 1);
        let frac = (pos - idx as f64) as f32;
        out.push(audio[idx] * (1.0 - frac) + audio[next] * frac);
    }
    out
}

struct StreamHooks {
    app: AppHandle,
    total_sec: f64,
    backend: String,
    job_seq: Arc<AtomicU64>,
    job_id: u64,
    speech_dur: std::time::Duration,
}

fn ensure_loaded(
    guard: &mut Option<ResidentWhisper>,
    weights: &Path,
    use_gpu: bool,
) -> Result<(), String> {
    if matches!(
        guard.as_ref(),
        Some(r) if r.weights == weights && r.use_gpu == use_gpu
    ) {
        return Ok(());
    }

    *guard = None;

    let mut cparams = WhisperContextParameters::default();
    cparams.use_gpu(use_gpu);
    cparams.flash_attn(false);

    let ctx = WhisperContext::new_with_params(weights.to_string_lossy().as_ref(), cparams)
        .map_err(|e| format!("Could not load Whisper model: {e}"))?;
    let state = ctx
        .create_state()
        .map_err(|e| format!("Could not initialize Whisper state: {e}"))?;

    *guard = Some(ResidentWhisper {
        weights: weights.to_path_buf(),
        use_gpu,
        state,
    });
    Ok(())
}

struct AbortCtx {
    job_seq: Arc<AtomicU64>,
    job_id: u64,
}

impl AbortCtx {
    fn is_aborted(&self) -> bool {
        self.job_seq.load(Ordering::SeqCst) != self.job_id
    }
}

unsafe extern "C" fn whisper_abort_cb(user_data: *mut std::ffi::c_void) -> bool {
    if user_data.is_null() {
        return false;
    }
    let ctx = &*(user_data as *const AbortCtx);
    ctx.is_aborted()
}

struct SegmentCtx {
    app: AppHandle,
    offset_sec: f64,
    speed_scale: f64,
    total_sec: f64,
    backend: String,
    speech_dur: std::time::Duration,
    locked_lang: Option<String>,
    last_norm: String,
}

extern "C" {
    fn whisper_full_n_segments_from_state(state: *mut whisper_rs::WhisperSysState) -> std::ffi::c_int;
    fn whisper_full_get_segment_text_from_state(
        state: *mut whisper_rs::WhisperSysState,
        i_segment: std::ffi::c_int,
    ) -> *const std::ffi::c_char;
    fn whisper_full_get_segment_t0_from_state(
        state: *mut whisper_rs::WhisperSysState,
        i_segment: std::ffi::c_int,
    ) -> i64;
    fn whisper_full_get_segment_t1_from_state(
        state: *mut whisper_rs::WhisperSysState,
        i_segment: std::ffi::c_int,
    ) -> i64;
    fn whisper_full_get_segment_no_speech_prob_from_state(
        state: *mut whisper_rs::WhisperSysState,
        i_segment: std::ffi::c_int,
    ) -> f32;
}

/// Detect the song's primary language once from the highest-energy 30s window (avoiding quiet
/// instrumental intros) so Whisper never flip-flops between scripts mid-song.
fn detect_song_language(state: &mut WhisperState, audio: &[f32], threads: usize) -> Option<String> {
    const WIN: usize = 16_000 * 30;
    if audio.len() < 16_000 * 3 {
        return None;
    }
    let slice: &[f32] = if audio.len() <= WIN {
        audio
    } else {
        // Sample candidate 30s windows across the song and pick the loudest (most likely vocals).
        let max_start = audio.len() - WIN;
        let candidates = [
            max_start / 4,
            max_start / 2,
            (max_start * 3) / 4,
            0,
        ];
        let mut best_start = 0usize;
        let mut best_energy = -1.0f64;
        for start in candidates {
            let mut sum = 0.0f64;
            // Subsample every 32nd sample for speed
            let win = &audio[start..start + WIN];
            for s in win.iter().step_by(32) {
                let v = *s as f64;
                sum += v * v;
            }
            if sum > best_energy {
                best_energy = sum;
                best_start = start;
            }
        }
        &audio[best_start..best_start + WIN]
    };

    if state.pcm_to_mel(slice, threads).is_err() {
        return None;
    }
    let (lang_id, probs) = state.lang_detect(0, threads).ok()?;
    let conf = probs.get(lang_id as usize).copied().unwrap_or(0.0);
    // Only lock if Whisper has meaningful confidence in the detected language
    if conf < 0.25 {
        return None;
    }
    whisper_rs::get_lang_str(lang_id).map(|s| s.to_string())
}

fn is_latin_language(code: &str) -> bool {
    matches!(
        code,
        "en" | "es" | "fr" | "de" | "it" | "pt" | "nl" | "sv" | "no" | "da" | "fi" | "pl" | "cs" | "ro" | "tr" | "id" | "ms" | "tl" | "vi"
    )
}

/// Drop obvious cross-script hallucinations (e.g. random Japanese/Korean tokens inside an English song).
fn has_script_mismatch(text: &str, locked_lang: Option<&str>) -> bool {
    let Some(lang) = locked_lang else {
        return false;
    };
    if !is_latin_language(lang) {
        return false;
    }
    let mut bad_script = 0usize;
    let mut total_alpha = 0usize;
    for c in text.chars() {
        let u = c as u32;
        if c.is_alphabetic() {
            total_alpha += 1;
            let is_foreign_script = matches!(
                u,
                0x3040..=0x30FF // Hiragana / Katakana
                | 0x4E00..=0x9FFF // CJK Unified Ideographs
                | 0xAC00..=0xD7AF // Hangul
                | 0x0400..=0x04FF // Cyrillic
                | 0x0600..=0x06FF // Arabic
                | 0x0900..=0x097F // Devanagari
                | 0x0E00..=0x0E7F // Thai
            );
            if is_foreign_script {
                bad_script += 1;
            }
        }
    }
    total_alpha > 0 && bad_script * 2 >= total_alpha
}

unsafe extern "C" fn whisper_segment_cb(
    _ctx: *mut whisper_rs::WhisperSysContext,
    state: *mut whisper_rs::WhisperSysState,
    n_new: std::ffi::c_int,
    user_data: *mut std::ffi::c_void,
) {
    if state.is_null() || user_data.is_null() || n_new <= 0 {
        return;
    }
    let ctx = &mut *(user_data as *mut SegmentCtx);
    let n_segments = whisper_full_n_segments_from_state(state);
    let s0 = (n_segments - n_new).max(0);
    for i in s0..n_segments {
        let no_speech = whisper_full_get_segment_no_speech_prob_from_state(state, i);
        let t1 = whisper_full_get_segment_t1_from_state(state, i);
        let done_sec = ((ctx.offset_sec + (t1 as f64 / 100.0) * ctx.speed_scale)
            .min(ctx.total_sec)
            * 10.0)
            .round()
            / 10.0;
        let ptr = whisper_full_get_segment_text_from_state(state, i);
        if ptr.is_null() || no_speech > 0.65 {
            let _ = ctx.app.emit_to(
                "ui",
                "transcribe:progress",
                json!({
                    "status": "chunk",
                    "lines": [],
                    "doneSec": done_sec,
                    "totalSec": ctx.total_sec,
                    "backend": ctx.backend
                }),
            );
            continue;
        }
        let raw = std::ffi::CStr::from_ptr(ptr).to_string_lossy();
        let t0 = whisper_full_get_segment_t0_from_state(state, i);
        let text = clean_lyric_line(&raw);
        if text.is_empty()
            || speech::is_phantom_transcript(&text, ctx.speech_dur)
            || has_script_mismatch(&text, ctx.locked_lang.as_deref())
        {
            let _ = ctx.app.emit_to(
                "ui",
                "transcribe:progress",
                json!({
                    "status": "chunk",
                    "lines": [],
                    "doneSec": done_sec,
                    "totalSec": ctx.total_sec,
                    "backend": ctx.backend
                }),
            );
            continue;
        }
        let norm = text.to_lowercase();
        if norm == ctx.last_norm {
            continue;
        }
        ctx.last_norm = norm;
        let t = ((ctx.offset_sec + (t0 as f64 / 100.0) * ctx.speed_scale) * 100.0).round() / 100.0;
        let _ = ctx.app.emit_to(
            "ui",
            "transcribe:progress",
            json!({
                "status": "chunk",
                "lines": [TranscribeLine { t, text }],
                "doneSec": done_sec,
                "totalSec": ctx.total_sec,
                "backend": ctx.backend
            }),
        );
    }
}

/// Core inference adapted from sucaline/clide_stt with anti-hallucination thresholds & live streaming.
fn run_whisper_streaming(
    loaded: &Mutex<Option<ResidentWhisper>>,
    weights: &Path,
    audio: &[f32],
    offset_sec: f64,
    speed_scale: f64,
    use_gpu: bool,
    language: Option<&str>,
    hooks: Option<StreamHooks>,
) -> Result<Vec<TranscribeLine>, String> {
    let mut guard = loaded.lock().unwrap_or_else(|e| e.into_inner());
    ensure_loaded(&mut guard, weights, use_gpu)?;

    let Some(resident) = guard.as_mut() else {
        return Err("Whisper model is not loaded".to_string());
    };

    let resampled_buf;
    let decode_audio: &[f32] = if (speed_scale - 1.0).abs() >= 0.01 {
        resampled_buf = resample_speed(audio, speed_scale);
        &resampled_buf
    } else {
        audio
    };

    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 8) as i32)
        .unwrap_or(4);

    // If language is Auto, detect once from the loudest 30s window and lock it for the entire song
    // so Whisper never switches between English/Japanese/Korean mid-track.
    let locked_lang: Option<String> = match language {
        Some(l) if !l.is_empty() => Some(l.to_string()),
        _ => detect_song_language(&mut resident.state, decode_audio, threads as usize),
    };

    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_n_threads(threads);
    params.set_no_context(true);
    params.set_temperature(0.0);
    // Keep strictly deterministic T=0.0: escalating temperature to 0.6-1.0 on sung/noisy audio
    // causes random multilingual token salad and 5x slower decoding.
    params.set_temperature_inc(0.0);
    if let Some(ctx_frames) = audio_context_for(decode_audio.len()) {
        params.set_audio_ctx(ctx_frames);
    }
    params.set_suppress_blank(true);
    params.set_suppress_nst(true);
    params.set_no_speech_thold(0.58);
    params.set_entropy_thold(2.2);
    params.set_logprob_thold(-1.0);
    params.set_print_progress(false);
    params.set_print_special(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_language(locked_lang.as_deref());

    let speech_dur = hooks
        .as_ref()
        .map(|h| h.speech_dur)
        .unwrap_or(std::time::Duration::from_secs(10));

    // Pin AbortCtx & SegmentCtx on the heap for the exact duration of state.full(); avoids
    // whisper-rs 0.16's broken abort trampoline and leaking set_segment_callback_safe_lossy.
    let mut abort_ctx: Option<Box<AbortCtx>> = None;
    let mut seg_ctx: Option<Box<SegmentCtx>> = None;

    if let Some(h) = hooks {
        let mut boxed_abort = Box::new(AbortCtx {
            job_seq: Arc::clone(&h.job_seq),
            job_id: h.job_id,
        });
        let mut boxed_seg = Box::new(SegmentCtx {
            app: h.app,
            offset_sec,
            speed_scale,
            total_sec: h.total_sec,
            backend: h.backend,
            speech_dur,
            locked_lang: locked_lang.clone(),
            last_norm: String::new(),
        });
        unsafe {
            params.set_abort_callback(Some(whisper_abort_cb));
            params.set_abort_callback_user_data(
                (&mut *boxed_abort as *mut AbortCtx).cast::<std::ffi::c_void>(),
            );
            params.set_new_segment_callback(Some(whisper_segment_cb));
            params.set_new_segment_callback_user_data(
                (&mut *boxed_seg as *mut SegmentCtx).cast::<std::ffi::c_void>(),
            );
        }
        abort_ctx = Some(boxed_abort);
        seg_ctx = Some(boxed_seg);
    }

    let full_res = resident.state.full(params, decode_audio);
    let was_aborted = abort_ctx.as_ref().map(|a| a.is_aborted()).unwrap_or(false);
    drop(seg_ctx);
    drop(abort_ctx);
    if let Err(err) = full_res {
        if was_aborted {
            return Err("Cancelled".to_string());
        }
        *guard = None;
        return Err(format!("Transcription failed: {err}"));
    }

    let mut out = Vec::new();
    for seg in resident.state.as_iter() {
        // Drop instrumental-only hallucinated segments where Whisper itself has high no_speech_prob
        if seg.no_speech_probability() > 0.65 {
            continue;
        }
        let Ok(raw) = seg.to_str_lossy() else {
            continue;
        };
        let text = clean_lyric_line(&raw);
        if text.is_empty() || has_script_mismatch(&text, locked_lang.as_deref()) {
            continue;
        }
        let t = ((offset_sec + (seg.start_timestamp() as f64 / 100.0) * speed_scale) * 100.0)
            .round()
            / 100.0;
        out.push(TranscribeLine { t, text });
    }
    Ok(dedupe_and_filter(out, speech_dur))
}

fn clean_lyric_line(raw: &str) -> String {
    let s = raw.trim();
    if s.is_empty() {
        return String::new();
    }
    if (s.starts_with('[') && s.ends_with(']')) || (s.starts_with('(') && s.ends_with(')')) {
        return String::new();
    }
    s.replace('♪', "").trim().to_string()
}

/// Remove phantom phrases and consecutive duplicate lines.
fn dedupe_and_filter(
    lines: Vec<TranscribeLine>,
    speech_dur: std::time::Duration,
) -> Vec<TranscribeLine> {
    let mut out: Vec<TranscribeLine> = Vec::with_capacity(lines.len());
    let mut last_norm = String::new();
    for line in lines {
        if speech::is_phantom_transcript(&line.text, speech_dur) {
            continue;
        }
        let norm = line.text.to_lowercase();
        if norm == last_norm {
            continue;
        }
        last_norm = norm;
        out.push(line);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_cross_script_hallucinations_only_for_latin_tracks() {
        assert!(has_script_mismatch("ドアに降っていていて", Some("en")));
        assert!(has_script_mismatch("하여튼,", Some("en")));
        assert!(!has_script_mismatch("But if you were to let me know", Some("en")));
        assert!(!has_script_mismatch("ドアに降っていていて", Some("ja")));
        assert!(!has_script_mismatch("하여튼,", Some("ko")));
        assert!(!has_script_mismatch("ドアに降っていていて", None));
    }

    #[test]
    fn live_clide_cuda_whisper_smoke_test() {
        let clide_model = PathBuf::from(std::env::var("APPDATA").unwrap_or_default())
            .join("com.staraep.clide")
            .join("models")
            .join("whisper-large-v3-turbo-q5")
            .join("ggml-large-v3-turbo-q5_0.bin");
        if !clide_model.exists() {
            println!("Skipping live test (no local turbo model)");
            return;
        }
        let use_gpu = cuda_runtime_available();
        println!(
            "Testing Large v3 Turbo Q5 on CUDA: use_gpu={use_gpu}, model={}",
            clide_model.display()
        );
        let loaded = Mutex::new(None);
        let audio: Vec<f32> = (0..(16_000 * 3))
            .map(|i| (i as f32 * 440.0 * std::f32::consts::TAU / 16_000.0).sin() * 0.05)
            .collect();
        let t0 = std::time::Instant::now();
        let res = run_whisper_streaming(&loaded, &clide_model, &audio, 0.0, 1.0, use_gpu, None, None);
        println!("Turbo cold load + decode: {} ms -> {:?}", t0.elapsed().as_millis(), res);
        assert!(res.is_ok(), "Run 1 failed: {res:?}");

        let t1 = std::time::Instant::now();
        let res2 = run_whisper_streaming(&loaded, &clide_model, &audio, 3.0, 1.0, use_gpu, Some("de"), None);
        println!("Turbo warm decode (de): {} ms -> {:?}", t1.elapsed().as_millis(), res2);
        assert!(res2.is_ok(), "Run 2 failed: {res2:?}");

        // Exercise BOTH our custom C abort callback (non-aborted + aborted) and segment callback directly
        {
            let mut guard = loaded.lock().unwrap();
            let resident = guard.as_mut().unwrap();
            let seq = Arc::new(AtomicU64::new(42));
            let mut abort_ok = Box::new(AbortCtx { job_seq: Arc::clone(&seq), job_id: 42 });
            let mut p = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
            p.set_no_context(true);
            p.set_print_progress(false);
            unsafe {
                p.set_abort_callback(Some(whisper_abort_cb));
                p.set_abort_callback_user_data((&mut *abort_ok as *mut AbortCtx).cast::<std::ffi::c_void>());
            }
            let seg_hits = Arc::new(AtomicU64::new(0));
            let seg_hits_cb = Arc::clone(&seg_hits);
            p.set_segment_callback_safe_lossy(move |_seg: whisper_rs::SegmentCallbackData| {
                seg_hits_cb.fetch_add(1, Ordering::SeqCst);
            });
            assert!(resident.state.full(p, &audio).is_ok(), "Non-aborted callback run must succeed");
            drop(abort_ok);

            // Now verify aborting actually stops cleanly
            let mut abort_yes = Box::new(AbortCtx { job_seq: Arc::clone(&seq), job_id: 99 });
            let mut p2 = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
            unsafe {
                p2.set_abort_callback(Some(whisper_abort_cb));
                p2.set_abort_callback_user_data((&mut *abort_yes as *mut AbortCtx).cast::<std::ffi::c_void>());
            }
            assert!(resident.state.full(p2, &audio).is_err(), "Aborted run should stop early");
            drop(abort_yes);
        }
    }
}
