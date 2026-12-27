// Local WebSocket hub on 127.0.0.1:38765.
// Serves BOTH the BLOWOUT Link Chrome extension (Origin: chrome-extension://)
// and the embedded Tauri child WebView2 player (authenticated by a per-launch random token).
// On Linux the player connects through a native WebKit channel instead (see attach_player).
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
#[cfg(target_os = "linux")]
use tauri::Manager;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, RwLock};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Message;

const PORT: u16 = 38765;
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_RPC_ID: AtomicU64 = AtomicU64::new(1);

struct Client {
    role: String, // "chrome" | "web"
    tx: mpsc::UnboundedSender<String>,
}

#[derive(Default)]
struct PollBuffer {
    meter: Option<Value>,
    track: Option<Value>,
    pcm: VecDeque<Value>,
}

pub struct LinkHub {
    clients: RwLock<HashMap<u64, Client>>,
    params: RwLock<Option<Value>>,
    loop_track: AtomicBool,
    ui_hidden: AtomicBool,
    last_meter_ms: AtomicU64,
    poll: Mutex<PollBuffer>,
    ytm_auth: Mutex<Value>,
    ytm_pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    token: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl LinkHub {
    pub fn new(token: String) -> Arc<Self> {
        Arc::new(Self {
            clients: RwLock::new(HashMap::new()),
            params: RwLock::new(None),
            loop_track: AtomicBool::new(false),
            ui_hidden: AtomicBool::new(false),
            last_meter_ms: AtomicU64::new(0),
            poll: Mutex::new(PollBuffer::default()),
            ytm_auth: Mutex::new(json!({ "signedIn": false, "ready": false })),
            ytm_pending: Mutex::new(HashMap::new()),
            token,
        })
    }

    async fn push_ui(&self, payload: Value) {
        let msg = payload.to_string();
        let clients = self.clients.read().await;
        for c in clients.values() {
            if c.role == "ui" {
                let _ = c.tx.send(msg.clone());
            }
        }
    }

    pub fn ytm_auth_state(&self) -> Value {
        self.ytm_auth.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn reset_ytm_auth(&self) {
        *self.ytm_auth.lock().unwrap_or_else(|e| e.into_inner()) =
            json!({ "signedIn": false, "ready": false });
    }

    /// Send an RPC request (home/library/playlist/search/queue/play) to the signed-in YTM guest engine.
    pub async fn ytm_request(&self, action: &str, payload: Value) -> Result<Value, String> {
        let req_id = format!("ytm-{}", NEXT_RPC_ID.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = oneshot::channel::<Value>();
        {
            let mut pending = self.ytm_pending.lock().unwrap_or_else(|e| e.into_inner());
            pending.insert(req_id.clone(), tx);
        }
        let msg = json!({
            "type": "ytm_req",
            "id": req_id,
            "action": action,
            "payload": payload,
        })
        .to_string();
        let sent = {
            let clients = self.clients.read().await;
            let mut ok = false;
            for c in clients.values() {
                if c.role == "web" && c.tx.send(msg.clone()).is_ok() {
                    ok = true;
                    break;
                }
            }
            ok
        };
        if !sent {
            self.ytm_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&req_id);
            return Err("In-app YouTube Music engine is still starting — try again in a moment.".to_string());
        }
        match tokio::time::timeout(std::time::Duration::from_secs(15), rx).await {
            Ok(Ok(val)) => Ok(val),
            Ok(Err(_)) => Err("In-app YouTube Music connection closed.".to_string()),
            Err(_) => {
                self.ytm_pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&req_id);
                Err("In-app YouTube Music request timed out.".to_string())
            }
        }
    }

    /// Drain latest high-frequency meter/track/pcm updates without calling WebView2 ExecuteScript.
    pub fn take_poll(&self, include_meter: bool) -> Value {
        let mut buf = self.poll.lock().unwrap_or_else(|e| e.into_inner());
        let meter = if include_meter {
            buf.meter.take()
        } else {
            buf.meter = None;
            None
        };
        let track = buf.track.take();
        let pcm: Vec<Value> = buf.pcm.drain(..).collect();
        json!({ "meter": meter, "track": track, "pcm": pcm })
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub async fn chrome_linked(&self) -> bool {
        self.clients.read().await.values().any(|c| c.role == "chrome")
    }

    pub async fn set_params(&self, next: Value) {
        *self.params.write().await = Some(next.clone());
        let msg = json!({ "type": "params", "params": next }).to_string();
        let clients = self.clients.read().await;
        for c in clients.values() {
            if c.role != "ui" {
                let _ = c.tx.send(msg.clone());
            }
        }
    }

    pub async fn send_to(&self, target: &str, payload: Value) {
        if payload.get("type").and_then(|v| v.as_str()) == Some("control")
            && payload.get("action").and_then(|v| v.as_str()) == Some("loop")
        {
            let on = payload
                .get("time")
                .and_then(|v| v.as_f64())
                .map(|n| n > 0.0)
                .unwrap_or(false);
            self.loop_track.store(on, Ordering::Relaxed);
        }
        let msg = payload.to_string();
        let clients = self.clients.read().await;
        for c in clients.values() {
            if c.role != "ui" && (target == "all" || c.role == target) {
                let _ = c.tx.send(msg.clone());
            }
        }
    }

    /// Push current params and loop state to a player that just connected.
    async fn greet(&self, tx: &mpsc::UnboundedSender<String>) {
        if let Some(p) = self.params.read().await.clone() {
            let _ = tx.send(json!({ "type": "params", "params": p }).to_string());
        }
        if self.loop_track.load(Ordering::Relaxed) {
            let _ = tx.send(json!({ "type": "control", "action": "loop", "time": 1.0 }).to_string());
        }
    }

    async fn handle_frame(&self, app: &AppHandle, role: &str, text: &str) {
        if let Ok(mut val) = serde_json::from_str::<Value>(&text) {
            let kind = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match kind {
                "vis" => {
                    if role == "ui" {
                        let hidden = val.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false);
                        self.ui_hidden.store(hidden, Ordering::Relaxed);
                    }
                }
                "track" => {
                    if let Some(obj) = val.get_mut("track").and_then(|v| v.as_object_mut()) {
                        obj.insert("via".to_string(), json!(role));
                        let track_val = Value::Object(std::mem::take(obj));
                        self.push_ui(json!({ "type": "track", "track": track_val })).await;
                    }
                }
                "meter" => {
                    if !self.ui_hidden.load(Ordering::Relaxed) {
                        let ts = now_ms();
                        let prev = self.last_meter_ms.load(Ordering::Relaxed);
                        if ts.saturating_sub(prev) >= 42 {
                            self.last_meter_ms.store(ts, Ordering::Relaxed);
                            if let Some(obj) = val.get_mut("meter").and_then(|v| v.as_object_mut()) {
                                let r = if role == "chrome" { "chrome" } else { "guest" };
                                obj.insert("role".to_string(), json!(r));
                                let meter_val = Value::Object(std::mem::take(obj));
                                self.push_ui(json!({ "type": "meter", "meter": meter_val })).await;
                            }
                        }
                    }
                }
                "pcm" => {
                    if let Some(obj) = val.get_mut("pcm").and_then(|v| v.as_object_mut()) {
                        obj.insert("via".to_string(), json!(role));
                        let pcm_val = Value::Object(std::mem::take(obj));
                        self.push_ui(json!({ "type": "pcm", "pcm": pcm_val })).await;
                    }
                }
                "nav" => {
                    if role == "web" {
                        if let Some(url) = val.get("url").and_then(|v| v.as_str()) {
                            let _ = app.emit_to("ui", "web:url", url);
                        }
                    }
                }
                "ytm_auth" => {
                    if role == "web" {
                        if let Some(auth) = val.get("auth") {
                            let mut cur = self.ytm_auth.lock().unwrap_or_else(|e| e.into_inner());
                            *cur = auth.clone();
                            drop(cur);
                            let _ = app.emit_to("ui", "ytm:auth", auth.clone());
                        }
                    }
                }
                "ytm_res" => {
                    if role == "web" {
                        if let Some(req_id) = val.get("id").and_then(|v| v.as_str()) {
                            let sender = self
                                .ytm_pending
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .remove(req_id);
                            if let Some(tx) = sender {
                                let data = val.get("result").cloned().unwrap_or(Value::Null);
                                let _ = tx.send(data);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }

    /// Connect the embedded player over a native channel instead of the WebSocket (see linux.rs).
    /// Frames sent to the returned channel are `<token>\n<json>`: other scripts and frames on the
    /// page can post there too, and only guest.js knows the token.
    #[cfg(target_os = "linux")]
    pub fn attach_player(self: &Arc<Self>, wv: tauri::Webview) -> mpsc::UnboundedSender<String> {
        let (frames_tx, mut frames) = mpsc::unbounded_channel::<String>();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let app = wv.app_handle().clone();

        tauri::async_runtime::spawn(async move {
            while let Some(text) = rx.recv().await {
                // A JSON string is also a valid JavaScript string literal
                let arg = Value::String(text).to_string();
                let _ = wv.eval(format!("window.__blowoutReceive && window.__blowoutReceive({arg})"));
            }
        });

        let hub = self.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(frame) = frames.recv().await {
                let Some((token, text)) = frame.split_once('\n') else { continue };
                if token != hub.token {
                    continue;
                }
                // guest.js says hello once per page load
                if text == r#"{"type":"hello"}"# {
                    let client = Client { role: "web".to_string(), tx: tx.clone() };
                    hub.clients.write().await.insert(id, client);
                    hub.greet(&tx).await;
                    continue;
                }
                hub.handle_frame(&app, "web", text).await;
            }
        });
        frames_tx
    }

    /// Forget the native player channel after its webview has closed.
    #[cfg(target_os = "linux")]
    pub async fn detach_player(&self) {
        self.clients.write().await.retain(|_, c| c.role != "web");
    }

    pub fn start(self: Arc<Self>, app: AppHandle) {
        tauri::async_runtime::spawn(async move {
            let listener = match TcpListener::bind(("127.0.0.1", PORT)).await {
                Ok(l) => l,
                Err(e) => {
                    eprintln!("BLOWOUT link server unavailable on 127.0.0.1:{PORT}: {e}");
                    return;
                }
            };

            while let Ok((stream, _addr)) = listener.accept().await {
                let hub = self.clone();
                let app = app.clone();
                tokio::spawn(async move {
                    let mut role = String::new();
                    let expected_token = format!("t={}", hub.token);

                    let callback = |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
                        let origin = req
                            .headers()
                            .get("origin")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        let query = req.uri().query().unwrap_or("");

                        if origin.starts_with("chrome-extension://") {
                            role = "chrome".to_string();
                            Ok(resp)
                        } else if query.split('&').any(|p| p == expected_token) {
                            role = if query.split('&').any(|p| p == "role=ui") {
                                "ui".to_string()
                            } else {
                                "web".to_string()
                            };
                            Ok(resp)
                        } else {
                            let mut err = ErrorResponse::new(Some("Forbidden".to_string()));
                            *err.status_mut() = StatusCode::FORBIDDEN;
                            Err(err)
                        }
                    };

                    let ws = match tokio_tungstenite::accept_hdr_async(stream, callback).await {
                        Ok(ws) => ws,
                        Err(_) => return,
                    };

                    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
                    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
                    let (mut write, mut read) = ws.split();

                    if role != "ui" {
                        hub.greet(&tx).await;
                    }

                    {
                        let mut map = hub.clients.write().await;
                        map.insert(id, Client { role: role.clone(), tx });
                    }
                    if role == "chrome" {
                        let _ = app.emit_to("ui", "boost:link", true);
                    }

                    let writer = tokio::spawn(async move {
                        while let Some(text) = rx.recv().await {
                            if write.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                    });

                    while let Some(Ok(frame)) = read.next().await {
                        if let Message::Text(text) = frame {
                            hub.handle_frame(&app, &role, &text).await;
                        }
                    }

                    writer.abort();
                    {
                        let mut map = hub.clients.write().await;
                        map.remove(&id);
                    }
                    if role == "chrome" {
                        let still = hub.chrome_linked().await;
                        let _ = app.emit_to("ui", "boost:link", still);
                    }
                });
            }
        });
    }
}
