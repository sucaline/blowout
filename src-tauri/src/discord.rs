// Native Windows Discord Rich Presence over the local discord-ipc named pipe (zero external crates).
use serde::Deserialize;
use serde_json::json;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Default, Deserialize)]
pub struct DiscordConfig {
    pub enabled: bool,
    #[serde(rename = "clientId", default)]
    pub client_id: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Presence {
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub art: String,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub position: f64,
    #[serde(default)]
    pub duration: f64,
}

struct Inner {
    config: DiscordConfig,
    presence: Option<Presence>,
    state: String,
    pipe: Option<File>,
    nonce: u64,
}

pub struct DiscordRpc {
    inner: Arc<Mutex<Inner>>,
    app: AppHandle,
}

impl DiscordRpc {
    pub fn new(app: AppHandle) -> Arc<Self> {
        let rpc = Arc::new(Self {
            inner: Arc::new(Mutex::new(Inner {
                config: DiscordConfig::default(),
                presence: None,
                state: "off".to_string(),
                pipe: None,
                nonce: 0,
            })),
            app,
        });

        // Periodic reconnect loop when Discord isn't running yet
        let bg = rpc.clone();
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(15));
            loop {
                interval.tick().await;
                let need = {
                    let g = bg.inner.lock().unwrap();
                    g.config.enabled && g.state == "no-discord"
                };
                if need {
                    let r = bg.clone();
                    let _ = tokio::task::spawn_blocking(move || r.connect_sync()).await;
                }
            }
        });

        rpc
    }

    pub fn state(&self) -> String {
        self.inner.lock().unwrap().state.clone()
    }

    fn set_state(&self, next: &str) {
        {
            let mut g = self.inner.lock().unwrap();
            if g.state == next {
                return;
            }
            g.state = next.to_string();
        }
        let _ = self.app.emit("discord:state", next);
    }

    pub fn configure(self: &Arc<Self>, next: DiscordConfig) {
        let changed = {
            let mut g = self.inner.lock().unwrap();
            let id = next.client_id.trim().to_string();
            let c = g.config.enabled != next.enabled || g.config.client_id != id;
            g.config = DiscordConfig { enabled: next.enabled, client_id: id };
            c
        };
        if changed {
            let r = self.clone();
            tauri::async_runtime::spawn_blocking(move || r.connect_sync());
        }
    }

    pub fn update(self: &Arc<Self>, next: Option<Presence>) {
        {
            let mut g = self.inner.lock().unwrap();
            g.presence = next;
        }
        let r = self.clone();
        tauri::async_runtime::spawn_blocking(move || r.push_sync());
    }

    fn connect_sync(&self) {
        let (enabled, client_id) = {
            let mut g = self.inner.lock().unwrap();
            g.pipe = None;
            (g.config.enabled, g.config.client_id.clone())
        };
        if !enabled {
            self.set_state("off");
            return;
        }
        let valid_id = (15..=25).contains(&client_id.len()) && client_id.chars().all(|c| c.is_ascii_digit());
        if !valid_id {
            self.set_state("bad-id");
            return;
        }
        self.set_state("connecting");

        let mut connected: Option<File> = None;
        for i in 0..10 {
            let path = format!(r"\\.\pipe\discord-ipc-{i}");
            if let Ok(mut f) = OpenOptions::new().read(true).write(true).open(&path) {
                let hs = json!({ "v": 1, "client_id": client_id }).to_string();
                if write_frame(&mut f, 0, &hs).is_ok() && read_frame(&mut f).is_ok() {
                    connected = Some(f);
                    break;
                }
            }
        }

        if let Some(f) = connected {
            self.inner.lock().unwrap().pipe = Some(f);
            self.set_state("on");
            self.push_sync();
        } else {
            self.set_state("no-discord");
        }
    }

    fn push_sync(&self) {
        let mut g = self.inner.lock().unwrap();
        if g.pipe.is_none() || g.state != "on" {
            return;
        }
        g.nonce += 1;
        let nonce = g.nonce.to_string();
        let pid = std::process::id();

        let activity = match &g.presence {
            Some(p) if !p.title.is_empty() => {
                let details: String = p.title.chars().take(120).collect();
                let base_state = if p.artist.is_empty() {
                    "BLOWOUT".to_string()
                } else {
                    format!("by {}", p.artist)
                };
                let state: String = if p.paused {
                    format!("{base_state} (paused)").chars().take(128).collect()
                } else {
                    base_state.chars().take(120).collect()
                };

                let mut act = json!({
                    "type": 2,
                    "details": details,
                    "state": state,
                    "instance": false
                });
                if p.art.starts_with("https://") && p.art.len() < 256 {
                    act["assets"] = json!({
                        "large_image": p.art,
                        "large_text": "BLOWOUT: bass boosted and loud"
                    });
                }
                if !p.paused && p.duration > 0.0 {
                    let now_ms = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_millis() as f64)
                        .unwrap_or(0.0);
                    let start = (now_ms - p.position * 1000.0).round() as i64;
                    let end = (start as f64 + p.duration * 1000.0).round() as i64;
                    act["timestamps"] = json!({ "start": start, "end": end });
                }
                act
            }
            _ => serde_json::Value::Null,
        };

        let payload = json!({
            "cmd": "SET_ACTIVITY",
            "args": { "pid": pid, "activity": activity },
            "nonce": nonce
        })
        .to_string();

        if let Some(pipe) = g.pipe.as_mut() {
            if write_frame(pipe, 1, &payload).is_err() {
                g.pipe = None;
                drop(g);
                self.set_state("no-discord");
            }
        }
    }
}

fn write_frame(f: &mut File, op: u32, payload: &str) -> std::io::Result<()> {
    let bytes = payload.as_bytes();
    f.write_all(&op.to_le_bytes())?;
    f.write_all(&(bytes.len() as u32).to_le_bytes())?;
    f.write_all(bytes)?;
    f.flush()
}

fn read_frame(f: &mut File) -> std::io::Result<String> {
    let mut header = [0u8; 8];
    f.read_exact(&mut header)?;
    let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if len > 1_048_576 {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "frame too large"));
    }
    let mut buf = vec![0u8; len];
    f.read_exact(&mut buf)?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}
