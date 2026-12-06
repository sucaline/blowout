// 100% Native Rust offline Whisper transcription using HuggingFace Candle.
// Downloads openai/whisper-tiny or openai/whisper-base once into app_data/whisper-models,
// memory-maps safetensors for minimal RAM usage, and decodes timestamped lyrics natively.
use crate::whisper_vulkan::{has_vulkan_runtime, VulkanWhisperEngine};
use base64::Engine as _;
use candle_core::{DType, Device, IndexOp, Tensor};
use candle_nn::VarBuilder;
use candle_transformers::models::whisper::{self as m, audio, Config};
use futures_util::StreamExt;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Emitter};
use tokenizers::Tokenizer;
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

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

fn default_model() -> String {
    "tiny".to_string()
}
fn default_device() -> String {
    "auto".to_string()
}

#[derive(Debug, Serialize)]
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

struct LoadedModel {
    key: String,
    model: m::model::Whisper,
    config: Config,
    tokenizer: Tokenizer,
    mel_filters: Vec<f32>,
    device: Device,
    backend_label: String,
}

pub struct Transcriber {
    cache_dir: PathBuf,
    http: reqwest::Client,
    loaded: Mutex<Option<LoadedModel>>,
    vulkan: Arc<VulkanWhisperEngine>,
}

impl Transcriber {
    pub fn new(app_data_dir: PathBuf) -> Arc<Self> {
        let http = reqwest::Client::builder()
            .user_agent("BLOWOUT/2.0")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let cache_dir = app_data_dir.join("whisper-models");
        let vulkan = Arc::new(VulkanWhisperEngine::new(&cache_dir));
        Arc::new(Self {
            cache_dir,
            http,
            loaded: Mutex::new(None),
            vulkan,
        })
    }

    async fn download_if_missing(
        &self,
        repo: &str,
        file: &str,
        dest: &Path,
        app: &AppHandle,
    ) -> Result<(), String> {
        if dest.exists() && std::fs::metadata(dest).map(|m| m.len() > 100).unwrap_or(false) {
            return Ok(());
        }
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let url = format!("https://huggingface.co/{repo}/resolve/main/{file}");
        let res = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("Download failed ({file}): {e}"))?;
        if !res.status().is_success() {
            return Err(format!("HTTP {} downloading {file}", res.status()));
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
            if total > 0 && file.ends_with(".safetensors") {
                let pct = (got * 100 / total).min(100);
                if pct != last_pct && (pct % 3 == 0 || pct == 100) {
                    last_pct = pct;
                    let _ = app.emit(
                        "transcribe:progress",
                        json!({ "status": "progress", "file": file, "progress": pct }),
                    );
                }
            }
        }
        out.flush().await.map_err(|e| e.to_string())?;
        drop(out);
        tokio::fs::rename(&tmp, dest).await.map_err(|e| e.to_string())?;
        Ok(())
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

