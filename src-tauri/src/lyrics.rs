// Native Rust lyrics lookup (LRCLIB -> NetEase -> lyrics.ovh) and Google Translate with disk cache.
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use tokio::sync::RwLock;

const LRCLIB: &str = "https://lrclib.net/api";
const UA: &str = "BLOWOUT/2.0 (desktop music player)";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricLine {
    pub t: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricsResult {
    pub synced: Option<Vec<LyricLine>>,
    pub plain: String,
    pub instrumental: bool,
    pub matched: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranslateResult {
    pub lines: Vec<String>,
    pub from: String,
}

#[derive(Debug, Deserialize)]
pub struct TrackQuery {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub strict: bool,
}

struct Wanted {
    song: String,
    by: String,
    by_in_title: bool,
    duration: f64,
    tempo: bool,
}

pub struct LyricsService {
    http: reqwest::Client,
    found: RwLock<HashMap<String, LyricsResult>>,
    translations: RwLock<HashMap<String, TranslateResult>>,
    cache_path: PathBuf,
}

impl LyricsService {
    pub fn new(app_data_dir: PathBuf) -> Arc<Self> {
        let cache_path = app_data_dir.join("translations.json");
        let saved: HashMap<String, TranslateResult> = std::fs::read_to_string(&cache_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        let http = reqwest::Client::builder()
            .user_agent(UA)
            .timeout(std::time::Duration::from_secs(12))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Arc::new(Self {
            http,
            found: RwLock::new(HashMap::new()),
            translations: RwLock::new(saved),
            cache_path,
        })
    }

    async fn get_json(&self, url: &str) -> Option<Value> {
        let res = self.http.get(url).send().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        res.json::<Value>().await.ok()
    }

    pub async fn clear_cache(&self) {
        self.found.write().await.clear();
        self.translations.write().await.clear();
        let _ = std::fs::remove_file(&self.cache_path);
    }

    pub async fn get_lyrics(&self, q: TrackQuery) -> Option<LyricsResult> {
        let key = format!("{}|{}|{}|{}", q.title, q.artist, q.duration.round() as i64, q.strict);
        if let Some(hit) = self.found.read().await.get(&key) {
            return Some(hit.clone());
        }
        let hit = self.find(&q).await?;
        self.found.write().await.insert(key, hit.clone());
        Some(hit)
    }

    pub async fn translate(&self, lines: Vec<String>, lang: String) -> Option<TranslateResult> {
        static LANG_RE: OnceLock<Regex> = OnceLock::new();
        let re = LANG_RE.get_or_init(|| Regex::new(r"^[a-z]{2,3}(-[A-Za-z]{2,4})?$").unwrap());
        if !re.is_match(&lang) {
            return None;
        }
        let key = format!("{lang}\n{}", lines.join("\n"));
        if let Some(hit) = self.translations.read().await.get(&key) {
            return Some(hit.clone());
        }

        let mut out = Vec::with_capacity(lines.len());
        let mut from = String::new();
        let mut start = 0;

        while start < lines.len() {
            let mut end = start;
            let mut size = 0usize;
            while end < lines.len() && (end == start || size + lines[end].len() < 1800) {
                size += lines[end].len() + 1;
                end += 1;
            }
            let batch = &lines[start..end];
            let joined = batch.join("\n");
            let url = format!(
                "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl={}&dt=t&q={}",
                urlencoding::encode(&lang),
                urlencoding::encode(&joined)
            );
            let data = self.get_json(&url).await?;
            let segs = data.get(0)?.as_array()?;
            if let Some(src) = data.get(2).and_then(|v| v.as_str()) {
                if !src.is_empty() {
                    from = src.to_string();
                }
            }
            let combined: String = segs
                .iter()
                .filter_map(|s| s.get(0).and_then(|v| v.as_str()))
                .collect();
            let translated: Vec<&str> = combined.split('\n').collect();
            for i in 0..batch.len() {
                out.push(translated.get(i).copied().unwrap_or("").trim().to_string());
            }
            start = end;
        }

        let res = TranslateResult { lines: out, from };
        {
            let mut map = self.translations.write().await;
            map.insert(key, res.clone());
            if let Ok(json) = serde_json::to_string(&*map) {
                if let Some(parent) = self.cache_path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let _ = std::fs::write(&self.cache_path, json);
            }
        }
        Some(res)
    }

    async fn find(&self, q: &TrackQuery) -> Option<LyricsResult> {
        let t = tidy_title(&q.title);
        let a = tidy_artist(&q.artist);
        static SPLIT_RE: OnceLock<Regex> = OnceLock::new();
        let split_re = SPLIT_RE.get_or_init(|| Regex::new(r"\s+[-–—]\s+").unwrap());
        let parts: Vec<&str> = split_re.split(&t).collect();
        let by_in_title = parts.len() == 2;
        let (song, by) = if by_in_title {
            (parts[1].to_string(), parts[0].to_string())
        } else {
            (t.clone(), String::new())
        };
        let wanted = Wanted {
            song: song.clone(),
            by: by.clone(),
            by_in_title,
            duration: q.duration,
            tempo: is_tempo_edit(&q.title),
        };

        if !t.is_empty() {
            if let Some(hit) = self.lrclib_search(&wanted, &a, q.strict, false).await {
                return Some(hit);
            }
            if let Some(hit) = self.lrclib_search(&wanted, &a, q.strict, true).await {
                return Some(hit);
            }
            if let Some(hit) = self.netease_search(&wanted, &a).await {
                return Some(hit);
            }
            if !q.strict {
                let artist_name = if !by.is_empty() { &by } else { &a };
                if let Some(hit) = self.ovh_search(&song, artist_name).await {
                    return Some(hit);
                }
            }
        }
        None
    }

    async fn lrclib_search(&self, wanted: &Wanted, artist: &str, strict: bool, loose: bool) -> Option<LyricsResult> {
        let who = if !wanted.by.is_empty() { wanted.by.as_str() } else { artist };
        let url = if loose {
            let q = format!("{who} {}", wanted.song).trim().to_string();
            format!("{LRCLIB}/search?q={}", urlencoding::encode(&q))
        } else if !who.is_empty() {
            format!(
                "{LRCLIB}/search?track_name={}&artist_name={}",
                urlencoding::encode(&wanted.song),
                urlencoding::encode(who)
            )
        } else {
            format!("{LRCLIB}/search?track_name={}", urlencoding::encode(&wanted.song))
        };

        let items = self.get_json(&url).await?.as_array()?.clone();
        let limit = if strict { 3.0 } else if loose { 12.0 } else { 25.0 };

        let mut candidates: Vec<&Value> = items
            .iter()
            .filter(|r| {
                let has_content = r.get("syncedLyrics").and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty())
                    || r.get("plainLyrics").and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty())
                    || r.get("instrumental").and_then(|v| v.as_bool()).unwrap_or(false);
                if !has_content {
                    return false;
                }
                let name = r.get("trackName").and_then(|v| v.as_str()).unwrap_or("");
                let who_r = r.get("artistName").and_then(|v| v.as_str()).unwrap_or("");
                let dur = r.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
                matches_track(name, who_r, wanted, &[wanted.by.as_str(), artist])
                    && length_ok(dur, wanted, limit)
            })
            .collect();

        candidates.sort_by(|a, b| {
            let sa = a.get("syncedLyrics").and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty());
            let sb = b.get("syncedLyrics").and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty());
            sb.cmp(&sa).then_with(|| {
                let da = (a.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0) - wanted.duration).abs();
                let db = (b.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0) - wanted.duration).abs();
                da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
            })
        });

        let hit = *candidates.first()?;
        let dur = hit.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let synced = hit
            .get("syncedLyrics")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|lrc| fit_lines(parse_lrc(lrc), dur, wanted));
        let plain = hit.get("plainLyrics").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let instrumental = hit.get("instrumental").and_then(|v| v.as_bool()).unwrap_or(false);
        let matched = format!(
            "{} - {}",
            hit.get("artistName").and_then(|v| v.as_str()).unwrap_or(""),
            hit.get("trackName").and_then(|v| v.as_str()).unwrap_or("")
        );
        Some(LyricsResult { synced, plain, instrumental, matched })
    }

    async fn netease_search(&self, wanted: &Wanted, artist: &str) -> Option<LyricsResult> {
        let who = if !wanted.by.is_empty() { wanted.by.as_str() } else { artist };
        let q = format!("{who} {}", wanted.song).trim().to_string();
        let url = format!(
            "https://music.163.com/api/search/get?s={}&type=1&limit=8",
            urlencoding::encode(&q)
        );
        let found = self.get_json(&url).await?;
        let songs = found.get("result")?.get("songs")?.as_array()?;

        let mut named: Vec<&Value> = songs
            .iter()
            .filter(|x| {
                let dur = x.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0) / 1000.0;
                let name = x.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let artists: String = x
                    .get("artists")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|a| a.get("name").and_then(|n| n.as_str()))
                            .collect::<Vec<_>>()
                            .join(" ")
                    })
                    .unwrap_or_default();
                length_ok(dur, wanted, 6.0)
                    && matches_track(name, &artists, wanted, &[wanted.by.as_str(), artist])
            })
            .collect();

        named.sort_by(|a, b| {
            let da = (a.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0) / 1000.0 - wanted.duration).abs();
            let db = (b.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0) / 1000.0 - wanted.duration).abs();
            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
        });

        for song in named {
            let id = song.get("id").and_then(|v| v.as_u64())?;
            let dur = song.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0) / 1000.0;
            let data = self.get_json(&format!("https://music.163.com/api/song/lyric?id={id}&lv=1")).await;
            let lrc = data
                .as_ref()
                .and_then(|d| d.get("lrc"))
                .and_then(|l| l.get("lyric"))
                .and_then(|s| s.as_str());
            if let Some(lrc) = lrc {
                let synced: Vec<LyricLine> = parse_lrc(lrc).into_iter().filter(|l| !l.text.is_empty()).collect();
                if synced.len() > 3 {
                    let artist_0 = song
                        .get("artists")
                        .and_then(|a| a.get(0))
                        .and_then(|a| a.get("name"))
                        .and_then(|n| n.as_str())
                        .unwrap_or("");
                    let name = song.get("name").and_then(|n| n.as_str()).unwrap_or("");
                    return Some(LyricsResult {
                        synced: Some(fit_lines(synced, dur, wanted)),
                        plain: String::new(),
                        instrumental: false,
                        matched: format!("{artist_0} - {name}"),
                    });
                }
            }
        }
        None
    }

    async fn ovh_search(&self, title: &str, artist: &str) -> Option<LyricsResult> {
        if artist.is_empty() || title.is_empty() {
            return None;
        }
        let url = format!(
            "https://api.lyrics.ovh/v1/{}/{}",
            urlencoding::encode(artist),
            urlencoding::encode(title)
        );
        let data = self.get_json(&url).await?;
        let raw = data.get("lyrics")?.as_str()?;
        static PAROLES_RE: OnceLock<Regex> = OnceLock::new();
        let re = PAROLES_RE.get_or_init(|| Regex::new(r"^Paroles de la chanson[^\n]*\n").unwrap());
        let plain = re.replace(raw, "").replace('\r', "").trim().to_string();
        if plain.is_empty() {
            return None;
        }
        Some(LyricsResult {
            synced: None,
            plain,
            instrumental: false,
            matched: format!("{artist} - {title}"),
        })
    }
}

