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
}

fn default_model() -> String {
    "base".to_string()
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

fn model_spec(id: &str) -> ModelSpec {
    match id {
        "tiny" | "tiny-q5" | "whisper-tiny-q5" => ModelSpec {
            id: "tiny",
            filename: "ggml-tiny-q5_1.bin",
            clide_subdir: "whisper-tiny-q5",
        },
        "turbo" | "turbo-q5" | "whisper-large-v3-turbo-q5" => ModelSpec {
            id: "turbo",
            filename: "ggml-large-v3-turbo-q5_0.bin",
            clide_subdir: "whisper-large-v3-turbo-q5",
        },
        _ => ModelSpec {
            id: "base",
            filename: "ggml-base.bin",
            clide_subdir: "whisper-base",
        },
    }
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
                Some(Vec::new())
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
    job_seq: AtomicU64,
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
            job_seq: AtomicU64::new(0),
        })
    }

    /// Reuse an already-downloaded Clide model if present on disk, otherwise download once.
    async fn resolve_model(&self, spec: &ModelSpec, app: &AppHandle) -> Result<PathBuf, String> {
        if let Ok(roaming) = std::env::var("APPDATA") {
            let clide_path = PathBuf::from(roaming)
                .join("com.staraep.clide")
                .join("models")
                .join(spec.clide_subdir)
                .join(spec.filename);
            if clide_path.exists()
                && std::fs::metadata(&clide_path)
                    .map(|m| m.len() > 1_000_000)
                    .unwrap_or(false)
            {
                return Ok(clide_path);
            }
        }

        let dir = self.cache_dir.join("ggml");
        let dest = dir.join(spec.filename);
        if dest.exists()
            && std::fs::metadata(&dest)
                .map(|m| m.len() > 1_000_000)
                .unwrap_or(false)
        {
            return Ok(dest);
        }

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

        let spec = model_spec(&req.model);
        let weights = self.resolve_model(&spec, app).await?;
        let (pcm, samples_i16) =
            yt_audio::fetch_youtube_pcm16k(&self.tools_dir, &self.http, app, &target).await?;

        if self.job_seq.load(Ordering::SeqCst) != job_id {
            return Err("Cancelled".to_string());
        }

        let pref = req.device.to_lowercase();
        let use_vulkan = pref == "vulkan" && has_vulkan_runtime();
        let has_cuda = cuda_runtime_available();
        let use_gpu = match pref.as_str() {
            "cpu" => false,
            "cuda" => {
                if !has_cuda {
                    return Err(
                        "CUDA 13 runtime DLLs were not found. Switch hardware to Auto or CPU."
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

        let total_sec = pcm.len() as f64 / 16_000.0;
        let first_chunk = 16_000 * 12;
        let step_chunk = 16_000 * 30;
        let mut all_lines: Vec<TranscribeLine> = Vec::new();
        let mut pos = 0usize;

        while pos < pcm.len() {
            if self.job_seq.load(Ordering::SeqCst) != job_id {
                return Err("Cancelled".to_string());
            }
            let step = if pos == 0 { first_chunk } else { step_chunk };
            let end = (pos + step).min(pcm.len());
            let offset_sec = pos as f64 / 16_000.0;
            let slice_f32 = pcm[pos..end].to_vec();
            let slice_i16 = &samples_i16[pos..end];
            pos = end;

            let stats = speech::analyze(slice_i16);
            if stats.has_speech() {
                let raw_lines = if use_vulkan {
                    let (lines, _) = self
                        .vulkan
                        .transcribe_with_weights(
                            &self.http,
                            app,
                            slice_f32,
                            &weights,
                            offset_sec,
                            true,
                        )
                        .await?;
                    lines
                } else {
                    let loaded = Arc::clone(&self.loaded);
                    let w = weights.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        run_whisper_clide(&loaded, &w, &slice_f32, offset_sec, use_gpu)
                    })
                    .await
                    .map_err(|e| format!("Transcription worker failed: {e}"))??
                };
                let filtered = filter_lines(raw_lines, stats.speech);
                if !filtered.is_empty() {
                    let _ = app.emit(
                        "transcribe:progress",
                        json!({
                            "status": "chunk",
                            "lines": filtered,
                            "doneSec": (pos as f64 / 16_000.0).min(total_sec),
                            "totalSec": total_sec,
                            "backend": backend_label
                        }),
                    );
                    all_lines.extend(filtered);
                } else {
                    let _ = app.emit(
                        "transcribe:progress",
                        json!({
                            "status": "chunk",
                            "lines": [],
                            "doneSec": (pos as f64 / 16_000.0).min(total_sec),
                            "totalSec": total_sec,
                            "backend": backend_label
                        }),
                    );
                }
            }
        }

        Ok(TranscribeResponse {
            lines: all_lines,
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

        // clide_stt silence gate: skip pure silence / dead air so Whisper never hallucinates
        let speech_stats = speech::analyze(&samples_i16);
        if !speech_stats.has_speech() {
            return Ok(TranscribeResponse {
                lines: Vec::new(),
                model: req.model.clone(),
                backend: if cuda_runtime_available() { "CUDA" } else { "CPU" }.to_string(),
                error: None,
            });
        }

        let spec = model_spec(&req.model);
        let weights = self.resolve_model(&spec, app).await?;
        let pref = req.device.to_lowercase();

        // Explicit Vulkan preference (for AMD/Intel GPUs)
        if pref == "vulkan" && has_vulkan_runtime() {
            match self
                .vulkan
                .transcribe_with_weights(&self.http, app, pcm.clone(), &weights, req.offset_sec, true)
                .await
            {
                Ok((lines, backend)) => {
                    let filtered = filter_lines(lines, speech_stats.speech);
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

        let has_cuda = cuda_runtime_available();
        let use_gpu = match pref.as_str() {
            "cpu" => false,
            "cuda" => {
                if !has_cuda {
                    return Err(
                        "CUDA 13 runtime DLLs were not found. Switch hardware to Auto or CPU."
                            .to_string(),
                    );
                }
                true
            }
            _ => has_cuda, // auto: native clide_stt CUDA 13 first, then whisper.cpp CPU
        };

        // In auto mode on non-NVIDIA machines (no CUDA), try Vulkan only if explicitly requested;
        // otherwise whisper-rs native CPU with Q5 quantized models + clide_stt params is fast & crash-proof.
        let _ = app.emit("transcribe:progress", json!({ "status": "transcribing" }));

        let loaded = Arc::clone(&self.loaded);
        let offset_sec = req.offset_sec;
        let speech_dur = speech_stats.speech;
        let lines = tauri::async_runtime::spawn_blocking(move || {
            run_whisper_clide(&loaded, &weights, &pcm, offset_sec, use_gpu)
        })
        .await
        .map_err(|e| format!("Transcription worker failed: {e}"))??;

        let filtered = filter_lines(lines, speech_dur);
        Ok(TranscribeResponse {
            lines: filtered,
            model: spec.id.to_string(),
            backend: if use_gpu { "CUDA" } else { "CPU" }.to_string(),
            error: None,
        })
    }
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

    // Drop old model before loading a new one so VRAM/RAM never spikes
    *guard = None;

    let mut cparams = WhisperContextParameters::default();
    cparams.use_gpu(use_gpu);
    // clide_stt critical fix: flash_attn=false prevents hangs & corrupted decoding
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

/// Core inference adapted directly from sucaline/clide_stt's `providers/local/whisper.rs`.
fn run_whisper_clide(
    loaded: &Mutex<Option<ResidentWhisper>>,
    weights: &Path,
    audio: &[f32],
    offset_sec: f64,
    use_gpu: bool,
) -> Result<Vec<TranscribeLine>, String> {
    let mut guard = loaded.lock().unwrap_or_else(|e| e.into_inner());
    ensure_loaded(&mut guard, weights, use_gpu)?;

    let Some(resident) = guard.as_mut() else {
        return Err("Whisper model is not loaded".to_string());
    };

    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 8) as i32)
        .unwrap_or(4);
    params.set_n_threads(threads);
    params.set_no_context(true);
    params.set_temperature(0.0);
    params.set_temperature_inc(0.0);
    if let Some(ctx_frames) = audio_context_for(audio.len()) {
        params.set_audio_ctx(ctx_frames);
    }
    params.set_suppress_blank(true);
    // Higher no_speech_thold (0.85) so heavily slowed/reverb music vocals aren't dropped
    params.set_no_speech_thold(0.85);
    params.set_print_progress(false);
    params.set_print_special(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_language(None);

    if let Err(err) = resident.state.full(params, audio) {
        *guard = None;
        return Err(format!("Transcription failed: {err}"));
    }

    let mut out = Vec::new();
    for seg in resident.state.as_iter() {
        let Ok(raw) = seg.to_str_lossy() else {
            continue;
        };
        let text = clean_lyric_line(&raw);
        if text.is_empty() {
            continue;
        }
        let t = ((offset_sec + seg.start_timestamp() as f64 / 100.0) * 100.0).round() / 100.0;
        out.push(TranscribeLine { t, text });
    }
    Ok(out)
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

fn filter_lines(lines: Vec<TranscribeLine>, speech_dur: std::time::Duration) -> Vec<TranscribeLine> {
    lines
        .into_iter()
        .filter(|line| !speech::is_phantom_transcript(&line.text, speech_dur))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_clide_cuda_whisper_smoke_test() {
        let clide_model = PathBuf::from(std::env::var("APPDATA").unwrap_or_default())
            .join("com.staraep.clide")
            .join("models")
            .join("whisper-base")
            .join("ggml-base.bin");
        if !clide_model.exists() {
            println!("Skipping live test (no local ggml-base.bin)");
            return;
        }
        let use_gpu = cuda_runtime_available();
        println!("Testing clide_stt Whisper engine: use_gpu={use_gpu}, model={}", clide_model.display());
        let loaded = Mutex::new(None);
        // 3 seconds of quiet sine wave
        let audio: Vec<f32> = (0..(16_000 * 3))
            .map(|i| (i as f32 * 440.0 * std::f32::consts::TAU / 16_000.0).sin() * 0.05)
            .collect();
        let t0 = std::time::Instant::now();
        let res = run_whisper_clide(&loaded, &clide_model, &audio, 0.0, use_gpu);
        println!("Run 1 (cold load + decode): {} ms -> {:?}", t0.elapsed().as_millis(), res);
        assert!(res.is_ok(), "Run 1 failed: {res:?}");

        let t1 = std::time::Instant::now();
        let res2 = run_whisper_clide(&loaded, &clide_model, &audio, 3.0, use_gpu);
        println!("Run 2 (warm resident decode): {} ms -> {:?}", t1.elapsed().as_millis(), res2);
        assert!(res2.is_ok(), "Run 2 failed: {res2:?}");
    }
}
