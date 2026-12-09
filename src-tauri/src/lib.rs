mod discord;
mod link;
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
use std::sync::Arc;
use tauri::{
    Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewBuilder, WebviewUrl,
    WindowBuilder,
};
use transcribe::{TranscribeRequest, TranscribeResponse, TranscribeUrlRequest, Transcriber};

const GUEST_TEMPLATE: &str = include_str!("guest.js");

struct AppState {
    hub: Arc<LinkHub>,
    lyrics: Arc<LyricsService>,
    discord: Arc<DiscordRpc>,
    transcriber: Arc<Transcriber>,
    player_lock: tokio::sync::Mutex<()>,
}

#[derive(Deserialize)]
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
    let dir = resolve_extension_dir(&app);
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer.exe").arg(&dir).spawn();
    }
    Ok(())
}

#[tauri::command]
fn boost_show_cookies_folder(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer.exe").arg(&dir).spawn();
    }
    Ok(())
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
fn app_settings(app: tauri::AppHandle, settings: HostFlags) -> Result<(), String> {
    if let Some(win) = app.get_window("main") {
        let _ = win.set_always_on_top(settings.always_on_top);
    }
    #[cfg(target_os = "windows")]
    {
        if !cfg!(debug_assertions) {
            if let Ok(exe) = std::env::current_exe() {
                let exe_str = exe.to_string_lossy().to_string();
                let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
                if settings.open_at_login {
                    let _ = std::process::Command::new("reg")
                        .args(["add", key, "/v", "BLOWOUT", "/t", "REG_SZ", "/d", &format!("\"{exe_str}\""), "/f"])
                        .output();
                } else {
                    let _ = std::process::Command::new("reg")
                        .args(["delete", key, "/v", "BLOWOUT", "/f"])
                        .output();
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn discord_config(state: State<'_, AppState>, config: DiscordConfig) -> Result<(), String> {
    state.discord.configure(config);
    Ok(())
}

#[tauri::command]
fn discord_presence(state: State<'_, AppState>, presence: Option<Presence>) -> Result<(), String> {
    state.discord.update(presence);
    Ok(())
}

#[tauri::command]
fn discord_state(state: State<'_, AppState>) -> Result<String, String> {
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
async fn transcribe_audio(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    payload: TranscribeRequest,
) -> Result<TranscribeResponse, String> {
    Ok(state.transcriber.transcribe(app, payload).await)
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
        apply_player_bounds(&wv, &bounds);
        return Ok(());
    }

    let win = app.get_window("main").ok_or("Main window missing")?;
    let init_js = GUEST_TEMPLATE.replace("__BLOWOUT_TOKEN__", state.hub.token());
    let mut builder = WebviewBuilder::new("player", WebviewUrl::External(parsed))
        .initialization_script(&init_js)
        .additional_browser_args("--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows");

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

    apply_player_bounds(&wv, &bounds);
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
fn web_bounds(app: tauri::AppHandle, bounds: Bounds) -> Result<(), String> {
    if let Some(wv) = app.get_webview("player") {
        apply_player_bounds(&wv, &bounds);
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
        apply_player_bounds(&wv, &hidden_bounds);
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
async fn ytm_rpc(
    state: State<'_, AppState>,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    state
        .hub
        .ytm_request(&action, payload.unwrap_or_else(|| json!({})))
        .await
}

fn apply_player_bounds(wv: &tauri::Webview, bounds: &Bounds) {
    if bounds.visible && bounds.width > 10.0 && bounds.height > 10.0 {
        let _ = wv.set_position(LogicalPosition::new(bounds.x, bounds.y));
        let _ = wv.set_size(LogicalSize::new(bounds.width, bounds.height));
        let _ = wv.show();
        let _ = wv.set_focus();
    } else {
        // Keep the child WebView2 parked off-screen instead of SetIsVisible(false) so YouTube
        // Music and Web Audio never suspend playback when running as a background audio engine.
        let _ = wv.set_position(LogicalPosition::new(-4000.0, -4000.0));
        let _ = wv.set_size(LogicalSize::new(480.0, 320.0));
        let _ = wv.show();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let token: String = (0..24)
        .map(|_| format!("{:02x}", rand::thread_rng().gen::<u8>()))
        .collect();
    let hub = LinkHub::new(token);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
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
            });

            // Build main window with the primary UI webview (multi-webview enables native child browser)
            let win = WindowBuilder::new(app, "main")
                .title("BLOWOUT")
                .inner_size(1320.0, 820.0)
                .min_inner_size(760.0, 560.0)
                .background_color(tauri::window::Color(11, 12, 14, 255))
                .build()?;

            let ui_builder = WebviewBuilder::new("ui", WebviewUrl::App("index.html".into()))
                .background_color(tauri::window::Color(11, 12, 14, 255))
                .disable_drag_drop_handler()
                .additional_browser_args("--autoplay-policy=no-user-gesture-required --disable-extensions --disable-component-update --disable-background-networking --disk-cache-size=10485760")
                .auto_resize();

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
            transcribe_audio,
            transcribe_url,
            web_open,
            web_bounds,
            web_back,
            ytm_init,
            ytm_signin,
            ytm_signout,
            ytm_auth_state,
            ytm_rpc,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BLOWOUT");
}