fn parse_lrc(text: &str) -> Vec<LyricLine> {
    static LRC_RE: OnceLock<Regex> = OnceLock::new();
    let re = LRC_RE.get_or_init(|| Regex::new(r"^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$").unwrap());
    let mut lines = Vec::new();
    for raw in text.lines() {
        if let Some(cap) = re.captures(raw.trim()) {
            let min: f64 = cap[1].parse().unwrap_or(0.0);
            let sec: f64 = cap[2].parse().unwrap_or(0.0);
            lines.push(LyricLine {
                t: min * 60.0 + sec,
                text: cap[3].to_string(),
            });
        }
    }
    lines
}

fn is_tempo_edit(title: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b(sped[\s-]*up|speed(ed)?[\s-]*up|slow(ed)?|nightcore|daycore|reverb(ed)?|pitched|chipmunk|8d|[01]\.\d+x)\b").unwrap()
    })
    .is_match(title)
}

fn tidy_title(title: &str) -> String {
    static CLUTTER_RE: OnceLock<Regex> = OnceLock::new();
    static FEAT_RE: OnceLock<Regex> = OnceLock::new();
    let re = CLUTTER_RE.get_or_init(|| {
        Regex::new(r"(?i)\s*[(\[][^)\]]*\b(official|video|audio|lyrics?|visuali[sz]er|remaster(ed)?|hd|4k|mv|explicit|sped[\s-]*up|speed(ed)?[\s-]*up|slow(ed)?|nightcore|daycore|reverb(ed)?|pitched|8d|tiktok|[01]\.\d+x)\b[^)\]]*[)\]]").unwrap()
    });
    let feat = FEAT_RE.get_or_init(|| {
        Regex::new(r"(?i)\s*[(\[]\s*(?:ft\.?|feat\.?|featuring)\b[^)\]]*[)\]]").unwrap()
    });
    // Strip trailing pipe metadata such as " | Official Audio" or " || Slowed + Reverb"
    let head = title.split('|').next().unwrap_or(title);
    let step1 = re.replace_all(head, "");
    let step2 = feat.replace_all(&step1, "");
    step2.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn tidy_artist(artist: &str) -> String {
    static TOPIC_RE: OnceLock<Regex> = OnceLock::new();
    static VEVO_RE: OnceLock<Regex> = OnceLock::new();
    let t = TOPIC_RE.get_or_init(|| Regex::new(r"(?i)\s*-\s*Topic$").unwrap());
    let v = VEVO_RE.get_or_init(|| Regex::new(r"(?i)VEVO$").unwrap());
    let s = t.replace(artist, "");
    v.replace(&s, "").trim().to_string()
}

fn norm(s: &str) -> String {
    static BRACKET_RE: OnceLock<Regex> = OnceLock::new();
    static NONALNUM_RE: OnceLock<Regex> = OnceLock::new();
    let br = BRACKET_RE.get_or_init(|| Regex::new(r"[(\[].*?[)\]]").unwrap());
    let na = NONALNUM_RE.get_or_init(|| Regex::new(r"[^\p{L}\p{N}\s]").unwrap());
    let lower = s.to_lowercase();
    let step1 = br.replace_all(&lower, " ");
    let step2 = na.replace_all(&step1, " ");
    step2.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn similar(a: &str, b: &str) -> bool {
    let x = norm(a);
    let y = norm(b);
    if x.is_empty() || y.is_empty() {
        return false;
    }
    if x == y {
        return true;
    }
    if x.len().min(y.len()) >= 4 && (x.contains(&y) || y.contains(&x)) {
        return true;
    }
    let wa: HashSet<&str> = x.split(' ').collect();
    let wb: HashSet<&str> = y.split(' ').collect();
    let common = wa.intersection(&wb).count();
    let min_sz = wa.len().min(wb.len());
    min_sz >= 2 && common >= 1 && (common as f64 / min_sz as f64) >= 0.6
}

fn matches_track(name: &str, who: &str, wanted: &Wanted, ids: &[&str]) -> bool {
    if !similar(name, &wanted.song) {
        return false;
    }
    if norm(name) == norm(&wanted.song) && !wanted.by_in_title {
        return true;
    }
    ids.iter().filter(|id| !id.is_empty()).any(|id| similar(who, id))
}

fn length_ok(candidate: f64, wanted: &Wanted, limit: f64) -> bool {
    if wanted.duration <= 0.0 || candidate <= 0.0 {
        return true;
    }
    if wanted.tempo {
        let ratio = candidate / wanted.duration;
        return ratio > 0.5 && ratio < 2.0;
    }
    (candidate - wanted.duration).abs() <= limit
}

fn fit_lines(lines: Vec<LyricLine>, from: f64, wanted: &Wanted) -> Vec<LyricLine> {
    if !wanted.tempo || from <= 0.0 || wanted.duration <= 0.0 {
        return lines;
    }
    let k = wanted.duration / from;
    // Only rescale timestamps for genuine tempo edits (slowed/sped-up/nightcore);
    // normal songs with longer/shorter video intros/outros still play at 1.0x speed.
    if (k - 1.0).abs() > 0.04 && k > 0.5 && k < 2.0 {
        lines.into_iter().map(|mut l| { l.t *= k; l }).collect()
    } else {
        lines
    }
}
