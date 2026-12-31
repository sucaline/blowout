mod discord;
mod dsp;
mod hct;
mod innertube;
mod link;
#[cfg(target_os = "linux")]
mod linux;
mod lyrics;
mod speech;
mod transcribe;
mod whisper_vulkan;
mod yt_audio;

use discord::{DiscordConfig, DiscordRpc, Presence};
use link::LinkHub;
use lyrics::{LyricsResult, LyricsService, TrackQuery, TranslateResult};
use rand::Rng;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{
    Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewBuilder, WebviewUrl,
    WindowBuilder,
};
use transcribe::{TranscribeRequest, TranscribeResponse, TranscribeUrlRequest, Transcriber};

const GUEST_TEMPLATE: &str = include_str!("guest.js");

/// Shared Chromium flags for both the UI and player WebView2 instances.
/// Using the exact same `data_directory` AND `additional_browser_args` lets WebView2 host both
/// webviews inside a SINGLE browser + GPU + utility process tree (saving ~350–400 MB RAM) while
/// still keeping background audio active and Google/YTM logins persistent across reinstalls.
const SHARED_BROWSER_ARGS: &str = "\
--autoplay-policy=no-user-gesture-required \
--disable-background-timer-throttling \
--disable-renderer-backgrounding \
--disable-backgrounding-occluded-windows \
--in-process-gpu \
--enable-low-end-device-mode \
--num-raster-threads=1 \
--disable-gpu-memory-buffer-video-frames \
--disable-gpu-shader-disk-cache \
--disable-zero-copy \
--disable-extensions \
--disable-component-update \
--disable-background-networking \
--disable-sync \
--disable-translate \
--disable-domain-reliability \
--disable-breakpad \
--disable-crash-reporter \
--enable-aggressive-domstorage-flushing \
--renderer-process-limit=1 \
--disk-cache-size=8388608 \
--media-cache-size=8388608 \
--js-flags=--max-old-space-size=128,--optimize-for-size \
--disable-features=msEdgeSidebarV2,msHub,Translate,OptimizationHints,MediaRouter,CalculateNativeWinOcclusion,BackForwardCache";

/// guest.js with this launch's token and, on Linux, the WebKitGTK audio fixes filled in.
fn guest_script(token: &str, adblock: bool) -> String {
    let script = GUEST_TEMPLATE.replace("__BLOWOUT_TOKEN__", token);
    #[cfg(target_os = "linux")]
    let script = {
        let worklet = Value::from(include_str!("../../ui/pitch-worklet.js"));
        script.replace(
            "null /*__BLOWOUT_WEBKIT_AUDIO__*/",
            &format!(
                "(() => {{\n{}\nreturn makeWebkitAudio(URL.createObjectURL(new Blob([{worklet}], {{ type: 'text/javascript' }})));\n}})()",
                include_str!("../../ui/webkit-audio.js"),
            ),
        )
    };
    if adblock {
        adblock_script() + &script
    } else {
        script
    }
}

/// uBlock Origin Lite's own page script and hiding rules, for YouTube only. WebKitGTK cannot install
/// browser extensions, and this works the same in WebView2. See adblock/README.md.
fn adblock_script() -> String {
    #[cfg(target_os = "windows")]
    let ubol = include_str!("../adblock/ubol-chromium.js");
    #[cfg(not(target_os = "windows"))]
    let ubol = include_str!("../adblock/ubol-webkit.js");
    let css = Value::from(include_str!("../adblock/youtube.css"));
    format!(
        "if (/(^|\\.)youtube\\.com$/.test(location.hostname)) {{\n\
           try {{ const s = new CSSStyleSheet(); s.replaceSync({css}); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; }} catch {{}}\n\
           {ubol}\n}}\n"
    )
}

struct AppState {
    hub: Arc<LinkHub>,
    lyrics: Arc<LyricsService>,
    discord: Arc<DiscordRpc>,
    transcriber: Arc<Transcriber>,
    player_lock: tokio::sync::Mutex<()>,
    last_player_bounds: Mutex<Option<Bounds>>,
    adblock: AtomicBool,
    opened: Mutex<Option<Opened>>,
}

/// Something the desktop asked us to open: a file from the file manager, or a link.
enum Opened {
    File(PathBuf),
    Link(String),
}

