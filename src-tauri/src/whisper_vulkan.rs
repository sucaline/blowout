// Native in-process Vulkan GPU Whisper engine (AMD / Intel / NVIDIA) via ggml-vulkan + whisper.dll.
// Downloads the MIT-licensed Whisper.net.Runtime.Vulkan Windows x64 DLLs and GGML model once on first use,
// keeps the installer ~2.5 MB, and streams decoded lyric lines in real time via new_segment_callback.
use crate::transcribe::TranscribeLine;
use futures_util::StreamExt;
use libloading::Library;
use serde_json::json;
use std::ffi::{c_char, c_float, c_int, c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

const NUPKG_VERSION: &str = "1.9.2-preview1";
const NUPKG_URL: &str = "https://api.nuget.org/v3-flatcontainer/whisper.net.runtime.vulkan/1.9.2-preview1/whisper.net.runtime.vulkan.1.9.2-preview1.nupkg";

const REQUIRED_DLLS: &[&str] = &[
    "ggml-base-whisper.dll",
    "ggml-whisper.dll",
    "ggml-cpu-whisper.dll",
    "ggml-vulkan-whisper.dll",
    "whisper.dll",
];

// Exact C ABI structs matching whisper.cpp commit d1be6fde11ac6e0407606b4e42fe72d34add8037
// (used by Whisper.net.Runtime.Vulkan 1.9.2-preview1).
#[repr(C)]
#[derive(Copy, Clone)]
struct WhisperAheads {
    n_heads: usize,
    heads: *const c_void,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct WhisperContextParams {
    use_gpu: bool,
    flash_attn: bool,
    gpu_device: c_int,
    dtw_token_timestamps: bool,
    dtw_aheads_preset: c_int,
    dtw_n_top: c_int,
    dtw_aheads: WhisperAheads,
    dtw_mem_size: usize,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct WhisperVadParams {
    threshold: c_float,
    min_speech_duration_ms: c_int,
    min_silence_duration_ms: c_int,
    max_speech_duration_s: c_float,
    speech_pad_ms: c_int,
    samples_overlap: c_float,
}

type NewSegmentCallback =
    unsafe extern "C" fn(ctx: *mut c_void, state: *mut c_void, n_new: c_int, user_data: *mut c_void);

#[repr(C)]
#[derive(Copy, Clone)]
struct WhisperFullParams {
    strategy: c_int,
    n_threads: c_int,
    n_max_text_ctx: c_int,
    offset_ms: c_int,
    duration_ms: c_int,

    translate: bool,
    no_context: bool,
    no_timestamps: bool,
    single_segment: bool,
    print_special: bool,
    print_progress: bool,
    print_realtime: bool,
    print_timestamps: bool,

    token_timestamps: bool,
    thold_pt: c_float,
    thold_ptsum: c_float,
    max_len: c_int,
    split_on_word: bool,
    max_tokens: c_int,

    debug_mode: bool,
    audio_ctx: c_int,

    tdrz_enable: bool,

    suppress_regex: *const c_char,
    initial_prompt: *const c_char,
    carry_initial_prompt: bool,
    prompt_tokens: *const i32,
    prompt_n_tokens: c_int,

    language: *const c_char,
    detect_language: bool,

    suppress_blank: bool,
    suppress_nst: bool,

    temperature: c_float,
    max_initial_ts: c_float,
    length_penalty: c_float,

    temperature_inc: c_float,
    entropy_thold: c_float,
    logprob_thold: c_float,
    no_speech_thold: c_float,

    greedy_best_of: c_int,
    beam_size: c_int,
    beam_patience: c_float,

    new_segment_callback: Option<NewSegmentCallback>,
    new_segment_callback_user_data: *mut c_void,

    progress_callback: *const c_void,
    progress_callback_user_data: *mut c_void,

    encoder_begin_callback: *const c_void,
    encoder_begin_callback_user_data: *mut c_void,

    abort_callback: *const c_void,
    abort_callback_user_data: *mut c_void,

    logits_filter_callback: *const c_void,
    logits_filter_callback_user_data: *mut c_void,

    grammar_rules: *const c_void,
    n_grammar_rules: usize,
    i_start_rule: usize,
    grammar_penalty: c_float,

    vad: bool,
    vad_model_path: *const c_char,
    vad_params: WhisperVadParams,
}

type FnContextDefaultParamsByRef = unsafe extern "C" fn() -> *mut WhisperContextParams;
type FnFreeContextParams = unsafe extern "C" fn(*mut WhisperContextParams);
type FnInitFromFileWithParams =
    unsafe extern "C" fn(*const c_char, WhisperContextParams) -> *mut c_void;
type FnFree = unsafe extern "C" fn(*mut c_void);
type FnFullDefaultParamsByRef = unsafe extern "C" fn(c_int) -> *mut WhisperFullParams;
type FnFreeParams = unsafe extern "C" fn(*mut WhisperFullParams);
type FnFull = unsafe extern "C" fn(*mut c_void, WhisperFullParams, *const c_float, c_int) -> c_int;
type FnFullNSegments = unsafe extern "C" fn(*mut c_void) -> c_int;
type FnFullGetSegmentT0 = unsafe extern "C" fn(*mut c_void, c_int) -> i64;
type FnFullGetSegmentText = unsafe extern "C" fn(*mut c_void, c_int) -> *const c_char;
type FnGgmlLoadAllFromPath = unsafe extern "C" fn(*const c_char);
type FnGgmlBackendRegByName = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type FnLogSet = unsafe extern "C" fn(*const c_void, *mut c_void);

struct LoadedLibs {
    // Keep dependency DLLs alive in memory for the lifetime of whisper.dll
    _deps: Vec<Library>,
    whisper: Library,
    vulkan_ready: bool,
}

struct CachedContext {
    key: String,
    ctx: *mut c_void,
}

// Safety: CachedContext is only accessed under the Mutex inside VulkanWhisperEngine.
unsafe impl Send for CachedContext {}

pub struct VulkanWhisperEngine {
    runtime_dir: PathBuf,
    models_dir: PathBuf,
    libs: Mutex<Option<LoadedLibs>>,
    ctx: Mutex<Option<CachedContext>>,
}

struct StreamState {
    app: AppHandle,
    offset_sec: f64,
    fn_n_segments: FnFullNSegments,
    fn_t0: FnFullGetSegmentT0,
    fn_text: FnFullGetSegmentText,
}

unsafe extern "C" fn silent_log_cb(_level: c_int, _text: *const c_char, _user: *mut c_void) {}

unsafe extern "C" fn on_new_segment(
    ctx: *mut c_void,
    _state: *mut c_void,
    n_new: c_int,
    user_data: *mut c_void,
) {
    if user_data.is_null() || n_new <= 0 {
        return;
    }
    let st = &*(user_data as *const StreamState);
    let total = (st.fn_n_segments)(ctx);
    let start = (total - n_new).max(0);
    let mut batch = Vec::new();
    for i in start..total {
        let t0_cs = (st.fn_t0)(ctx, i);
        let ptr = (st.fn_text)(ctx, i);
        if ptr.is_null() {
            continue;
        }
        let raw = CStr::from_ptr(ptr).to_string_lossy();
        let text = clean_segment_text(&raw);
        if text.is_empty() {
            continue;
        }
        let t = ((st.offset_sec + t0_cs as f64 / 100.0) * 100.0).round() / 100.0;
        batch.push(TranscribeLine { t, text });
    }
    if !batch.is_empty() {
        let _ = st.app.emit(
            "transcribe:progress",
            json!({ "status": "chunk", "lines": batch }),
        );
    }
}

pub fn has_vulkan_runtime() -> bool {
    #[cfg(target_os = "windows")]
    {
        let sys = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        sys.join("System32").join("vulkan-1.dll").exists()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

impl VulkanWhisperEngine {
    pub fn new(cache_root: &Path) -> Self {
        Self {
            runtime_dir: cache_root.join(format!("vulkan-{NUPKG_VERSION}")),
            models_dir: cache_root.join("ggml"),
            libs: Mutex::new(None),
            ctx: Mutex::new(None),
        }
    }

    fn runtime_installed(&self) -> bool {
        REQUIRED_DLLS.iter().all(|name| {
            let p = self.runtime_dir.join(name);
            p.exists() && std::fs::metadata(&p).map(|m| m.len() > 10_000).unwrap_or(false)
        })
    }

    async fn ensure_runtime(&self, http: &reqwest::Client, app: &AppHandle) -> Result<(), String> {
        if self.runtime_installed() {
            return Ok(());
        }
        std::fs::create_dir_all(&self.runtime_dir).map_err(|e| e.to_string())?;
        let tmp_pkg = self.runtime_dir.join("runtime.nupkg.part");

        let res = http
            .get(NUPKG_URL)
            .send()
            .await
            .map_err(|e| format!("Failed downloading Vulkan runtime: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("HTTP {} downloading Vulkan runtime", res.status()));
        }
        let total = res.content_length().unwrap_or(0);
        let mut out = tokio::fs::File::create(&tmp_pkg)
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
                if pct != last_pct && (pct % 4 == 0 || pct == 100) {
                    last_pct = pct;
                    let _ = app.emit(
                        "transcribe:progress",
                        json!({
                            "status": "progress",
                            "label": "Downloading Vulkan GPU runtime",
                            "progress": pct
                        }),
                    );
                }
            }
        }
        out.flush().await.map_err(|e| e.to_string())?;
        drop(out);

        let runtime_dir = self.runtime_dir.clone();
        let pkg_path = tmp_pkg.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let file = std::fs::File::open(&pkg_path).map_err(|e| e.to_string())?;
            let mut archive =
                zip::ZipArchive::new(file).map_err(|e| format!("Invalid Vulkan package: {e}"))?;
            for i in 0..archive.len() {
                let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
                let name = entry.name().to_string();
                if let Some(leaf) = name.strip_prefix("build/win-x64/") {
                    if REQUIRED_DLLS.contains(&leaf) {
                        let dest = runtime_dir.join(leaf);
                        let mut dst_file =
                            std::fs::File::create(&dest).map_err(|e| e.to_string())?;
                        std::io::copy(&mut entry, &mut dst_file).map_err(|e| e.to_string())?;
                    }
                }
            }
            let _ = std::fs::remove_file(&pkg_path);
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;

        if !self.runtime_installed() {
            return Err("Vulkan runtime extraction was incomplete.".to_string());
        }
        Ok(())
    }

    async fn ensure_model(
        &self,
        http: &reqwest::Client,
        model_key: &str,
        app: &AppHandle,
    ) -> Result<PathBuf, String> {
        let filename = if model_key == "base" {
            "ggml-base.bin"
        } else {
            "ggml-tiny.bin"
        };
        let dest = self.models_dir.join(filename);
        if dest.exists() && std::fs::metadata(&dest).map(|m| m.len() > 1_000_000).unwrap_or(false) {
            return Ok(dest);
        }
        std::fs::create_dir_all(&self.models_dir).map_err(|e| e.to_string())?;
        let url = format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{filename}");
        let res = http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("Failed downloading {filename}: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("HTTP {} downloading {filename}", res.status()));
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
                            "file": filename,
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

    fn load_libraries(&self) -> Result<(), String> {
        let mut guard = self.libs.lock().map_err(|e| e.to_string())?;
        if guard.is_some() {
            return Ok(());
        }
        let dir = &self.runtime_dir;

        #[cfg(target_os = "windows")]
        fn load_from_dir(path: &Path) -> Result<Library, libloading::Error> {
            // LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR (0x100) | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS (0x1000)
            const FLAGS: u32 = 0x0000_0100 | 0x0000_1000;
            unsafe { libloading::os::windows::Library::load_with_flags(path, FLAGS).map(Library::from) }
        }
        #[cfg(not(target_os = "windows"))]
        fn load_from_dir(path: &Path) -> Result<Library, libloading::Error> {
            unsafe { Library::new(path) }
        }

        unsafe {
            // Load in dependency order with DLL_LOAD_DIR so Windows resolves sibling DLLs cleanly
            let base = load_from_dir(&dir.join("ggml-base-whisper.dll"))
                .map_err(|e| format!("Failed loading ggml-base-whisper.dll: {e}"))?;
            let ggml = load_from_dir(&dir.join("ggml-whisper.dll"))
                .map_err(|e| format!("Failed loading ggml-whisper.dll: {e}"))?;
            let cpu = load_from_dir(&dir.join("ggml-cpu-whisper.dll"))
                .map_err(|e| format!("Failed loading ggml-cpu-whisper.dll: {e}"))?;
            let vk = load_from_dir(&dir.join("ggml-vulkan-whisper.dll"))
                .map_err(|e| format!("Failed loading ggml-vulkan-whisper.dll: {e}"))?;
            let whisper = load_from_dir(&dir.join("whisper.dll"))
                .map_err(|e| format!("Failed loading whisper.dll: {e}"))?;

            // Silence noisy whisper.cpp stderr logs
            if let Ok(log_set) = whisper.get::<FnLogSet>(b"whisper_log_set\0") {
                log_set(silent_log_cb as *const c_void, std::ptr::null_mut());
            }

            // Register all ggml backends (including Vulkan) from our runtime directory
            let load_all: libloading::Symbol<FnGgmlLoadAllFromPath> = ggml
                .get(b"ggml_backend_load_all_from_path\0")
                .map_err(|e| format!("Missing ggml_backend_load_all_from_path: {e}"))?;
            let dir_c = CString::new(dir.to_string_lossy().as_ref()).map_err(|e| e.to_string())?;
            load_all(dir_c.as_ptr());

            let vulkan_ready = ggml
                .get::<FnGgmlBackendRegByName>(b"ggml_backend_reg_by_name\0")
                .map(|f| {
                    let vk_name = CString::new("Vulkan").unwrap();
                    !f(vk_name.as_ptr()).is_null()
                })
                .unwrap_or(false);

            *guard = Some(LoadedLibs {
                _deps: vec![base, ggml, cpu, vk],
                whisper,
                vulkan_ready,
            });
        }
        Ok(())
    }

    pub async fn transcribe(
        self: &Arc<Self>,
        http: &reqwest::Client,
        app: &AppHandle,
        pcm: Vec<f32>,
        model_key: &str,
        offset_sec: f64,
        use_gpu: bool,
    ) -> Result<(Vec<TranscribeLine>, String), String> {
        self.ensure_runtime(http, app).await?;
        let model_path = self.ensure_model(http, model_key, app).await?;

        let _ = app.emit("transcribe:progress", json!({ "status": "transcribing" }));

        let this = Arc::clone(self);
        let app_clone = app.clone();
        let model_owned = model_key.to_string();
        tokio::task::spawn_blocking(move || {
            this.run_blocking(&app_clone, &pcm, &model_owned, &model_path, offset_sec, use_gpu)
        })
        .await
        .map_err(|e| format!("Vulkan worker failed: {e}"))?
    }

    fn run_blocking(
        &self,
        app: &AppHandle,
        pcm: &[f32],
        model_key: &str,
        model_path: &Path,
        offset_sec: f64,
        use_gpu: bool,
    ) -> Result<(Vec<TranscribeLine>, String), String> {
        self.load_libraries()?;

        let libs_guard = self.libs.lock().map_err(|e| e.to_string())?;
        let libs = libs_guard.as_ref().ok_or("Vulkan Whisper not loaded")?;
        let actual_gpu = use_gpu && libs.vulkan_ready;
        let backend_label = if actual_gpu { "Vulkan" } else { "CPU" }.to_string();
        let ctx_key = format!("{model_key}|{actual_gpu}");

        unsafe {
            let fn_ctx_def: libloading::Symbol<FnContextDefaultParamsByRef> = libs
                .whisper
                .get(b"whisper_context_default_params_by_ref\0")
                .map_err(|e| e.to_string())?;
            let fn_free_ctx_params: libloading::Symbol<FnFreeContextParams> = libs
                .whisper
                .get(b"whisper_free_context_params\0")
                .map_err(|e| e.to_string())?;
            let fn_init: libloading::Symbol<FnInitFromFileWithParams> = libs
                .whisper
                .get(b"whisper_init_from_file_with_params\0")
                .map_err(|e| e.to_string())?;
            let fn_free: libloading::Symbol<FnFree> = libs
                .whisper
                .get(b"whisper_free\0")
                .map_err(|e| e.to_string())?;
            let fn_full_def: libloading::Symbol<FnFullDefaultParamsByRef> = libs
                .whisper
                .get(b"whisper_full_default_params_by_ref\0")
                .map_err(|e| e.to_string())?;
            let fn_free_params: libloading::Symbol<FnFreeParams> = libs
                .whisper
                .get(b"whisper_free_params\0")
                .map_err(|e| e.to_string())?;
            let fn_full: libloading::Symbol<FnFull> = libs
                .whisper
                .get(b"whisper_full\0")
                .map_err(|e| e.to_string())?;
            let fn_n_seg: libloading::Symbol<FnFullNSegments> = libs
                .whisper
                .get(b"whisper_full_n_segments\0")
                .map_err(|e| e.to_string())?;
            let fn_t0: libloading::Symbol<FnFullGetSegmentT0> = libs
                .whisper
                .get(b"whisper_full_get_segment_t0\0")
                .map_err(|e| e.to_string())?;
            let fn_text: libloading::Symbol<FnFullGetSegmentText> = libs
                .whisper
                .get(b"whisper_full_get_segment_text\0")
                .map_err(|e| e.to_string())?;

            let mut ctx_guard = self.ctx.lock().map_err(|e| e.to_string())?;
            if ctx_guard.as_ref().map(|c| c.key.as_str()) != Some(&ctx_key) {
                if let Some(old) = ctx_guard.take() {
                    fn_free(old.ctx);
                }
                let cparams_ptr = fn_ctx_def();
                if cparams_ptr.is_null() {
                    return Err("whisper_context_default_params_by_ref returned null".to_string());
                }
                let mut cparams = *cparams_ptr;
                fn_free_ctx_params(cparams_ptr);
                cparams.use_gpu = actual_gpu;
                cparams.flash_attn = actual_gpu;
                cparams.gpu_device = 0;

                let path_c =
                    CString::new(model_path.to_string_lossy().as_ref()).map_err(|e| e.to_string())?;
                let ctx_ptr = fn_init(path_c.as_ptr(), cparams);
                if ctx_ptr.is_null() {
                    return Err("Failed initializing Vulkan Whisper model".to_string());
                }
                *ctx_guard = Some(CachedContext {
                    key: ctx_key,
                    ctx: ctx_ptr,
                });
            }

            let ctx_ptr = ctx_guard.as_ref().unwrap().ctx;
            let fparams_ptr = fn_full_def(0); // WHISPER_SAMPLING_GREEDY
            if fparams_ptr.is_null() {
                return Err("whisper_full_default_params_by_ref returned null".to_string());
            }
            let mut fparams = *fparams_ptr;
            fn_free_params(fparams_ptr);

            // Sanity-check ABI alignment against the final struct field before calling into DLL
            if !(fparams.vad_params.threshold > 0.0 && fparams.vad_params.threshold <= 1.0) {
                return Err("Whisper ABI mismatch detected; falling back to Rust engine".to_string());
            }

            let threads = std::thread::available_parallelism()
                .map(|n| n.get().clamp(2, 8) as c_int)
                .unwrap_or(4);
            fparams.n_threads = threads;
            fparams.translate = false;
            fparams.no_context = true;
            fparams.no_timestamps = false;
            fparams.print_special = false;
            fparams.print_progress = false;
            fparams.print_realtime = false;
            fparams.print_timestamps = false;
            fparams.suppress_blank = true;
            fparams.suppress_nst = true;
            fparams.language = std::ptr::null(); // auto-detect language

            let mut stream_state = StreamState {
                app: app.clone(),
                offset_sec,
                fn_n_segments: *fn_n_seg,
                fn_t0: *fn_t0,
                fn_text: *fn_text,
            };
            fparams.new_segment_callback = Some(on_new_segment);
            fparams.new_segment_callback_user_data =
                (&mut stream_state as *mut StreamState) as *mut c_void;

            let rc = fn_full(ctx_ptr, fparams, pcm.as_ptr(), pcm.len() as c_int);
            if rc != 0 {
                return Err(format!("Vulkan Whisper decode returned error code {rc}"));
            }

            let total = fn_n_seg(ctx_ptr);
            let mut lines = Vec::new();
            for i in 0..total {
                let t0_cs = fn_t0(ctx_ptr, i);
                let ptr = fn_text(ctx_ptr, i);
                if ptr.is_null() {
                    continue;
                }
                let raw = CStr::from_ptr(ptr).to_string_lossy();
                let text = clean_segment_text(&raw);
                if text.is_empty() {
                    continue;
                }
                let t = ((offset_sec + t0_cs as f64 / 100.0) * 100.0).round() / 100.0;
                lines.push(TranscribeLine { t, text });
            }

            Ok((lines, backend_label))
        }
    }
}

fn clean_segment_text(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    // Strip bracketed sound tags like [MUSIC], (Music), ♪
    if (s.starts_with('[') && s.ends_with(']')) || (s.starts_with('(') && s.ends_with(')')) {
        return String::new();
    }
    s = s.replace('♪', "").trim().to_string();
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_vulkan_dll_abi_and_registration() {
        let dir = PathBuf::from(std::env::var("TEMP").unwrap()).join("wv-inspect");
        if !dir.join("whisper.dll").exists() {
            return;
        }
        let engine = VulkanWhisperEngine {
            runtime_dir: dir,
            models_dir: PathBuf::new(),
            libs: Mutex::new(None),
            ctx: Mutex::new(None),
        };
        engine.load_libraries().expect("load_libraries failed");
        let guard = engine.libs.lock().unwrap();
        let libs = guard.as_ref().unwrap();
        assert!(libs.vulkan_ready, "Vulkan backend did not register!");

        unsafe {
            let fn_full_def: libloading::Symbol<FnFullDefaultParamsByRef> = libs
                .whisper
                .get(b"whisper_full_default_params_by_ref\0")
                .unwrap();
            let fn_free_params: libloading::Symbol<FnFreeParams> = libs
                .whisper
                .get(b"whisper_free_params\0")
                .unwrap();
            let ptr = fn_full_def(0);
            assert!(!ptr.is_null());
            let p = *ptr;
            fn_free_params(ptr);
            assert!(p.greedy_best_of >= 1, "greedy_best_of={}", p.greedy_best_of);
            assert_eq!(p.beam_size, -1, "expected beam_size=-1 in greedy mode");
            assert!(!p.vad, "expected vad=false");
            println!(
                "Vulkan OK! threads={}, greedy_best_of={}, beam_size={}, vad_threshold={}",
                p.n_threads, p.greedy_best_of, p.beam_size, p.vad_params.threshold
            );
            assert!(
                (p.vad_params.threshold - 0.5).abs() < 0.05,
                "ABI offset mismatch: vad_params.threshold={}",
                p.vad_params.threshold
            );
        }
    }
}