    async fn transcribe_inner(
        &self,
        app: &AppHandle,
        req: &TranscribeRequest,
    ) -> Result<TranscribeResponse, String> {
        let raw_bytes = base64::engine::general_purpose::STANDARD
            .decode(req.pcm.as_bytes())
            .map_err(|e| format!("Invalid PCM payload: {e}"))?;
        let mut pcm = Vec::with_capacity(raw_bytes.len() / 2);
        for pair in raw_bytes.chunks_exact(2) {
            let s = i16::from_le_bytes([pair[0], pair[1]]);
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

        let model_key = if req.model == "base" { "base" } else { "tiny" };
        let pref = req.device.to_lowercase();

        // Fast path: native Vulkan GPU (AMD / Intel / NVIDIA) via ggml-vulkan + whisper.dll
        let want_vulkan = match pref.as_str() {
            "vulkan" => true,
            "auto" => has_vulkan_runtime(),
            "cuda" => !cfg!(feature = "cuda") && has_vulkan_runtime(),
            _ => false,
        };
        if want_vulkan {
            match self
                .vulkan
                .transcribe(&self.http, app, pcm.clone(), model_key, req.offset_sec, true)
                .await
            {
                Ok((lines, backend)) => {
                    return Ok(TranscribeResponse {
                        lines,
                        model: model_key.to_string(),
                        backend,
                        error: None,
                    });
                }
                Err(err) if pref == "vulkan" => return Err(err),
                Err(_) => {
                    // Auto/CUDA fallback to built-in pure-Rust Candle engine below
                }
            }
        }

        let repo = if model_key == "base" {
            "openai/whisper-base"
        } else {
            "openai/whisper-tiny"
        };
        let dir = self.cache_dir.join(model_key);
        let cfg_path = dir.join("config.json");
        let tok_path = dir.join("tokenizer.json");
        let wgt_path = dir.join("model.safetensors");

        self.download_if_missing(repo, "config.json", &cfg_path, app).await?;
        self.download_if_missing(repo, "tokenizer.json", &tok_path, app).await?;
        self.download_if_missing(repo, "model.safetensors", &wgt_path, app).await?;

        let (device, backend_label) = pick_device(&req.device);
        let load_key = format!("{model_key}|{backend_label}");

        let mut guard = self.loaded.lock().await;
        if guard.as_ref().map(|m| m.key.as_str()) != Some(&load_key) {
            let cfg_text = std::fs::read_to_string(&cfg_path).map_err(|e| e.to_string())?;
            let config: Config = serde_json::from_str(&cfg_text).map_err(|e| e.to_string())?;
            let tokenizer = Tokenizer::from_file(&tok_path).map_err(|e| e.to_string())?;
            let vb = unsafe {
                VarBuilder::from_mmaped_safetensors(&[wgt_path], DType::F32, &device)
                    .map_err(|e| format!("Failed loading weights: {e}"))?
            };
            let model = m::model::Whisper::load(&vb, config.clone())
                .map_err(|e| format!("Failed initializing Whisper: {e}"))?;
            let mel_filters = build_mel_filters(config.num_mel_bins, m::N_FFT, 16000.0);
            *guard = Some(LoadedModel {
                key: load_key,
                model,
                config,
                tokenizer,
                mel_filters,
                device,
                backend_label: backend_label.clone(),
            });
        }

        let _ = app.emit(
            "transcribe:progress",
            json!({ "status": "transcribing", "backend": backend_label }),
        );

        let loaded = guard.as_mut().unwrap();
        let lines = run_whisper(loaded, &pcm, req.offset_sec, app)?;
        let backend = loaded.backend_label.clone();

        let _ = app.emit(
            "transcribe:progress",
            json!({ "status": "done", "progress": 100, "backend": backend }),
        );

        Ok(TranscribeResponse {
            lines,
            model: model_key.to_string(),
            backend,
            error: None,
        })
    }
}

fn pick_device(pref: &str) -> (Device, String) {
    if pref != "cpu" {
        if let Ok(cuda) = Device::new_cuda(0) {
            return (cuda, "GPU · CUDA".to_string());
        }
    }
    (Device::Cpu, "Native Rust CPU".to_string())
}

fn token_id(tok: &Tokenizer, name: &str) -> Result<u32, String> {
    tok.token_to_id(name)
        .ok_or_else(|| format!("Missing Whisper token {name}"))
}

fn clean_text(raw: &str) -> String {
    static NOISE_RE: OnceLock<Regex> = OnceLock::new();
    let re = NOISE_RE.get_or_init(|| {
        Regex::new(r"(?i)^(\[.*\]|\(.*\)|♪+|♫+|\.+|thank you\.?|thanks for watching!?|subscribe!?|you)$").unwrap()
    });
    let text = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.len() < 2 || re.is_match(&text) {
        String::new()
    } else {
        text
    }
}

fn run_whisper(
    loaded: &mut LoadedModel,
    pcm: &[f32],
    base_offset: f64,
    app: &AppHandle,
) -> Result<Vec<TranscribeLine>, String> {
    let sot = token_id(&loaded.tokenizer, m::SOT_TOKEN)?;
    let transcribe_tok = token_id(&loaded.tokenizer, m::TRANSCRIBE_TOKEN)?;
    let eot = token_id(&loaded.tokenizer, m::EOT_TOKEN)?;
    let no_ts = token_id(&loaded.tokenizer, m::NO_TIMESTAMPS_TOKEN)?;
    let ts_begin = no_ts + 1;
    let en_tok = loaded.tokenizer.token_to_id("<|en|>").unwrap_or(sot + 1);

    // Build full mel spectrogram once, then decode in 30-second (3000-frame) segments
    let mel = audio::pcm_to_mel(&loaded.config, pcm, &loaded.mel_filters);
    let n_mels = loaded.config.num_mel_bins;
    let total_frames = mel.len() / n_mels;
    if total_frames == 0 {
        return Ok(Vec::new());
    }

    let mut all_lines: Vec<TranscribeLine> = Vec::new();
    let mut frame_pos = 0usize;

    while frame_pos < total_frames {
        let seg_frames = (total_frames - frame_pos).min(m::N_FRAMES);
        let mut seg_mel = vec![0.0f32; n_mels * m::N_FRAMES];
        for b in 0..n_mels {
            let src_row = b * total_frames + frame_pos;
            let dst_row = b * m::N_FRAMES;
            seg_mel[dst_row..dst_row + seg_frames].copy_from_slice(&mel[src_row..src_row + seg_frames]);
        }

        let mel_tensor = Tensor::from_vec(seg_mel, (1, n_mels, m::N_FRAMES), &loaded.device)
            .map_err(|e| e.to_string())?;
        let audio_features = loaded
            .model
            .encoder
            .forward(&mel_tensor, true)
            .map_err(|e| e.to_string())?;

        // Fast O(N) KV-cached greedy decoding: pass prompt on i==0, then ONLY the newest token on i>0!
        let mut tokens: Vec<u32> = vec![sot, en_tok, transcribe_tok];
        let max_tokens = 180usize;
        for i in 0..max_tokens {
            let step_slice: &[u32] = if i == 0 {
                tokens.as_slice()
            } else {
                &tokens[tokens.len() - 1..]
            };
            let tok_tensor = Tensor::new(step_slice, &loaded.device)
                .and_then(|t| t.unsqueeze(0))
                .map_err(|e| e.to_string())?;
            let ys = loaded
                .model
                .decoder
                .forward(&tok_tensor, &audio_features, i == 0)
                .map_err(|e| e.to_string())?;
            let (_, seq_len, _) = ys.dims3().map_err(|e| e.to_string())?;
            let logits = loaded
                .model
                .decoder
                .final_linear(&ys.i((..1, seq_len - 1..)).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?
                .i(0)
                .and_then(|t| t.i(0))
                .map_err(|e| e.to_string())?;
            let logits_vec: Vec<f32> = logits.to_vec1().map_err(|e| e.to_string())?;

            let mut best_id = eot;
            let mut best_val = f32::NEG_INFINITY;
            for (idx, &v) in logits_vec.iter().enumerate() {
                if v > best_val {
                    best_val = v;
                    best_id = idx as u32;
                }
            }
            if best_id == eot {
                break;
            }
            if tokens.len() >= 6 && tokens[tokens.len() - 3..] == [best_id, best_id, best_id] {
                break;
            }
            tokens.push(best_id);
        }

        // Parse Whisper timestamp tokens into timed lines and emit immediately so lyrics appear right away!
        let seg_offset = base_offset + (frame_pos as f64 * m::HOP_LENGTH as f64 / 16000.0);
        let mut cur_start = seg_offset;
        let mut buf_tokens: Vec<u32> = Vec::new();
        let mut last_ts_frames = seg_frames;
        let mut seg_lines: Vec<TranscribeLine> = Vec::new();

        for &tok in &tokens[3..] {
            if tok >= ts_begin {
                let rel_sec = (tok - ts_begin) as f64 * 0.02;
                if !buf_tokens.is_empty() {
                    if let Ok(decoded) = loaded.tokenizer.decode(&buf_tokens, true) {
                        let text = clean_text(&decoded);
                        if !text.is_empty() {
                            let dup = all_lines.last().is_some_and(|l| {
                                l.text.eq_ignore_ascii_case(&text) && (cur_start - l.t).abs() < 2.0
                            });
                            if !dup {
                                let line = TranscribeLine { t: cur_start.max(0.0), text };
                                seg_lines.push(TranscribeLine { t: line.t, text: line.text.clone() });
                                all_lines.push(line);
                            }
                        }
                    }
                    buf_tokens.clear();
                    last_ts_frames = ((rel_sec * 16000.0) / m::HOP_LENGTH as f64).round() as usize;
                } else {
                    cur_start = seg_offset + rel_sec;
                }
            } else if tok < no_ts {
                buf_tokens.push(tok);
            }
        }

        if !buf_tokens.is_empty() {
            if let Ok(decoded) = loaded.tokenizer.decode(&buf_tokens, true) {
                let text = clean_text(&decoded);
                if !text.is_empty() {
                    let line = TranscribeLine { t: cur_start.max(0.0), text };
                    seg_lines.push(TranscribeLine { t: line.t, text: line.text.clone() });
                    all_lines.push(line);
                }
            }
        }

        if !seg_lines.is_empty() {
            let _ = app.emit("transcribe:progress", json!({ "status": "chunk", "lines": seg_lines }));
        }

        let advance = if last_ts_frames > 100 && last_ts_frames < seg_frames {
            last_ts_frames
        } else {
            seg_frames
        };
        frame_pos += advance.max(1);
    }

    Ok(all_lines)
}

// Slaney-normalized Whisper mel filterbank (matches OpenAI's mel_filters.npz, 80 x 201).
fn build_mel_filters(n_mels: usize, n_fft: usize, sr: f32) -> Vec<f32> {
    let n_freqs = n_fft / 2 + 1;
    let hz_to_mel = |f: f32| -> f32 {
        let f_sp = 200.0 / 3.0;
        let min_log_hz = 1000.0;
        let min_log_mel = min_log_hz / f_sp;
        let logstep = (6.4f32).ln() / 27.0;
        if f >= min_log_hz {
            min_log_mel + (f / min_log_hz).ln() / logstep
        } else {
            f / f_sp
        }
    };
    let mel_to_hz = |m: f32| -> f32 {
        let f_sp = 200.0 / 3.0;
        let min_log_hz = 1000.0;
        let min_log_mel = min_log_hz / f_sp;
        let logstep = (6.4f32).ln() / 27.0;
        if m >= min_log_mel {
            min_log_hz * (logstep * (m - min_log_mel)).exp()
        } else {
            f_sp * m
        }
    };

    let min_mel = hz_to_mel(0.0);
    let max_mel = hz_to_mel(sr / 2.0);
    let mut mel_pts = Vec::with_capacity(n_mels + 2);
    for i in 0..(n_mels + 2) {
        let m = min_mel + (max_mel - min_mel) * (i as f32 / (n_mels + 1) as f32);
        mel_pts.push(mel_to_hz(m));
    }

    let mut fft_freqs = Vec::with_capacity(n_freqs);
    for i in 0..n_freqs {
        fft_freqs.push((sr / 2.0) * (i as f32 / (n_freqs - 1) as f32));
    }

    let mut weights = vec![0.0f32; n_mels * n_freqs];
    for m in 0..n_mels {
        let f_left = mel_pts[m];
        let f_center = mel_pts[m + 1];
        let f_right = mel_pts[m + 2];
        let enorm = 2.0 / (f_right - f_left);
        for (k, &f) in fft_freqs.iter().enumerate() {
            let lower = (f - f_left) / (f_center - f_left);
            let upper = (f_right - f) / (f_right - f_center);
            weights[m * n_freqs + k] = lower.min(upper).max(0.0) * enorm;
        }
    }
    weights
}