impl Opened {
    fn from_args(args: &[String], cwd: &std::path::Path) -> Option<Self> {
        let arg = args.iter().skip(1).find(|a| !a.starts_with('-'))?;
        if arg.starts_with("https://") || arg.starts_with("http://") {
            return Some(Self::Link(arg.clone()));
        }
        let path = match arg.parse::<tauri::Url>() {
            Ok(url) if url.scheme() == "file" => url.to_file_path().ok()?,
            _ => cwd.join(arg),
        };
        path.is_file().then_some(Self::File(path))
    }
}

/// What to open, if anything. A file stays pending until `read_opened` fetches its content, so the
/// page can only ever read files the user picked.
#[tauri::command]
fn take_opened(state: State<'_, AppState>) -> Option<Value> {
    let mut opened = state.opened.lock().unwrap_or_else(|e| e.into_inner());
    match opened.as_ref()? {
        Opened::File(path) => Some(json!({ "name": path.file_name()?.to_string_lossy() })),
        Opened::Link(url) => {
            let link = json!({ "url": url });
            *opened = None;
            Some(link)
        }
    }
}

#[tauri::command]
async fn read_opened(state: State<'_, AppState>) -> Result<tauri::ipc::Response, String> {
    let opened = state.opened.lock().unwrap_or_else(|e| e.into_inner()).take();
    let Some(Opened::File(path)) = opened else {
        return Err("Nothing to open".to_string());
    };
    let bytes = tokio::fs::read(&path).await.map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Turn YouTube ad blocking on or off. The filters load with the player, so an open player is closed
/// and its address returned for the UI to reopen.
#[tauri::command]
async fn player_adblock(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    on: bool,
) -> Result<Option<String>, String> {
    if state.adblock.swap(on, Ordering::Relaxed) == on {
        return Ok(None);
    }
    let _guard = state.player_lock.lock().await;
    let Some(wv) = app.get_webview("player") else {
        return Ok(None);
    };
    let url = wv.url().map_err(|e| e.to_string())?;
    wv.close().map_err(|e| e.to_string())?;
    *state.last_player_bounds.lock().unwrap_or_else(|e| e.into_inner()) = None;
    #[cfg(target_os = "linux")]
    state.hub.detach_player().await;
    Ok(Some(url.to_string()))
}

#[derive(Clone, Deserialize, PartialEq)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
}

#[derive(Deserialize)]
struct HostFlags {
    #[serde(rename = "alwaysOnTop", default)]
    always_on_top: bool,
    #[serde(rename = "openAtLogin", default)]
    open_at_login: bool,
}

#[tauri::command]
async fn boost_set_params(state: State<'_, AppState>, params: Value) -> Result<(), String> {
    state.hub.set_params(params).await;
    Ok(())
}

#[tauri::command]
async fn boost_pause(state: State<'_, AppState>, target: String) -> Result<(), String> {
    state.hub.send_to(&target, json!({ "type": "pause" })).await;
    Ok(())
}

#[tauri::command]
async fn boost_control(
    state: State<'_, AppState>,
    action: String,
    time: Option<f64>,
    target: String,
) -> Result<(), String> {
    state
        .hub
        .send_to(&target, json!({ "type": "control", "action": action, "time": time }))
        .await;
    Ok(())
}

#[tauri::command]
async fn boost_capture(state: State<'_, AppState>, active: bool, target: String) -> Result<(), String> {
    state
        .hub
        .send_to(&target, json!({ "type": "capture", "active": active }))
        .await;
    Ok(())
}

#[tauri::command]
async fn boost_linked(state: State<'_, AppState>) -> Result<bool, String> {
    Ok(state.hub.chrome_linked().await)
}

#[tauri::command]
fn boost_poll(state: State<'_, AppState>, include_meter: bool) -> Value {
    state.hub.take_poll(include_meter)
}

#[tauri::command]
fn boost_ws_url(state: State<'_, AppState>) -> String {
    format!("ws://127.0.0.1:38765/?role=ui&t={}", state.hub.token())
}

#[tauri::command]
fn boost_show_extension(app: tauri::AppHandle) -> Result<(), String> {
    open_folder(&resolve_extension_dir(&app))
}

