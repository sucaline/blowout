// Discord Rich Presence over the local discord-ipc named pipe (Windows) or Unix socket (Linux),
// with zero external crates.
//
// All blocking pipe I/O runs exclusively on a single dedicated background thread that owns the
// Pipe handle directly. The shared Mutex only protects tiny in-memory state (config, presence,
// status string) and is NEVER held across any I/O, so Tauri UI/command threads can never stall.
use serde::Deserialize;
use serde_json::json;
use std::io::{Read, Write};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[cfg(not(unix))]
type Pipe = std::fs::File;
#[cfg(unix)]
type Pipe = std::os::unix::net::UnixStream;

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

struct Shared {
    config: DiscordConfig,
    presence: Option<Presence>,
    state: String,
    need_reconnect: bool,
    need_push: bool,
}

pub struct DiscordRpc {
    shared: Arc<(Mutex<Shared>, Condvar)>,
    app: AppHandle,
}

impl DiscordRpc {
    pub fn new(app: AppHandle) -> Arc<Self> {
        let rpc = Arc::new(Self {
            shared: Arc::new((
                Mutex::new(Shared {
                    config: DiscordConfig::default(),
                    presence: None,
                    state: "off".to_string(),
                    need_reconnect: false,
                    need_push: false,
                }),
                Condvar::new(),
            )),
            app,
        });

        let worker = rpc.clone();
        let _ = std::thread::Builder::new()
            .name("discord-rpc".to_string())
            .spawn(move || worker.worker_loop());

        rpc
    }

    pub fn state(&self) -> String {
        let (lock, _) = &*self.shared;
        lock.lock().unwrap_or_else(|e| e.into_inner()).state.clone()
    }

    fn set_state(&self, next: &str) {
        let changed = {
            let (lock, _) = &*self.shared;
            let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
            if g.state == next {
                false
            } else {
                g.state = next.to_string();
                true
            }
        };
        if changed {
            let _ = self.app.emit("discord:state", next);
        }
    }

    pub fn configure(self: &Arc<Self>, next: DiscordConfig) {
        let (lock, cvar) = &*self.shared;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        let id = next.client_id.trim().to_string();
        if g.config.enabled != next.enabled || g.config.client_id != id {
            g.config = DiscordConfig {
                enabled: next.enabled,
                client_id: id,
            };
            g.need_reconnect = true;
            cvar.notify_one();
        }
    }

    pub fn update(self: &Arc<Self>, next: Option<Presence>) {
        let (lock, cvar) = &*self.shared;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        g.presence = next;
        g.need_push = true;
        cvar.notify_one();
    }

    fn worker_loop(&self) {
        let mut pipe: Option<Pipe> = None;
        let mut nonce: u64 = 0;
        let mut last_reconnect_attempt = Instant::now() - Duration::from_secs(60);

        loop {
            let (do_reconnect, do_push, config, presence) = {
                let (lock, cvar) = &*self.shared;
                let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
                let wait_dur = if g.config.enabled && pipe.is_none() && g.state == "no-discord" {
                    Duration::from_secs(15)
                } else {
                    Duration::from_secs(60)
                };
                if !g.need_reconnect && !g.need_push {
                    let (guard, _) = cvar
                        .wait_timeout(g, wait_dur)
                        .unwrap_or_else(|e| e.into_inner());
                    g = guard;
                }

                let mut reconnect = std::mem::take(&mut g.need_reconnect);
                let push = std::mem::take(&mut g.need_push);
                if !reconnect
                    && g.config.enabled
                    && pipe.is_none()
                    && g.state == "no-discord"
                    && last_reconnect_attempt.elapsed() >= Duration::from_secs(15)
                {
                    reconnect = true;
                }
                (reconnect, push, g.config.clone(), g.presence.clone())
            };

            if do_reconnect {
                pipe = None;
                last_reconnect_attempt = Instant::now();
                if !config.enabled {
                    self.set_state("off");
                    continue;
                }
                let valid_id = (15..=25).contains(&config.client_id.len())
                    && config.client_id.chars().all(|c| c.is_ascii_digit());
                if !valid_id {
                    self.set_state("bad-id");
                    continue;
                }
                self.set_state("connecting");

                let mut connected: Option<Pipe> = None;
                for path in pipe_paths() {
                    if let Ok(mut f) = open_pipe(&path) {
                        let hs = json!({ "v": 1, "client_id": config.client_id }).to_string();
                        if write_frame(&mut f, 0, &hs).is_ok()
                            && read_frame_with_timeout(&mut f, Duration::from_secs(2)).is_ok()
                        {
                            connected = Some(f);
                            break;
                        }
                    }
                }

                if let Some(f) = connected {
                    pipe = Some(f);
                    self.set_state("on");
                    // Re-read the freshest presence after handshake
                    let latest = {
                        let (lock, _) = &*self.shared;
                        lock.lock().unwrap_or_else(|e| e.into_inner()).presence.clone()
                    };
                    if let Some(p) = pipe.as_mut() {
                        nonce += 1;
                        if push_payload(p, nonce, latest.as_ref()).is_err() {
                            pipe = None;
                            self.set_state("no-discord");
                        }
                    }
                } else {
                    self.set_state("no-discord");
                }
                continue;
            }

            if do_push {
                if let Some(p) = pipe.as_mut() {
                    nonce += 1;
                    if push_payload(p, nonce, presence.as_ref()).is_err() {
                        pipe = None;
                        self.set_state("no-discord");
                    }
                }
            }
        }
    }
}

