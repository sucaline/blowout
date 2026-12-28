//! Native Rust parsers for YouTube and YouTube Music Innertube JSON responses.
//! Replaces the large recursive JSON tree walkers previously running in `guest.js`.

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;

fn runs_text(obj: Option<&Value>) -> String {
    let Some(v) = obj else {
        return String::new();
    };
    if let Some(s) = v.as_str() {
        return s.to_string();
    }
    if let Some(s) = v.get("simpleText").and_then(Value::as_str) {
        return s.to_string();
    }
    if let Some(runs) = v.get("runs").and_then(Value::as_array) {
        let mut out = String::new();
        for r in runs {
            if let Some(t) = r.get("text").and_then(Value::as_str) {
                out.push_str(t);
            }
        }
        return out;
    }
    String::new()
}

fn best_thumb(obj: Option<&Value>) -> String {
    let Some(v) = obj else {
        return String::new();
    };
    let list = v
        .get("thumbnails")
        .or_else(|| v.pointer("/musicThumbnailRenderer/thumbnail/thumbnails"))
        .or_else(|| v.pointer("/croppedSquareThumbnailRenderer/thumbnail/thumbnails"))
        .and_then(Value::as_array);
    let Some(list) = list else {
        return String::new();
    };
    let mut best_url = "";
    let mut best_w = 0_u64;
    for t in list {
        let w = t.get("width").and_then(Value::as_u64).unwrap_or(0);
        if let Some(u) = t.get("url").and_then(Value::as_str) {
            if best_url.is_empty() || w >= best_w {
                best_w = w;
                best_url = u;
            }
        }
    }
    best_url.to_string()
}

fn yt_thumb_from_sources(obj: Option<&Value>, video_id: &str) -> String {
    let t = best_thumb(obj);
    if !t.is_empty() {
        return if t.starts_with("//") {
            format!("https:{t}")
        } else {
            t
        };
    }
    if let Some(v) = obj {
        let sources = v
            .pointer("/image/sources")
            .or_else(|| v.get("sources"))
            .or_else(|| v.pointer("/thumbnailViewModel/image/sources"))
            .and_then(Value::as_array);
        if let Some(sources) = sources {
            let mut best_url = "";
            let mut best_w = 0_u64;
            for s in sources {
                let w = s.get("width").and_then(Value::as_u64).unwrap_or(0);
                if let Some(u) = s.get("url").and_then(Value::as_str) {
                    if best_url.is_empty() || w >= best_w {
                        best_w = w;
                        best_url = u;
                    }
                }
            }
            if !best_url.is_empty() {
                return if best_url.starts_with("//") {
                    format!("https:{best_url}")
                } else {
                    best_url.to_string()
                };
            }
        }
    }
    if !video_id.is_empty() {
        format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg")
    } else {
        String::new()
    }
}

fn find_endpoint<'a>(node: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    let v = node?;
    match v {
        Value::Object(map) => {
            if let Some(hit) = map.get(key) {
                return Some(hit);
            }
            for child in map.values() {
                if let Some(hit) = find_endpoint(Some(child), key) {
                    return Some(hit);
                }
            }
            None
        }
        Value::Array(arr) => {
            for child in arr {
                if let Some(hit) = find_endpoint(Some(child), key) {
                    return Some(hit);
                }
            }
            None
        }
        _ => None,
    }
}

fn is_duration_token(s: &str) -> bool {
    let parts: Vec<&str> = s.split(':').collect();
    (parts.len() == 2 || parts.len() == 3)
        && parts.iter().all(|p| !p.is_empty() && p.len() <= 2 && p.bytes().all(|b| b.is_ascii_digit()))
}

