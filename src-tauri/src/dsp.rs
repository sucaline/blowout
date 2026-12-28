//! Native Rust DSP presets, parameter validation, clipping curve generation, and URL/input routing.

use serde::{Deserialize, Serialize};

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DspParams {
    pub on: bool,
    pub bass: f32,
    pub freq: f32,
    pub loud: f32,
    pub clip: String,
    pub out: f32,
    pub speed: f32,
    pub keep_pitch: bool,
}

impl Default for DspParams {
    fn default() -> Self {
        Self {
            on: false,
            bass: 0.0,
            freq: 120.0,
            loud: 0.0,
            clip: "hard".to_string(),
            out: 1.0,
            speed: 1.0,
            keep_pitch: true,
        }
    }
}

impl DspParams {
    pub fn clamped(mut self) -> Self {
        self.bass = self.bass.clamp(-24.0, 40.0);
        self.freq = self.freq.clamp(40.0, 300.0);
        self.loud = self.loud.clamp(-24.0, 40.0);
        self.out = self.out.clamp(0.0, 2.0);
        self.speed = self.speed.clamp(0.25, 4.0);
        if !matches!(self.clip.as_str(), "hard" | "soft" | "square") {
            self.clip = "hard".to_string();
        }
        self
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct DspPreset {
    pub id: &'static str,
    pub name: &'static str,
    pub bass: f32,
    pub freq: f32,
    pub loud: f32,
    pub clip: &'static str,
}

pub fn presets() -> Vec<DspPreset> {
    vec![
        DspPreset { id: "warm", name: "Warm", bass: 10.0, freq: 130.0, loud: 4.0, clip: "soft" },
        DspPreset { id: "boosted", name: "Boosted", bass: 20.0, freq: 120.0, loud: 12.0, clip: "hard" },
        DspPreset { id: "fried", name: "Fried", bass: 30.0, freq: 140.0, loud: 24.0, clip: "hard" },
        DspPreset { id: "earrape", name: "Earrape", bass: 40.0, freq: 180.0, loud: 38.0, clip: "square" },
    ]
}

/// Generate a waveshaper lookup table matching Web Audio's `WaveShaperNode.curve`.
#[allow(dead_code)]
pub fn clip_curve(kind: &str, samples: usize) -> Vec<f32> {
    if kind == "hard" {
        return vec![-1.0, 1.0];
    }
    let n = samples.max(3);
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let x = (i as f32 / (n - 1) as f32) * 2.0 - 1.0;
        let y = match kind {
            "soft" => {
                let a = x.abs();
                let shaped = if a <= 0.5 {
                    a
                } else {
                    0.5 + 0.4 * ((a - 0.5) / 0.4).tanh()
                };
                x.signum() * shaped
            }
            "square" => (40.0 * x).tanh(),
            _ => x,
        };
        out.push(y);
    }
    out
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ResolvedInput {
    YtHome,
    YtWatch {
        #[serde(rename = "videoId")]
        video_id: String,
    },
    YtSearch {
        query: String,
    },
    YtmHome,
    YtmPlay {
        #[serde(rename = "videoId")]
        video_id: String,
        #[serde(rename = "playlistId")]
        playlist_id: String,
    },
    YtmSearch {
        query: String,
    },
    Url {
        url: String,
    },
}

fn extract_query_param(url: &str, key: &str) -> Option<String> {
    let (_, query) = url.split_once('?')?;
    let query = query.split('#').next().unwrap_or(query);
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k.eq_ignore_ascii_case(key) && !v.is_empty() {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn is_valid_yt_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn extract_yt_video_id(raw: &str) -> Option<String> {
    if let Some(v) = extract_query_param(raw, "v") {
        if is_valid_yt_id(&v) {
            return Some(v);
        }
    }
    let low = raw.to_ascii_lowercase();
    if let Some(idx) = low.find("youtu.be/") {
        let rest = &raw[idx + 9..];
        let id = rest.split(['?', '&', '#', '/']).next().unwrap_or("");
        if is_valid_yt_id(id) {
            return Some(id.to_string());
        }
    }
    None
}

fn looks_like_url(s: &str) -> bool {
    let low = s.to_ascii_lowercase();
    if low.starts_with("http://") || low.starts_with("https://") || low.starts_with("spotify:") {
        return true;
    }
    if s.contains(' ') {
        return false;
    }
    let host = s.split('/').next().unwrap_or("");
    host.contains('.') && host.split('.').all(|part| !part.is_empty())
}

pub fn resolve_input(raw: &str, active_view: &str, yt_in_app: bool, ytm_in_app: bool) -> Option<ResolvedInput> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let low = s.to_ascii_lowercase();
    let is_url = looks_like_url(s);

    if yt_in_app {
        if low == "https://www.youtube.com/"
            || low == "https://www.youtube.com"
            || low == "https://youtube.com/"
            || low == "https://youtube.com"
            || low == "https://m.youtube.com/"
        {
            return Some(ResolvedInput::YtHome);
        }
        if is_url && !low.starts_with("https://music.youtube.com") && !low.starts_with("http://music.youtube.com") {
            if let Some(vid) = extract_yt_video_id(s) {
                return Some(ResolvedInput::YtWatch { video_id: vid });
            }
        }
        if !is_url && active_view == "yt" {
            return Some(ResolvedInput::YtSearch { query: s.to_string() });
        }
    }

    if ytm_in_app {
        if !is_url {
            return Some(ResolvedInput::YtmSearch { query: s.to_string() });
        }
        if low == "https://music.youtube.com/" || low == "https://music.youtube.com" {
            return Some(ResolvedInput::YtmHome);
        }
        if let Some(vid) = extract_yt_video_id(s) {
            let pid = extract_query_param(s, "list").unwrap_or_default();
            return Some(ResolvedInput::YtmPlay { video_id: vid, playlist_id: pid });
        }
    }

    if !is_url && yt_in_app {
        return Some(ResolvedInput::YtSearch { query: s.to_string() });
    }

    if let Some(rest) = s.strip_prefix("spotify:") {
        let mut parts = rest.splitn(2, ':');
        if let (Some(kind), Some(id)) = (parts.next(), parts.next()) {
            return Some(ResolvedInput::Url {
                url: format!("https://open.spotify.com/{kind}/{id}"),
            });
        }
    }
    if low.starts_with("http://") || low.starts_with("https://") {
        return Some(ResolvedInput::Url { url: s.to_string() });
    }
    if is_url {
        return Some(ResolvedInput::Url { url: format!("https://{s}") });
    }
    Some(ResolvedInput::Url {
        url: format!("https://www.youtube.com/results?search_query={}", urlencoding::encode(s)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_youtube_and_ytm_inputs() {
        assert!(matches!(
            resolve_input("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "empty", true, true),
            Some(ResolvedInput::YtWatch { ref video_id }) if video_id == "dQw4w9WgXcQ"
        ));
        assert!(matches!(
            resolve_input("https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD123", "empty", true, true),
            Some(ResolvedInput::YtmPlay { ref video_id, ref playlist_id }) if video_id == "dQw4w9WgXcQ" && playlist_id == "RD123"
        ));
        assert!(matches!(
            resolve_input("lofi beats", "yt", true, true),
            Some(ResolvedInput::YtSearch { ref query }) if query == "lofi beats"
        ));
    }

    #[test]
    fn generates_valid_clip_curves() {
        let soft = clip_curve("soft", 129);
        assert_eq!(soft.len(), 129);
        assert!(soft.first().unwrap().abs() <= 1.0);
        assert!(soft.last().unwrap().abs() <= 1.0);
        assert_eq!(clip_curve("hard", 129), vec![-1.0, 1.0]);
    }
}