fn push_payload(pipe: &mut Pipe, nonce: u64, presence: Option<&Presence>) -> std::io::Result<()> {
    let pid = std::process::id();
    let activity = match presence {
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
        "nonce": nonce.to_string()
    })
    .to_string();

    drain_replies(pipe)?;
    write_frame(pipe, 1, &payload)
}

#[cfg(not(unix))]
fn pipe_paths() -> Vec<std::path::PathBuf> {
    (0..10).map(|i| format!(r"\\.\pipe\discord-ipc-{i}").into()).collect()
}

/// Native, Flatpak and Snap builds of Discord (and Vesktop) put their socket in different folders.
#[cfg(unix)]
fn pipe_paths() -> Vec<std::path::PathBuf> {
    let base = ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"]
        .iter()
        .find_map(std::env::var_os)
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| "/tmp".into());
    let folders = [
        "",
        "app/com.discordapp.Discord",
        "app/com.discordapp.DiscordCanary",
        "app/dev.vencord.Vesktop",
        ".flatpak/dev.vencord.Vesktop/xdg-run",
        "snap.discord",
    ];
    folders
        .iter()
        .flat_map(|dir| (0..10).map(move |i| (dir, i)))
        .map(|(dir, i)| base.join(dir).join(format!("discord-ipc-{i}")))
        .collect()
}

#[cfg(not(unix))]
fn open_pipe(path: &std::path::Path) -> std::io::Result<Pipe> {
    std::fs::OpenOptions::new().read(true).write(true).open(path)
}

#[cfg(unix)]
fn open_pipe(path: &std::path::Path) -> std::io::Result<Pipe> {
    let sock = Pipe::connect(path)?;
    let limit = Some(Duration::from_secs(5));
    sock.set_read_timeout(limit)?;
    sock.set_write_timeout(limit)?;
    Ok(sock)
}

#[cfg(windows)]
fn peek_available(pipe: &Pipe) -> std::io::Result<u32> {
    use std::os::windows::io::AsRawHandle;

    #[link(name = "kernel32")]
    extern "system" {
        fn PeekNamedPipe(
            hNamedPipe: *mut std::ffi::c_void,
            lpBuffer: *mut u8,
            nBufferSize: u32,
            lpBytesRead: *mut u32,
            lpTotalBytesAvail: *mut u32,
            lpBytesLeftThisMessage: *mut u32,
        ) -> i32;
    }

    let mut avail: u32 = 0;
    let ok = unsafe {
        PeekNamedPipe(
            pipe.as_raw_handle(),
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            &mut avail,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(avail)
    }
}

/// Discord answers every SET_ACTIVITY frame. On Windows, unread replies eventually fill the
/// named pipe buffer and make WriteFile block forever. Drain any queued bytes via PeekNamedPipe.
#[cfg(windows)]
fn drain_replies(pipe: &mut Pipe) -> std::io::Result<()> {
    let mut buf = [0u8; 4096];
    loop {
        let avail = peek_available(pipe)?;
        if avail == 0 {
            return Ok(());
        }
        let to_read = (avail as usize).min(buf.len());
        let n = pipe.read(&mut buf[..to_read])?;
        if n == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
    }
}

#[cfg(all(not(unix), not(windows)))]
fn drain_replies(_pipe: &mut Pipe) -> std::io::Result<()> {
    Ok(())
}

/// Discord answers every update. Throw the answers away before they fill the socket, and notice
/// when Discord has closed it.
#[cfg(unix)]
fn drain_replies(pipe: &mut Pipe) -> std::io::Result<()> {
    pipe.set_nonblocking(true)?;
    let mut buf = [0u8; 4096];
    let res = loop {
        match pipe.read(&mut buf) {
            Ok(0) => break Err(std::io::ErrorKind::UnexpectedEof.into()),
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => break Err(e),
        }
    };
    pipe.set_nonblocking(false)?;
    res
}

fn write_frame(f: &mut Pipe, op: u32, payload: &str) -> std::io::Result<()> {
    let bytes = payload.as_bytes();
    f.write_all(&op.to_le_bytes())?;
    f.write_all(&(bytes.len() as u32).to_le_bytes())?;
    f.write_all(bytes)?;
    f.flush()
}

fn read_frame(f: &mut Pipe) -> std::io::Result<String> {
    let mut header = [0u8; 8];
    f.read_exact(&mut header)?;
    let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if len > 1_048_576 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "frame too large",
        ));
    }
    let mut buf = vec![0u8; len];
    f.read_exact(&mut buf)?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

#[cfg(windows)]
fn read_frame_with_timeout(f: &mut Pipe, timeout: Duration) -> std::io::Result<String> {
    let start = Instant::now();
    while peek_available(f)? < 8 {
        if start.elapsed() >= timeout {
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "discord handshake timed out",
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    read_frame(f)
}

#[cfg(not(windows))]
fn read_frame_with_timeout(f: &mut Pipe, _timeout: Duration) -> std::io::Result<String> {
    read_frame(f)
}