fn is_ytm_meta_label(s: &str) -> bool {
    let low = s.to_ascii_lowercase();
    matches!(low.as_str(), "song" | "video" | "single" | "ep" | "album" | "playlist")
        || low.ends_with(" plays")
        || low.ends_with(" views")
        || low.ends_with(" songs")
        || low.ends_with(" song")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtmItem {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub video_id: String,
    pub playlist_id: String,
    pub browse_id: String,
    pub title: String,
    pub subtitle: String,
    pub art: String,
    pub duration: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub liked: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub selected: bool,
}

fn parse_two_row(r: &Value) -> Option<YtmItem> {
    let title = runs_text(r.get("title")).trim().to_string();
    if title.is_empty() {
        return None;
    }
    let subtitle = runs_text(r.get("subtitle")).trim().to_string();
    let art = best_thumb(r.get("thumbnailRenderer"));
    let nav = r.get("navigationEndpoint");
    let watch = nav
        .and_then(|n| n.get("watchEndpoint"))
        .or_else(|| find_endpoint(r.get("thumbnailOverlay"), "watchEndpoint"));
    let watch_pl = nav
        .and_then(|n| n.get("watchPlaylistEndpoint"))
        .or_else(|| find_endpoint(r.get("thumbnailOverlay"), "watchPlaylistEndpoint"));
    let browse = nav.and_then(|n| n.get("browseEndpoint"));

    if let Some(vid) = watch.and_then(|w| w.get("videoId")).and_then(Value::as_str) {
        if !vid.is_empty() {
            return Some(YtmItem {
                kind: "song",
                video_id: vid.to_string(),
                playlist_id: watch
                    .and_then(|w| w.get("playlistId"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                browse_id: String::new(),
                title,
                subtitle,
                art,
                duration: String::new(),
                liked: false,
                selected: false,
            });
        }
    }
    if let Some(bid) = browse.and_then(|b| b.get("browseId")).and_then(Value::as_str) {
        if !bid.is_empty() {
            let pid = watch_pl
                .and_then(|w| w.get("playlistId"))
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| bid.strip_prefix("VL").unwrap_or("").to_string());
            return Some(YtmItem {
                kind: "collection",
                video_id: String::new(),
                playlist_id: pid,
                browse_id: bid.to_string(),
                title,
                subtitle,
                art,
                duration: String::new(),
                liked: false,
                selected: false,
            });
        }
    }
    if let Some(pid) = watch_pl.and_then(|w| w.get("playlistId")).and_then(Value::as_str) {
        if !pid.is_empty() {
            return Some(YtmItem {
                kind: "collection",
                video_id: String::new(),
                playlist_id: pid.to_string(),
                browse_id: format!("VL{pid}"),
                title,
                subtitle,
                art,
                duration: String::new(),
                liked: false,
                selected: false,
            });
        }
    }
    None
}

fn parse_list_item(r: &Value, fallback_playlist_id: &str) -> Option<YtmItem> {
    let cols = r.get("flexColumns").and_then(Value::as_array);
    let col_text = |i: usize| {
        cols.and_then(|c| c.get(i))
            .and_then(|c| c.pointer("/musicResponsiveListItemFlexColumnRenderer/text"))
    };
    let col0 = col_text(0);
    let col1 = col_text(1);
    let col2 = col_text(2);
    let title = runs_text(col0).trim().to_string();
    if title.is_empty() {
        return None;
    }

    let mut duration = runs_text(
        r.get("fixedColumns")
            .and_then(Value::as_array)
            .and_then(|f| f.first())
            .and_then(|f| f.pointer("/musicResponsiveListItemFixedColumnRenderer/text")),
    )
    .trim()
    .to_string();

    let mut artist_parts: Vec<String> = Vec::new();
    if let Some(runs) = col1.and_then(|c| c.get("runs")).and_then(Value::as_array) {
        for x in runs {
            let part = x.get("text").and_then(Value::as_str).unwrap_or("").trim();
            if part.is_empty() || part == "•" {
                continue;
            }
            if is_duration_token(part) {
                if duration.is_empty() {
                    duration = part.to_string();
                }
            } else if !is_ytm_meta_label(part) {
                artist_parts.push(part.to_string());
            }
        }
    }
    let artist = if !artist_parts.is_empty() {
        artist_parts.into_iter().take(2).collect::<Vec<_>>().join(" · ")
    } else {
        runs_text(col2).trim().to_string()
    };
    let art = best_thumb(r.get("thumbnail"));

    let watch_ep = r
        .pointer("/navigationEndpoint/watchEndpoint")
        .or_else(|| find_endpoint(r.get("overlay"), "watchEndpoint"))
        .or_else(|| find_endpoint(col0, "watchEndpoint"));

    let video_id = r
        .pointer("/playlistItemData/videoId")
        .and_then(Value::as_str)
        .or_else(|| watch_ep.and_then(|w| w.get("videoId")).and_then(Value::as_str))
        .unwrap_or("");

    if !video_id.is_empty() {
        let playlist_id = watch_ep
            .and_then(|w| w.get("playlistId"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback_playlist_id)
            .to_string();
        return Some(YtmItem {
            kind: "song",
            video_id: video_id.to_string(),
            playlist_id,
            browse_id: String::new(),
            title,
            subtitle: artist,
            art,
            duration,
            liked: false,
            selected: false,
        });
    }

    let browse_ep = r
        .pointer("/navigationEndpoint/browseEndpoint")
        .or_else(|| find_endpoint(col0, "browseEndpoint"));
    if let Some(bid) = browse_ep.and_then(|b| b.get("browseId")).and_then(Value::as_str) {
        if !bid.is_empty() {
            let pid = find_endpoint(r.get("overlay"), "watchPlaylistEndpoint")
                .and_then(|w| w.get("playlistId"))
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| bid.strip_prefix("VL").unwrap_or("").to_string());
            let sub = if artist.is_empty() {
                runs_text(col1).trim().to_string()
            } else {
                artist
            };
            return Some(YtmItem {
                kind: "collection",
                video_id: String::new(),
                playlist_id: pid,
                browse_id: bid.to_string(),
                title,
                subtitle: sub,
                art,
                duration: String::new(),
                liked: false,
                selected: false,
            });
        }
    }
    None
}

pub fn parse_ytm_home(data: &Value) -> Value {
    let mut sections: Vec<Value> = Vec::new();
    fn walk(n: &Value, sections: &mut Vec<Value>) {
        if sections.len() >= 8 {
            return;
        }
        match n {
            Value::Object(map) => {
                if let Some(s) = map.get("musicCarouselShelfRenderer") {
                    let title = runs_text(s.pointer("/header/musicCarouselShelfBasicHeaderRenderer/title"))
                        .trim()
                        .to_string();
                    let title = if title.is_empty() { "Picks for you".to_string() } else { title };
                    let mut items = Vec::new();
                    if let Some(contents) = s.get("contents").and_then(Value::as_array) {
                        for c in contents {
                            let item = c
                                .get("musicTwoRowItemRenderer")
                                .and_then(parse_two_row)
                                .or_else(|| {
                                    c.get("musicResponsiveListItemRenderer")
                                        .and_then(|r| parse_list_item(r, ""))
                                });
                            if let Some(it) = item {
                                items.push(it);
                                if items.len() >= 18 {
                                    break;
                                }
                            }
                        }
                    }
                    if !items.is_empty() {
                        sections.push(json!({ "title": title, "items": items }));
                    }
                    return;
                }
                if let Some(s) = map.get("musicShelfRenderer") {
                    let title = runs_text(s.get("title")).trim().to_string();
                    let title = if title.is_empty() { "Songs".to_string() } else { title };
                    let mut items = Vec::new();
                    if let Some(contents) = s.get("contents").and_then(Value::as_array) {
                        for c in contents {
                            if let Some(it) = c
                                .get("musicResponsiveListItemRenderer")
                                .and_then(|r| parse_list_item(r, ""))
                            {
                                items.push(it);
                                if items.len() >= 18 {
                                    break;
                                }
                            }
                        }
                    }
                    if !items.is_empty() {
                        sections.push(json!({ "title": title, "items": items }));
                    }
                    return;
                }
                for v in map.values() {
                    walk(v, sections);
                }
            }
            Value::Array(arr) => {
                for x in arr {
                    walk(x, sections);
                }
            }
            _ => {}
        }
    }
    walk(data, &mut sections);
    json!({ "sections": sections })
}

pub fn parse_ytm_library(data: &Value) -> Value {
    let mut items: Vec<YtmItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut add = |it: YtmItem| {
        let key = if !it.browse_id.is_empty() {
            it.browse_id.clone()
        } else if !it.playlist_id.is_empty() {
            it.playlist_id.clone()
        } else {
            it.video_id.clone()
        };
        if !key.is_empty() && seen.insert(key) {
            items.push(it);
        }
    };
    add(YtmItem {
        kind: "collection",
        browse_id: "VLLM".to_string(),
        playlist_id: "LM".to_string(),
        video_id: String::new(),
        title: "Liked Music".to_string(),
        subtitle: "Your liked songs".to_string(),
        art: String::new(),
        duration: String::new(),
        liked: true,
        selected: false,
    });
    fn walk(n: &Value, add: &mut impl FnMut(YtmItem)) {
        match n {
            Value::Object(map) => {
                if let Some(r) = map.get("musicTwoRowItemRenderer") {
                    if let Some(it) = parse_two_row(r) {
                        if !it.browse_id.is_empty()
                            && it.browse_id != "FEmusic_library_privately_owned_tracks"
                        {
                            add(it);
                        }
                    }
                    return;
                }
                if let Some(r) = map.get("musicResponsiveListItemRenderer") {
                    if let Some(it) = parse_list_item(r, "") {
                        add(it);
                    }
                    return;
                }
                for v in map.values() {
                    walk(v, add);
                }
            }
            Value::Array(arr) => {
                for x in arr {
                    walk(x, add);
                }
            }
            _ => {}
        }
    }
    walk(data, &mut add);
    json!({ "items": items })
}

pub fn parse_ytm_playlist(data: &Value, browse_id: &str) -> Value {
    let mut title = String::new();
    let mut subtitle = String::new();
    let mut art = String::new();
    let mut playlist_id = browse_id.strip_prefix("VL").unwrap_or("").to_string();
    let mut tracks: Vec<YtmItem> = Vec::new();

    fn walk(
        n: &Value,
        title: &mut String,
        subtitle: &mut String,
        art: &mut String,
        playlist_id: &mut String,
        tracks: &mut Vec<YtmItem>,
    ) {
        match n {
            Value::Object(map) => {
                let hdr = map
                    .get("musicResponsiveHeaderRenderer")
                    .or_else(|| map.get("musicDetailHeaderRenderer"));
                if let Some(h) = hdr {
                    if title.is_empty() {
                        *title = runs_text(h.get("title")).trim().to_string();
                        let s1 = runs_text(h.get("subtitle")).trim().to_string();
                        let s2 = runs_text(h.get("secondSubtitle")).trim().to_string();
                        *subtitle = [s1, s2]
                            .into_iter()
                            .filter(|s| !s.is_empty())
                            .collect::<Vec<_>>()
                            .join(" · ");
                        *art = best_thumb(h.get("thumbnail"));
                        let wp = find_endpoint(Some(h), "watchPlaylistEndpoint")
                            .or_else(|| find_endpoint(Some(h), "watchEndpoint"));
                        if let Some(pid) = wp.and_then(|w| w.get("playlistId")).and_then(Value::as_str) {
                            if !pid.is_empty() {
                                *playlist_id = pid.to_string();
                            }
                        }
                    }
                }
                if let Some(r) = map.get("musicResponsiveListItemRenderer") {
                    if let Some(it) = parse_list_item(r, playlist_id) {
                        if !it.video_id.is_empty() {
                            tracks.push(it);
                        }
                    }
                    return;
                }
                for v in map.values() {
                    walk(v, title, subtitle, art, playlist_id, tracks);
                }
            }
            Value::Array(arr) => {
                for x in arr {
                    walk(x, title, subtitle, art, playlist_id, tracks);
                }
            }
            _ => {}
        }
    }

    walk(data, &mut title, &mut subtitle, &mut art, &mut playlist_id, &mut tracks);
    json!({
        "title": if title.is_empty() { "Playlist" } else { &title },
        "subtitle": subtitle,
        "art": art,
        "playlistId": playlist_id,
        "tracks": tracks,
    })
}

pub fn parse_ytm_search(data: &Value) -> Value {
    let mut songs: Vec<YtmItem> = Vec::new();
    let mut collections: Vec<YtmItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    let mut add = |it: YtmItem| {
        let key = if !it.video_id.is_empty() {
            it.video_id.clone()
        } else {
            it.browse_id.clone()
        };
        if key.is_empty() || !seen.insert(key) {
            return;
        }
        if it.kind == "song" && !it.video_id.is_empty() {
            if songs.len() < 24 {
                songs.push(it);
            }
        } else if !it.browse_id.is_empty() && collections.len() < 12 {
            collections.push(it);
        }
    };

    fn walk(n: &Value, add: &mut impl FnMut(YtmItem)) {
        match n {
            Value::Object(map) => {
                if let Some(c) = map.get("musicCardShelfRenderer") {
                    let title = runs_text(c.get("title")).trim().to_string();
                    let subtitle = runs_text(c.get("subtitle")).trim().to_string();
                    let art = best_thumb(c.get("thumbnail"));
                    let w = find_endpoint(c.get("onTap"), "watchEndpoint")
                        .or_else(|| find_endpoint(c.get("buttons"), "watchEndpoint"));
                    let b = find_endpoint(c.get("onTap"), "browseEndpoint");
                    if let Some(vid) = w.and_then(|x| x.get("videoId")).and_then(Value::as_str) {
                        if !vid.is_empty() && !title.is_empty() {
                            add(YtmItem {
                                kind: "song",
                                video_id: vid.to_string(),
                                playlist_id: w
                                    .and_then(|x| x.get("playlistId"))
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string(),
                                browse_id: String::new(),
                                title: title.clone(),
                                subtitle: subtitle.clone(),
                                art: art.clone(),
                                duration: String::new(),
                                liked: false,
                                selected: false,
                            });
                        }
                    } else if let Some(bid) = b.and_then(|x| x.get("browseId")).and_then(Value::as_str) {
                        if !bid.is_empty() && !title.is_empty() {
                            add(YtmItem {
                                kind: "collection",
                                video_id: String::new(),
                                playlist_id: bid.strip_prefix("VL").unwrap_or("").to_string(),
                                browse_id: bid.to_string(),
                                title,
                                subtitle,
                                art,
                                duration: String::new(),
                                liked: false,
                                selected: false,
                            });
                        }
                    }
                    if let Some(contents) = c.get("contents").and_then(Value::as_array) {
                        for x in contents {
                            walk(x, add);
                        }
                    }
                    return;
                }
                if let Some(r) = map.get("musicResponsiveListItemRenderer") {
                    if let Some(it) = parse_list_item(r, "") {
                        add(it);
                    }
                    return;
                }
                if let Some(r) = map.get("musicTwoRowItemRenderer") {
                    if let Some(it) = parse_two_row(r) {
                        add(it);
                    }
                    return;
                }
                for v in map.values() {
                    walk(v, add);
                }
            }
            Value::Array(arr) => {
                for x in arr {
                    walk(x, add);
                }
            }
            _ => {}
        }
    }

    walk(data, &mut add);
    json!({ "songs": songs, "collections": collections })
}

pub fn parse_ytm_queue(data: &Value) -> Value {
    let mut items: Vec<YtmItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    fn walk(n: &Value, items: &mut Vec<YtmItem>, seen: &mut HashSet<String>) {
        if items.len() >= 40 {
            return;
        }
        match n {
            Value::Object(map) => {
                if let Some(r) = map.get("playlistPanelVideoRenderer") {
                    let vid = r
                        .get("videoId")
                        .and_then(Value::as_str)
                        .or_else(|| r.pointer("/navigationEndpoint/watchEndpoint/videoId").and_then(Value::as_str))
                        .unwrap_or("");
                    if !vid.is_empty() && seen.insert(vid.to_string()) {
                        items.push(YtmItem {
                            kind: "song",
                            video_id: vid.to_string(),
                            playlist_id: r
                                .pointer("/navigationEndpoint/watchEndpoint/playlistId")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            browse_id: String::new(),
                            title: runs_text(r.get("title")).trim().to_string(),
                            subtitle: runs_text(r.get("shortBylineText").or_else(|| r.get("longBylineText")))
                                .trim()
                                .to_string(),
                            duration: runs_text(r.get("lengthText")).trim().to_string(),
                            art: best_thumb(r.get("thumbnail")),
                            liked: false,
                            selected: r.get("selected").and_then(Value::as_bool).unwrap_or(false),
                        });
                    }
                    return;
                }
                for v in map.values() {
                    walk(v, items, seen);
                }
            }
            Value::Array(arr) => {
                for x in arr {
                    walk(x, items, seen);
                }
            }
            _ => {}
        }
    }

    walk(data, &mut items, &mut seen);
    json!({ "items": items })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtVideo {
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub channel_avatar: String,
    pub views: String,
    pub published: String,
    pub duration: String,
    pub is_live: bool,
    pub thumb: String,
}

fn parse_yt_video(r: &Value) -> Option<YtVideo> {
    let vid = r
        .get("videoId")
        .and_then(Value::as_str)
        .or_else(|| r.pointer("/navigationEndpoint/watchEndpoint/videoId").and_then(Value::as_str))?;
    if vid.len() != 11 {
        return None;
    }
    let title = runs_text(r.get("title")).trim().to_string();
    if title.is_empty() {
        return None;
    }
    let channel = runs_text(
        r.get("ownerText")
            .or_else(|| r.get("shortBylineText"))
            .or_else(|| r.get("longBylineText")),
    )
    .trim()
    .to_string();
    let views = runs_text(r.get("shortViewCountText").or_else(|| r.get("viewCountText")))
        .trim()
        .to_string();
    let published = runs_text(r.get("publishedTimeText")).trim().to_string();
    let mut duration = runs_text(r.get("lengthText")).trim().to_string();
    if duration.is_empty() {
        if let Some(ovs) = r.get("thumbnailOverlays").and_then(Value::as_array) {
            for ov in ovs {
                let t = runs_text(ov.pointer("/thumbnailOverlayTimeStatusRenderer/text"))
                    .trim()
                    .to_string();
                if !t.is_empty() {
                    duration = t;
                    break;
                }
            }
        }
    }
    let badge_live = r
        .get("badges")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter().any(|b| {
                runs_text(b.pointer("/metadataBadgeRenderer/label"))
                    .to_ascii_lowercase()
                    .contains("live")
            })
        })
        .unwrap_or(false);
    let is_live = duration.to_ascii_lowercase().contains("live") || badge_live;
    let channel_avatar = yt_thumb_from_sources(
        r.pointer("/channelThumbnailSupportedRenderers/channelThumbnailWithLinkRenderer/thumbnail")
            .or_else(|| r.get("channelThumbnail")),
        "",
    );
    let thumb = yt_thumb_from_sources(r.get("thumbnail"), vid);
    Some(YtVideo {
        video_id: vid.to_string(),
        title,
        channel,
        channel_avatar,
        views,
        published,
        duration: if is_live { "LIVE".to_string() } else { duration },
        is_live,
        thumb,
    })
}

fn parse_yt_lockup(l: &Value) -> Option<YtVideo> {
    let vid = l
        .get("contentId")
        .and_then(Value::as_str)
        .or_else(|| {
            find_endpoint(l.get("rendererContext"), "watchEndpoint")
                .and_then(|w| w.get("videoId"))
                .and_then(Value::as_str)
        })?;
    if vid.len() != 11 {
        return None;
    }
    let meta = l.pointer("/metadata/lockupMetadataViewModel")?;
    let title = meta
        .pointer("/title/content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if title.is_empty() {
        return None;
    }
    let mut parts: Vec<String> = Vec::new();
    if let Some(rows) = meta
        .pointer("/metadata/contentMetadataViewModel/metadataRows")
        .and_then(Value::as_array)
    {
        for row in rows {
            if let Some(mp) = row.get("metadataParts").and_then(Value::as_array) {
                for p in mp {
                    if let Some(txt) = p.pointer("/text/content").and_then(Value::as_str) {
                        let clean = txt.trim();
                        if !clean.is_empty() {
                            parts.push(clean.to_string());
                        }
                    }
                }
            }
        }
    }
    let channel = parts.first().cloned().unwrap_or_default();
    let views = parts
        .iter()
        .find(|p| {
            let low = p.to_ascii_lowercase();
            low.contains("views") || low.contains("watching")
        })
        .cloned()
        .or_else(|| parts.get(1).cloned())
        .unwrap_or_default();
    let published = parts
        .iter()
        .find(|p| {
            let low = p.to_ascii_lowercase();
            low.contains("ago") || low.contains("streamed")
        })
        .cloned()
        .or_else(|| parts.get(2).cloned())
        .unwrap_or_default();

    let img_model = l
        .pointer("/contentImage/thumbnailViewModel")
        .or_else(|| {
            l.pointer("/contentImage/collectionThumbnailViewModel/primaryThumbnail/thumbnailViewModel")
        });
    let mut duration = String::new();
    if let Some(ovs) = img_model.and_then(|m| m.get("overlays")).and_then(Value::as_array) {
        for ov in ovs {
            if let Some(t) = ov
                .pointer("/thumbnailBottomOverlayViewModel/badges/0/thumbnailBadgeViewModel/text")
                .and_then(Value::as_str)
            {
                duration = t.to_string();
                break;
            }
        }
    }
    let is_live = duration.to_ascii_lowercase().contains("live");
    let avatar_src =
        meta.pointer("/image/decoratedAvatarViewModel/avatar/avatarViewModel/image");
    let channel_avatar = yt_thumb_from_sources(avatar_src, "");
    let thumb = yt_thumb_from_sources(img_model, vid);
    Some(YtVideo {
        video_id: vid.to_string(),
        title,
        channel,
        channel_avatar,
        views,
        published,
        duration: if is_live { "LIVE".to_string() } else { duration },
        is_live,
        thumb,
    })
}

pub fn parse_yt_feed(data: &Value, limit: usize) -> Value {
    let mut videos: Vec<YtVideo> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    fn walk(n: &Value, limit: usize, videos: &mut Vec<YtVideo>, seen: &mut HashSet<String>) {
        if videos.len() >= limit {
            return;
        }
        match n {
            Value::Object(map) => {
                for key in [
                    "videoRenderer",
                    "gridVideoRenderer",
                    "compactVideoRenderer",
                    "playlistVideoRenderer",
                ] {
                    if let Some(r) = map.get(key) {
                        if let Some(v) = parse_yt_video(r) {
                            if seen.insert(v.video_id.clone()) {
                                videos.push(v);
                            }
                        }
                        return;
                    }
                }
                if let Some(l) = map.get("lockupViewModel") {
                    if let Some(v) = parse_yt_lockup(l) {
                        if seen.insert(v.video_id.clone()) {
                            videos.push(v);
                        }
                    }
                    return;
                }
                for v in map.values() {
                    walk(v, limit, videos, seen);
                }
            }
            Value::Array(arr) => {
                for x in arr {
                    walk(x, limit, videos, seen);
                }
            }
            _ => {}
        }
    }

    walk(data, limit, &mut videos, &mut seen);
    json!({ "videos": videos })
}

pub fn parse_yt_watch_next(data: &Value, video_id: &str) -> Value {
    let mut title = String::new();
    let mut views = String::new();
    let mut date = String::new();
    let mut channel = String::new();
    let mut channel_avatar = String::new();
    let mut subscribers = String::new();
    let mut description = String::new();
    let mut related: Vec<YtVideo> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    if !video_id.is_empty() {
        seen.insert(video_id.to_string());
    }

    #[allow(clippy::too_many_arguments)]
    fn walk(
        n: &Value,
        title: &mut String,
        views: &mut String,
        date: &mut String,
        channel: &mut String,
        channel_avatar: &mut String,
        subscribers: &mut String,
        description: &mut String,
        related: &mut Vec<YtVideo>,
        seen: &mut HashSet<String>,
    ) {
        match n {
            Value::Object(map) => {
                if let Some(p) = map.get("videoPrimaryInfoRenderer") {
                    if title.is_empty() {
                        *title = runs_text(p.get("title")).trim().to_string();
                        *views = runs_text(
                            p.pointer("/viewCount/videoViewCountRenderer/shortViewCount")
                                .or_else(|| p.pointer("/viewCount/videoViewCountRenderer/viewCount")),
                        )
                        .trim()
                        .to_string();
                        *date = runs_text(p.get("relativeDateText").or_else(|| p.get("dateText")))
                            .trim()
                            .to_string();
                    }
                }
                if let Some(s) = map.get("videoSecondaryInfoRenderer") {
                    if channel.is_empty() {
                        if let Some(owner) = s.pointer("/owner/videoOwnerRenderer") {
                            *channel = runs_text(owner.get("title")).trim().to_string();
                            *subscribers = runs_text(owner.get("subscriberCountText")).trim().to_string();
                            *channel_avatar = yt_thumb_from_sources(owner.get("thumbnail"), "");
                        }
                        *description = s
                            .pointer("/attributedDescription/content")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .unwrap_or_else(|| runs_text(s.get("description")).trim().to_string());
                    }
                }
                if let Some(r) = map.get("compactVideoRenderer") {
                    if related.len() < 24 {
                        if let Some(v) = parse_yt_video(r) {
                            if seen.insert(v.video_id.clone()) {
                                related.push(v);
                            }
                        }
                    }
                    return;
                }
                if let Some(l) = map.get("lockupViewModel") {
                    if related.len() < 24 {
                        if let Some(v) = parse_yt_lockup(l) {
                            if seen.insert(v.video_id.clone()) {
                                related.push(v);
                            }
                        }
                    }
                    return;
                }
                for v in map.values() {
                    walk(
                        v,
                        title,
                        views,
                        date,
                        channel,
                        channel_avatar,
                        subscribers,
                        description,
                        related,
                        seen,
                    );
                }
            }
            Value::Array(arr) => {
                for x in arr {
                    walk(
                        x,
                        title,
                        views,
                        date,
                        channel,
                        channel_avatar,
                        subscribers,
                        description,
                        related,
                        seen,
                    );
                }
            }
            _ => {}
        }
    }

    walk(
        data,
        &mut title,
        &mut views,
        &mut date,
        &mut channel,
        &mut channel_avatar,
        &mut subscribers,
        &mut description,
        &mut related,
        &mut seen,
    );

    json!({
        "videoId": video_id,
        "title": title,
        "views": views,
        "date": date,
        "channel": channel,
        "channelAvatar": channel_avatar,
        "subscribers": subscribers,
        "description": description,
        "related": related,
    })
}

/// Transform raw Innertube payloads returned by `guest.js` into clean UI models in Rust.
pub fn parse_rpc_response(action: &str, raw: Value, payload: &Value) -> Value {
    if raw.get("error").is_some() || raw.get("requiresSignIn").and_then(Value::as_bool) == Some(true) {
        return raw;
    }
    let Some(inner) = raw.get("raw") else {
        return raw;
    };
    match action {
        "home" => parse_ytm_home(inner),
        "library" => parse_ytm_library(inner),
        "playlist" => {
            let browse_id = raw
                .get("browseId")
                .and_then(Value::as_str)
                .or_else(|| payload.get("browseId").and_then(Value::as_str))
                .unwrap_or("");
            parse_ytm_playlist(inner, browse_id)
        }
        "search" => parse_ytm_search(inner),
        "queue" => parse_ytm_queue(inner),
        "yt_home" | "yt_subs" | "yt_library" => parse_yt_feed(inner, 36),
        "yt_search" => parse_yt_feed(inner, 30),
        "yt_watch" | "yt_watch_info" => {
            let vid = raw
                .get("videoId")
                .and_then(Value::as_str)
                .or_else(|| payload.get("videoId").and_then(Value::as_str))
                .unwrap_or("");
            parse_yt_watch_next(inner, vid)
        }
        _ => raw,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_youtube_video_and_lockup_renderers() {
        let sample = json!({
            "contents": [
                {
                    "videoRenderer": {
                        "videoId": "dQw4w9WgXcQ",
                        "title": { "runs": [{ "text": "Test Video" }] },
                        "ownerText": { "runs": [{ "text": "Test Channel" }] },
                        "shortViewCountText": { "simpleText": "1.2M views" },
                        "publishedTimeText": { "simpleText": "2 days ago" },
                        "lengthText": { "simpleText": "3:33" }
                    }
                },
                {
                    "lockupViewModel": {
                        "contentId": "abcDEF12345",
                        "metadata": {
                            "lockupMetadataViewModel": {
                                "title": { "content": "Modern Lockup Video" },
                                "metadata": {
                                    "contentMetadataViewModel": {
                                        "metadataRows": [
                                            { "metadataParts": [{ "text": { "content": "Creator" } }] },
                                            { "metadataParts": [{ "text": { "content": "50K views" } }, { "text": { "content": "1 hour ago" } }] }
                                        ]
                                    }
                                }
                            }
                        }
                    }
                }
            ]
        });
        let parsed = parse_yt_feed(&sample, 10);
        let vids = parsed["videos"].as_array().unwrap();
        assert_eq!(vids.len(), 2);
        assert_eq!(vids[0]["videoId"], "dQw4w9WgXcQ");
        assert_eq!(vids[0]["duration"], "3:33");
        assert_eq!(vids[1]["videoId"], "abcDEF12345");
        assert_eq!(vids[1]["channel"], "Creator");
    }

    #[test]
    fn parses_ytm_home_and_library() {
        let home = json!({
            "musicCarouselShelfRenderer": {
                "header": { "musicCarouselShelfBasicHeaderRenderer": { "title": { "runs": [{ "text": "Quick picks" }] } } },
                "contents": [{
                    "musicTwoRowItemRenderer": {
                        "title": { "runs": [{ "text": "Track One" }] },
                        "subtitle": { "runs": [{ "text": "Artist A" }] },
                        "navigationEndpoint": { "watchEndpoint": { "videoId": "12345678901" } }
                    }
                }]
            }
        });
        let parsed = parse_ytm_home(&home);
        assert_eq!(parsed["sections"][0]["title"], "Quick picks");
        assert_eq!(parsed["sections"][0]["items"][0]["videoId"], "12345678901");

        let lib = parse_ytm_library(&json!({}));
        assert_eq!(lib["items"][0]["browseId"], "VLLM");
    }
}