fn open_folder(dir: &std::path::Path) -> Result<(), String> {
    let program = if cfg!(target_os = "windows") { "explorer.exe" } else { "xdg-open" };
    let mut child = std::process::Command::new(program)
        .arg(dir)
        .spawn()
        .map_err(|e| format!("Could not open {} with {program}: {e}", dir.display()))?;
    // Collect the exit status so no zombie process stays behind on Linux
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[tauri::command]
fn boost_show_cookies_folder(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = std::fs::create_dir_all(&dir);
    open_folder(&dir)
}

fn resolve_extension_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(res) = app.path().resource_dir() {
        let bundled = res.join("extension");
        if bundled.exists() {
            return bundled;
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|p| p.join("extension"))
        .unwrap_or_else(|| PathBuf::from("extension"));
    dev
}

#[tauri::command]
async fn app_settings(app: tauri::AppHandle, settings: HostFlags) -> Result<(), String> {
    if let Some(win) = app.get_window("main") {
        let _ = win.set_always_on_top(settings.always_on_top);
    }
    #[cfg(target_os = "windows")]
    {
        if !cfg!(debug_assertions) {
            let open_at_login = settings.open_at_login;
            let _ = tauri::async_runtime::spawn_blocking(move || {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                if let Ok(exe) = std::env::current_exe() {
                    let exe_str = exe.to_string_lossy().to_string();
                    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
                    if open_at_login {
                        let _ = std::process::Command::new("reg")
                            .args(["add", key, "/v", "BLOWOUT", "/t", "REG_SZ", "/d", &format!("\"{exe_str}\""), "/f"])
                            .creation_flags(CREATE_NO_WINDOW)
                            .output();
                    } else {
                        let _ = std::process::Command::new("reg")
                            .args(["delete", key, "/v", "BLOWOUT", "/f"])
                            .creation_flags(CREATE_NO_WINDOW)
                            .output();
                    }
                }
            })
            .await;
        }
    }
    #[cfg(target_os = "linux")]
    {
        if !cfg!(debug_assertions) {
            let config_dir = app.path().config_dir().map_err(|e| e.to_string())?;
            linux::set_open_at_login(&config_dir, settings.open_at_login)
                .map_err(|e| format!("Could not update autostart: {e}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
async fn discord_config(state: State<'_, AppState>, config: DiscordConfig) -> Result<(), String> {
    state.discord.configure(config);
    Ok(())
}

#[tauri::command]
async fn discord_presence(state: State<'_, AppState>, presence: Option<Presence>) -> Result<(), String> {
    state.discord.update(presence);
    Ok(())
}

#[tauri::command]
async fn discord_state(state: State<'_, AppState>) -> Result<String, String> {
    Ok(state.discord.state())
}

#[tauri::command]
async fn lyrics_get(state: State<'_, AppState>, track: TrackQuery) -> Result<Option<LyricsResult>, String> {
    Ok(state.lyrics.get_lyrics(track).await)
}

#[tauri::command]
async fn lyrics_translate(
    state: State<'_, AppState>,
    lines: Vec<String>,
    lang: String,
) -> Result<Option<TranslateResult>, String> {
    Ok(state.lyrics.translate(lines, lang).await)
}

#[tauri::command]
async fn lyrics_clear(state: State<'_, AppState>) -> Result<(), String> {
    state.lyrics.clear_cache().await;
    Ok(())
}

#[tauri::command]
async fn transcribe_audio(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: TranscribeRequest,
) -> Result<TranscribeResponse, String> {
    Ok(state.transcriber.transcribe(app, payload).await)
}

#[tauri::command]
fn transcribe_unload(state: State<'_, AppState>) {
    state.transcriber.unload();
}

#[tauri::command]
async fn transcribe_url(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: TranscribeUrlRequest,
) -> Result<TranscribeResponse, String> {
    Ok(state.transcriber.transcribe_url(app, payload).await)
}

fn persistent_player_profile_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    // Store browser login profile outside Tauri's uninstall-managed app_data_dir so Google/YTM
    // logins survive app updates and full reinstalls.
    let target = std::env::var("LOCALAPPDATA")
        .ok()
        .map(|base| PathBuf::from(base).join("BLOWOUT-Profile").join("player"))
        .or_else(|| app.path().app_data_dir().ok().map(|d| d.join("player-profile")))?;

    if !target.exists() {
        // One-time seamless migration from older app_data/player-profile if present
        if let Ok(old_root) = app.path().app_data_dir() {
            let legacy = old_root.join("player-profile");
            if legacy.exists() {
                if let Some(parent) = target.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                if std::fs::rename(&legacy, &target).is_ok() {
                    return Some(target);
                }
            }
        }
        let _ = std::fs::create_dir_all(&target);
    }
    Some(target)
}

async fn open_or_navigate_player(
    app: &tauri::AppHandle,
    state: &AppState,
    url: String,
    bounds: Bounds,
) -> Result<(), String> {
    let _guard = state.player_lock.lock().await;
    let parsed: tauri::Url = url.parse().map_err(|e| format!("Invalid URL: {e}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http/https URLs allowed".to_string());
    }

    if let Some(wv) = app.get_webview("player") {
        wv.navigate(parsed).map_err(|e| format!("Failed navigating embedded browser: {e}"))?;
        apply_player_bounds(&state.last_player_bounds, &wv, &bounds);
        return Ok(());
    }

    let win = app.get_window("main").ok_or("Main window missing")?;
    let init_js = guest_script(state.hub.token(), state.adblock.load(Ordering::Relaxed));
    // On Linux the page may only load once its native channel exists
    let first_url = if cfg!(target_os = "linux") {
        "about:blank".parse().map_err(|e| format!("Invalid URL: {e}"))?
    } else {
        parsed.clone()
    };
    let mut builder = WebviewBuilder::new("player", WebviewUrl::External(first_url))
        .initialization_script(&init_js)
        .additional_browser_args(SHARED_BROWSER_ARGS);

    if let Some(profile_dir) = persistent_player_profile_dir(app) {
        builder = builder.data_directory(profile_dir);
    }

    let (init_x, init_y, init_w, init_h) = if bounds.visible && bounds.width > 10.0 && bounds.height > 10.0 {
        (bounds.x, bounds.y, bounds.width, bounds.height)
    } else {
        (-4000.0, -4000.0, 480.0, 320.0)
    };

    let wv = win
        .add_child(
            builder,
            LogicalPosition::new(init_x, init_y),
            LogicalSize::new(init_w.max(1.0), init_h.max(1.0)),
        )
        .map_err(|e| format!("Failed creating embedded browser: {e}"))?;

    #[cfg(target_os = "linux")]
    {
        linux::attach_player_channel(&wv, state.hub.clone())
            .map_err(|e| format!("Failed connecting embedded browser: {e}"))?;
        wv.navigate(parsed).map_err(|e| format!("Failed navigating embedded browser: {e}"))?;
    }

    apply_player_bounds(&state.last_player_bounds, &wv, &bounds);
    Ok(())
}

#[tauri::command]
async fn web_open(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    url: String,
    bounds: Bounds,
) -> Result<(), String> {
    open_or_navigate_player(&app, &state, url, bounds).await
}

#[tauri::command]
fn web_bounds(app: tauri::AppHandle, state: State<'_, AppState>, bounds: Bounds) -> Result<(), String> {
    if let Some(wv) = app.get_webview("player") {
        apply_player_bounds(&state.last_player_bounds, &wv, &bounds);
    }
    Ok(())
}

#[tauri::command]
fn web_back(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(wv) = app.get_webview("player") {
        let _ = wv.eval("history.back()");
    }
    Ok(())
}

#[tauri::command]
async fn ytm_init(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let hidden_bounds = Bounds {
        x: 0.0,
        y: 0.0,
        width: 480.0,
        height: 320.0,
        visible: false,
    };
    if let Some(wv) = app.get_webview("player") {
        let _guard = state.player_lock.lock().await;
        apply_player_bounds(&state.last_player_bounds, &wv, &hidden_bounds);
        let _ = wv.eval("if (location.host !== 'music.youtube.com') location.href = 'https://music.youtube.com/';");
        return Ok(());
    }
    open_or_navigate_player(&app, &state, "https://music.youtube.com/".to_string(), hidden_bounds).await
}

#[tauri::command]
async fn ytm_signin(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    bounds: Bounds,
) -> Result<(), String> {
    let url = "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F".to_string();
    open_or_navigate_player(&app, &state, url, bounds).await
}

#[tauri::command]
fn ytm_signout(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.hub.reset_ytm_auth();
    let _ = app.emit_to("ui", "ytm:auth", json!({ "signedIn": false, "ready": false }));
    if let Some(wv) = app.get_webview("player") {
        let _ = wv.hide();
        if let Ok(url) = "https://accounts.google.com/Logout?continue=https%3A%2F%2Fmusic.youtube.com%2F".parse() {
            let _ = wv.navigate(url);
        }
    }
    Ok(())
}

#[tauri::command]
fn ytm_auth_state(state: State<'_, AppState>) -> Value {
    state.hub.ytm_auth_state()
}

#[tauri::command]
fn hct_scheme(hex: String, dark: bool) -> hct::MaterialScheme {
    hct::material_scheme(&hex, dark)
}

#[tauri::command]
fn dsp_presets() -> Vec<dsp::DspPreset> {
    dsp::presets()
}

#[tauri::command]
fn dsp_resolve_input(
    raw: String,
    active_view: String,
    yt_in_app: bool,
    ytm_in_app: bool,
) -> Option<dsp::ResolvedInput> {
    dsp::resolve_input(&raw, &active_view, yt_in_app, ytm_in_app)
}

#[tauri::command]
async fn ytm_rpc(
    state: State<'_, AppState>,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    let body = payload.unwrap_or_else(|| json!({}));
    let raw = state.hub.ytm_request(&action, body.clone()).await?;
    Ok(innertube::parse_rpc_response(&action, raw, &body))
}

#[tauri::command]
async fn yt_init(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let hidden_bounds = Bounds {
        x: 0.0,
        y: 0.0,
        width: 480.0,
        height: 320.0,
        visible: false,
    };
    if let Some(wv) = app.get_webview("player") {
        let _guard = state.player_lock.lock().await;
        apply_player_bounds(&state.last_player_bounds, &wv, &hidden_bounds);
        let _ = wv.eval("if (location.host !== 'www.youtube.com') location.href = 'https://www.youtube.com/';");
        return Ok(());
    }
    open_or_navigate_player(&app, &state, "https://www.youtube.com/".to_string(), hidden_bounds).await
}

#[tauri::command]
async fn yt_signin(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    bounds: Bounds,
) -> Result<(), String> {
    let url = "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F".to_string();
    open_or_navigate_player(&app, &state, url, bounds).await
}

#[tauri::command]
async fn yt_rpc(
    state: State<'_, AppState>,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    let body = payload.unwrap_or_else(|| json!({}));
    let raw = state.hub.ytm_request(&action, body.clone()).await?;
    Ok(innertube::parse_rpc_response(&action, raw, &body))
}

fn apply_player_bounds(cache: &Mutex<Option<Bounds>>, wv: &tauri::Webview, bounds: &Bounds) {
    let normalized = if bounds.visible && bounds.width > 10.0 && bounds.height > 10.0 {
        Bounds {
            x: bounds.x.round(),
            y: bounds.y.round(),
            width: bounds.width.round(),
            height: bounds.height.round(),
            visible: true,
        }
    } else {
        Bounds {
            x: -4000.0,
            y: -4000.0,
            width: 480.0,
            height: 320.0,
            visible: false,
        }
    };

    let (changed, became_visible) = {
        let mut last = cache.lock().unwrap_or_else(|e| e.into_inner());
        if last.as_ref() == Some(&normalized) {
            (false, false)
        } else {
            let was_vis = last.as_ref().map(|b| b.visible).unwrap_or(false);
            *last = Some(normalized.clone());
            (true, normalized.visible && !was_vis)
        }
    };
    if !changed {
        return;
    }

    // Keep the child WebView2 parked off-screen instead of SetIsVisible(false) so YouTube
    // Music and Web Audio never suspend playback when running as a background audio engine.
    let _ = wv.set_position(LogicalPosition::new(normalized.x, normalized.y));
    let _ = wv.set_size(LogicalSize::new(normalized.width, normalized.height));
    let _ = wv.show();
    if became_visible {
        let _ = wv.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let token: String = (0..24)
        .map(|_| format!("{:02x}", rand::thread_rng().gen::<u8>()))
        .collect();
    #[cfg(target_os = "linux")]
    {
        // Ties the window to blowout.desktop and its icon, whatever the program file is called
        gtk::glib::set_prgname(Some("blowout"));
        // The name volume mixers and media controls show
        gtk::glib::set_application_name("BLOWOUT");
    }

    let hub = LinkHub::new(token);
    // whisper.cpp logs every decoded token to stderr otherwise
    whisper_rs::install_logging_hooks();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(opened) = Opened::from_args(&args, cwd.as_ref()) {
                *app.state::<AppState>().opened.lock().unwrap_or_else(|e| e.into_inner()) = Some(opened);
                let _ = app.emit_to("ui", "app:opened", ());
            }
            if let Some(win) = app.get_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .setup(move |app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let _ = std::fs::create_dir_all(&data_dir);

            let lyrics = LyricsService::new(data_dir.clone());
            let discord = DiscordRpc::new(app.handle().clone());
            let transcriber = Transcriber::new(data_dir);
            hub.clone().start(app.handle().clone());

            app.manage(AppState {
                hub,
                lyrics,
                discord,
                transcriber,
                player_lock: tokio::sync::Mutex::new(()),
                last_player_bounds: Mutex::new(None),
                adblock: AtomicBool::new(true),
                opened: Mutex::new(Opened::from_args(
                    &std::env::args().collect::<Vec<_>>(),
                    &std::env::current_dir().unwrap_or_default(),
                )),
            });

            #[cfg(target_os = "linux")]
            if !cfg!(debug_assertions) {
                if let Ok(dir) = app.path().data_dir() {
                    std::thread::spawn(move || {
                        if let Err(e) = linux::register_app(&dir) {
                            eprintln!("BLOWOUT could not add itself to the app menu: {e}");
                        }
                    });
                }
            }

            // Build main window with the primary UI webview (multi-webview enables native child browser)
            let win = WindowBuilder::new(app, "main")
                .title("BLOWOUT")
                // the UI is dark, so the title bar should be too
                .theme(cfg!(target_os = "linux").then_some(tauri::Theme::Dark))
                .inner_size(1320.0, 820.0)
                .min_inner_size(760.0, 560.0)
                .background_color(tauri::window::Color(11, 12, 14, 255))
                .build()?;
            #[cfg(target_os = "linux")]
            linux::quit_keys(&win)?;

            let mut ui_builder = WebviewBuilder::new("ui", WebviewUrl::App("index.html".into()))
                .background_color(tauri::window::Color(11, 12, 14, 255))
                .disable_drag_drop_handler()
                .additional_browser_args(SHARED_BROWSER_ARGS)
                .auto_resize();

            if let Some(profile_dir) = persistent_player_profile_dir(app.handle()) {
                ui_builder = ui_builder.data_directory(profile_dir);
            }

            win.add_child(
                ui_builder,
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(1320.0, 820.0),
            )?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            boost_set_params,
            boost_pause,
            boost_control,
            boost_capture,
            boost_linked,
            boost_poll,
            boost_ws_url,
            boost_show_extension,
            boost_show_cookies_folder,
            app_settings,
            discord_config,
            discord_presence,
            discord_state,
            lyrics_get,
            lyrics_translate,
            lyrics_clear,
            transcribe_audio,
            transcribe_url,
            transcribe_unload,
            player_adblock,
            take_opened,
            read_opened,
            web_open,
            web_bounds,
            web_back,
            ytm_init,
            ytm_signin,
            ytm_signout,
            ytm_auth_state,
            ytm_rpc,
            yt_init,
            yt_signin,
            yt_rpc,
            hct_scheme,
            dsp_presets,
            dsp_resolve_input,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BLOWOUT");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_files_and_links_from_arguments() {
        let dir = std::env::temp_dir().join(format!("blowout-open-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let song = dir.join("Tést & song #1.mp3");
        std::fs::write(&song, b"x").unwrap();
        let open = |arg: &str| Opened::from_args(&["blowout".into(), arg.into()], &dir);

        // Relative, absolute (C:\... on Windows) and file:// forms all find the same file
        let uri = tauri::Url::from_file_path(&song).unwrap();
        for arg in ["Tést & song #1.mp3", song.to_str().unwrap(), uri.as_str()] {
            assert!(matches!(open(arg), Some(Opened::File(p)) if p == song), "{arg}");
        }
        assert!(matches!(open("https://www.deezer.com/"), Some(Opened::Link(_))));
        assert!(open("missing.mp3").is_none() && open("--flag").is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
