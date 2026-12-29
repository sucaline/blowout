import Foundation
import SwiftUI
import WebKit
import CryptoKit

struct MediaItem: Identifiable, Equatable {
    let id: String
    var videoId: String
    var playlistId: String
    var browseId: String
    var title: String
    var subtitle: String
    var art: String
    var duration: String
    var isCollection: Bool
    var isYouTubeVideo: Bool
    var isLive: Bool = false
}

struct MediaSection: Identifiable {
    let id: String
    var title: String
    var items: [MediaItem]
}

struct WatchDetails {
    var videoId: String
    var title: String
    var channel: String
    var views: String
    var date: String
    var description: String
    var related: [MediaItem]
}

struct ResolvedStream {
    var url: URL
    var headers: [String: String]
}

/// Pure native URLSession + CryptoKit Innertube client for YouTube Music & YouTube.
/// Zero background WKWebView in memory — WKWebView is only opened modally for Google Sign-In
/// and deallocated immediately once cookies are synced.
@MainActor
final class YouTubeEngine: ObservableObject {
    @Published var signedIn: Bool = false
    @Published var accountName: String = ""
    @Published var ytmHome: [MediaSection] = []
    @Published var ytmLibrary: [MediaItem] = []
    @Published var ytmSearchSongs: [MediaItem] = []
    @Published var ytmQueue: [MediaItem] = []
    @Published var ytHome: [MediaItem] = []
    @Published var ytSubs: [MediaItem] = []
    @Published var ytHistory: [MediaItem] = []
    @Published var ytSearch: [MediaItem] = []
    @Published var activePlaylistTitle: String = ""
    @Published var activePlaylistTracks: [MediaItem] = []
    @Published var watchDetails: WatchDetails?
    @Published var statusError: String?
    @Published var busy: Bool = false

    private var cookieHeader: String = ""
    private var sapisid: String = ""

    private static let ytmContext: [String: Any] = [
        "client": [
            "clientName": "WEB_REMIX",
            "clientVersion": "1.20250219.01.00",
            "hl": "en",
            "gl": "US",
        ]
    ]

    private static let ytWebContext: [String: Any] = [
        "client": [
            "clientName": "WEB",
            "clientVersion": "2.20250219.01.00",
            "hl": "en",
            "gl": "US",
        ]
    ]

    init() {
        Task { await syncCookiesFromWebKit() }
    }

    // MARK: - Persistent Google Cookie Sync

    func syncCookiesFromWebKit() async {
        let store = WKWebsiteDataStore.default().httpCookieStore
        let cookies: [HTTPCookie] = await withCheckedContinuation { cont in
            store.getAllCookies { list in cont.resume(returning: list) }
        }
        let ytCookies = cookies.filter {
            $0.domain.hasSuffix("youtube.com") || $0.domain.hasSuffix("google.com")
        }
        var pairs: [String] = []
        var foundSapisid = ""
        for c in ytCookies {
            if c.domain.hasSuffix("youtube.com") {
                pairs.append("\(c.name)=\(c.value)")
                if c.name == "__Secure-3PAPISID" || (foundSapisid.isEmpty && c.name == "SAPISID") {
                    foundSapisid = c.value
                }
            }
        }
        cookieHeader = pairs.joined(separator: "; ")
        sapisid = foundSapisid
        signedIn = !foundSapisid.isEmpty
        if signedIn {
            accountName = "Google Account"
        } else {
            accountName = ""
        }
    }

    func signOut() async {
        let store = WKWebsiteDataStore.default()
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            store.removeData(ofTypes: types, modifiedSince: .distantPast) { cont.resume() }
        }
        cookieHeader = ""
        sapisid = ""
        signedIn = false
        accountName = ""
        ytmHome = []
        ytmLibrary = []
        ytSubs = []
        ytHistory = []
    }

    private func sapisidAuth(origin: String) -> String? {
        guard !sapisid.isEmpty else { return nil }
        let ts = Int(Date().timeIntervalSince1970)
        let raw = "\(ts) \(sapisid) \(origin)"
        let digest = Insecure.SHA1.hash(data: Data(raw.utf8))
        let hex = digest.map { String(format: "%02x", $0) }.joined()
        return "SAPISIDHASH \(ts)_\(hex)"
    }

    // MARK: - Innertube HTTP

    private func postInnertube(host: String, endpoint: String, body: [String: Any]) async throws -> [String: Any] {
        guard let url = URL(string: "https://\(host)/youtubei/v1/\(endpoint)?prettyPrint=false") else {
            throw URLError(.badURL)
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 15
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("https://\(host)", forHTTPHeaderField: "Origin")
        req.setValue("https://\(host)", forHTTPHeaderField: "X-Origin")
        req.setValue("0", forHTTPHeaderField: "X-Goog-AuthUser")
        req.setValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15", forHTTPHeaderField: "User-Agent")
        if !cookieHeader.isEmpty {
            req.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
        }
        if let auth = sapisidAuth(origin: "https://\(host)") {
            req.setValue(auth, forHTTPHeaderField: "Authorization")
        }
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, resp) = try await URLSession.shared.data(for: req)
        guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            throw NSError(domain: "BLOWOUT", code: code, userInfo: [NSLocalizedDescriptionKey: "HTTP \(code)"])
        }
        return (try JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }

    // MARK: - Direct Stream Resolution (Native AVPlayer, Zero Ads, Zero WebKit)

    func resolveStream(videoId: String, preferVideo: Bool) async -> ResolvedStream? {
        // Use verified mobile Innertube clients WITHOUT web cookies (sending web cookies/SAPISIDHASH
        // to IOS/ANDROID_VR causes YouTube to reject the player request).
        let clients: [(id: String, name: String, version: String, ua: String, clientObj: [String: Any])] = [
            (
                "5", "IOS", "20.10.4",
                "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
                [
                    "clientName": "IOS",
                    "clientVersion": "20.10.4",
                    "deviceMake": "Apple",
                    "deviceModel": "iPhone16,2",
                    "osName": "iPhone",
                    "osVersion": "18.3.2.22D82",
                    "hl": "en",
                    "gl": "US",
                ]
            ),
            (
                "28", "ANDROID_VR", "1.61.48",
                "com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
                [
                    "clientName": "ANDROID_VR",
                    "clientVersion": "1.61.48",
                    "deviceMake": "Oculus",
                    "deviceModel": "Quest 3",
                    "androidSdkVersion": 32,
                    "osName": "Android",
                    "osVersion": "12L",
                    "hl": "en",
                    "gl": "US",
                ]
            ),
        ]

        // Prefer ANDROID_VR first for pure audio (fast M4A) and IOS first for video (HLS 1080p/4K).
        let ordered = preferVideo ? clients : Array(clients.reversed())

        for client in ordered {
            guard let url = URL(string: "https://www.youtube.com/youtubei/v1/player?prettyPrint=false") else { continue }
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.timeoutInterval = 12
            req.httpShouldHandleCookies = false
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue(client.ua, forHTTPHeaderField: "User-Agent")
            req.setValue(client.id, forHTTPHeaderField: "X-YouTube-Client-Name")
            req.setValue(client.version, forHTTPHeaderField: "X-YouTube-Client-Version")

            let payload: [String: Any] = [
                "videoId": videoId,
                "contentCheckOk": true,
                "racyCheckOk": true,
                "context": ["client": client.clientObj],
            ]
            req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
            guard let (data, resp) = try? await URLSession.shared.data(for: req),
                  let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let sd = json["streamingData"] as? [String: Any] else { continue }

            // 1. For YouTube Video mode, prefer HLS manifest (adaptive 1080p/4K + synced audio) or combined MP4
            if preferVideo {
                if let hls = sd["hlsManifestUrl"] as? String, let hlsURL = URL(string: hls) {
                    return ResolvedStream(url: hlsURL, headers: ["User-Agent": client.ua])
                }
                if let formats = sd["formats"] as? [[String: Any]] {
                    let mp4s = formats.filter { (($0["mimeType"] as? String) ?? "").contains("video/mp4") && ($0["url"] as? String) != nil }
                    if let best = mp4s.max(by: { (($0["height"] as? Int) ?? 0) < (($1["height"] as? Int) ?? 0) }),
                       let uStr = best["url"] as? String, let u = URL(string: uStr) {
                        return ResolvedStream(url: u, headers: ["User-Agent": client.ua])
                    }
                }
            }

            // 2. For YouTube Music (audio), pick highest-bitrate M4A (audio/mp4) adaptive stream
            if let adaptive = sd["adaptiveFormats"] as? [[String: Any]] {
                let m4as = adaptive.filter {
                    let mime = ($0["mimeType"] as? String) ?? ""
                    return mime.contains("audio/mp4") && ($0["url"] as? String) != nil
                }
                if let best = m4as.max(by: { (($0["bitrate"] as? Int) ?? 0) < (($1["bitrate"] as? Int) ?? 0) }),
                   let uStr = best["url"] as? String, let u = URL(string: uStr) {
                    return ResolvedStream(url: u, headers: ["User-Agent": client.ua])
                }
            }

            // 3. Fallback to HLS manifest or muxed MP4
            if let hls = sd["hlsManifestUrl"] as? String, let hlsURL = URL(string: hls) {
                return ResolvedStream(url: hlsURL, headers: ["User-Agent": client.ua])
            }
            if let formats = sd["formats"] as? [[String: Any]],
               let first = formats.first(where: { ($0["url"] as? String) != nil }),
               let uStr = first["url"] as? String, let u = URL(string: uStr) {
                return ResolvedStream(url: u, headers: ["User-Agent": client.ua])
            }
        }
        return nil
    }

    // MARK: - YouTube Music Feeds

    func loadYtmHome() async {
        busy = true; statusError = nil
        defer { busy = false }
        do {
            let data = try await postInnertube(host: "music.youtube.com", endpoint: "browse", body: ["context": Self.ytmContext, "browseId": "FEmusic_home"])
            ytmHome = parseYtmHome(data)
        } catch {
            statusError = "Could not load YouTube Music Home: \(error.localizedDescription)"
        }
    }

    func loadYtmLibrary() async {
        busy = true; statusError = nil
        defer { busy = false }
        do {
            let data = try await postInnertube(host: "music.youtube.com", endpoint: "browse", body: ["context": Self.ytmContext, "browseId": "FEmusic_liked_playlists"])
            ytmLibrary = parseYtmLibrary(data)
        } catch {
            statusError = "Could not load Library: \(error.localizedDescription)"
        }
    }

    func loadYtmPlaylist(browseId: String, fallbackTitle: String) async {
        busy = true; statusError = nil
        defer { busy = false }
        do {
            let data = try await postInnertube(host: "music.youtube.com", endpoint: "browse", body: ["context": Self.ytmContext, "browseId": browseId])
            let (title, tracks) = parseYtmPlaylist(data, browseId: browseId)
            activePlaylistTitle = title.isEmpty ? fallbackTitle : title
            activePlaylistTracks = tracks
        } catch {
            statusError = "Could not load playlist: \(error.localizedDescription)"
        }
    }

    func searchYtm(_ query: String) async {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { ytmSearchSongs = []; return }
        busy = true; statusError = nil
        defer { busy = false }
        do {
            let data = try await postInnertube(host: "music.youtube.com", endpoint: "search", body: ["context": Self.ytmContext, "query": q])
            ytmSearchSongs = parseYtmSearch(data)
        } catch {
            statusError = "Search failed: \(error.localizedDescription)"
        }
    }

    func loadYtmQueue(videoId: String, playlistId: String = "") async {
        var body: [String: Any] = ["context": Self.ytmContext, "videoId": videoId, "isAudioOnly": true]
        if !playlistId.isEmpty { body["playlistId"] = playlistId }
        if let data = try? await postInnertube(host: "music.youtube.com", endpoint: "next", body: body) {
            ytmQueue = parseYtmQueue(data)
        }
    }

    // MARK: - YouTube Feeds & Watch

    func loadYtHome() async {
        busy = true; statusError = nil
        defer { busy = false }
        do {
            let data = try await postInnertube(host: "www.youtube.com", endpoint: "browse", body: ["context": Self.ytWebContext, "browseId": "FEwhat_to_watch"])
            ytHome = parseYtFeed(data, limit: 36)
        } catch {
            statusError = "Could not load YouTube Home: \(error.localizedDescription)"
        }
    }

    func loadYtSubs() async {
        guard signedIn else { ytSubs = []; return }
        busy = true; statusError = nil
        defer { busy = false }
        do {
            let data = try await postInnertube(host: "www.youtube.com", endpoint: "browse", body: ["context": Self.ytWebContext, "browseId": "FEsubscriptions"])
            ytSubs = parseYtFeed(data, limit: 36)
        } catch {
            statusError = "Could not load Subscriptions: \(error.localizedDescription)"
        }
    }

    func loadYtHistory() async {
        guard signedIn else { ytHistory = []; return }
        busy = true; statusError = nil
        defer { busy = false }
        do {
            let data = try await postInnertube(host: "www.youtube.com", endpoint: "browse", body: ["context": Self.ytWebContext, "browseId": "FEhistory"])
            ytHistory = parseYtFeed(data, limit: 36)
        } catch {
            statusError = "Could not load Watch History: \(error.localizedDescription)"
        }
    }

    func searchYt(_ query: String) async {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { ytSearch = []; return }
        busy = true; statusError = nil
        defer { busy = false }
        do {
            let data = try await postInnertube(host: "www.youtube.com", endpoint: "search", body: ["context": Self.ytWebContext, "query": q])
            ytSearch = parseYtFeed(data, limit: 30)
        } catch {
            statusError = "YouTube search failed: \(error.localizedDescription)"
        }
    }

    func loadYtWatchDetails(videoId: String) async {
        if let data = try? await postInnertube(host: "www.youtube.com", endpoint: "next", body: ["context": Self.ytWebContext, "videoId": videoId]) {
            watchDetails = parseYtWatchNext(data, videoId: videoId)
        }
    }

    // MARK: - JSON Parsing Helpers

    private func runsText(_ obj: Any?) -> String {
        if let s = obj as? String { return s }
        guard let d = obj as? [String: Any] else { return "" }
        if let s = d["simpleText"] as? String { return s }
        if let runs = d["runs"] as? [[String: Any]] {
            return runs.compactMap { $0["text"] as? String }.joined()
        }
        return ""
    }

    private func bestThumb(_ obj: Any?, videoId: String = "") -> String {
        if let d = obj as? [String: Any] {
            let list = (d["thumbnails"] as? [[String: Any]])
                ?? ((d["musicThumbnailRenderer"] as? [String: Any])?["thumbnail"] as? [String: Any])?["thumbnails"] as? [[String: Any]]
                ?? ((d["croppedSquareThumbnailRenderer"] as? [String: Any])?["thumbnail"] as? [String: Any])?["thumbnails"] as? [[String: Any]]
                ?? (d["image"] as? [String: Any])?["sources"] as? [[String: Any]]
                ?? d["sources"] as? [[String: Any]]
                ?? ((d["thumbnailViewModel"] as? [String: Any])?["image"] as? [String: Any])?["sources"] as? [[String: Any]]
            if let list = list, let best = list.max(by: { (($0["width"] as? Int) ?? 0) < (($1["width"] as? Int) ?? 0) }),
               let u = best["url"] as? String, !u.isEmpty {
                return u.hasPrefix("//") ? "https:" + u : u
            }
        }
        return videoId.isEmpty ? "" : "https://i.ytimg.com/vi/\(videoId)/hqdefault.jpg"
    }

    private func findEndpoint(_ node: Any?, key: String) -> [String: Any]? {
        if let d = node as? [String: Any] {
            if let hit = d[key] as? [String: Any] { return hit }
            for v in d.values {
                if let hit = findEndpoint(v, key: key) { return hit }
            }
        } else if let arr = node as? [Any] {
            for x in arr {
                if let hit = findEndpoint(x, key: key) { return hit }
            }
        }
        return nil
    }

    private func parseYtmTwoRow(_ r: [String: Any]) -> MediaItem? {
        let title = runsText(r["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return nil }
        let sub = runsText(r["subtitle"]).trimmingCharacters(in: .whitespacesAndNewlines)
        let art = bestThumb(r["thumbnailRenderer"])
        let nav = r["navigationEndpoint"] as? [String: Any]
        let watch = (nav?["watchEndpoint"] as? [String: Any]) ?? findEndpoint(r["thumbnailOverlay"], key: "watchEndpoint")
        let browse = nav?["browseEndpoint"] as? [String: Any]
        if let vid = watch?["videoId"] as? String, !vid.isEmpty {
            return MediaItem(id: "s_\(vid)", videoId: vid, playlistId: (watch?["playlistId"] as? String) ?? "", browseId: "", title: title, subtitle: sub, art: art, duration: "", isCollection: false, isYouTubeVideo: false)
        }
        if let bid = browse?["browseId"] as? String, !bid.isEmpty {
            let pid = bid.hasPrefix("VL") ? String(bid.dropFirst(2)) : ""
            return MediaItem(id: "c_\(bid)", videoId: "", playlistId: pid, browseId: bid, title: title, subtitle: sub, art: art, duration: "", isCollection: true, isYouTubeVideo: false)
        }
        return nil
    }

    private func parseYtmListItem(_ r: [String: Any], fallbackPl: String = "") -> MediaItem? {
        let cols = (r["flexColumns"] as? [[String: Any]]) ?? []
        let col0 = (cols.indices.contains(0) ? (cols[0]["musicResponsiveListItemFlexColumnRenderer"] as? [String: Any])?["text"] : nil)
        let col1 = (cols.indices.contains(1) ? (cols[1]["musicResponsiveListItemFlexColumnRenderer"] as? [String: Any])?["text"] : nil)
        let title = runsText(col0).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return nil }
        let sub = runsText(col1).trimmingCharacters(in: .whitespacesAndNewlines)
        let art = bestThumb(r["thumbnail"])
        let watch = (r["navigationEndpoint"] as? [String: Any])?["watchEndpoint"] as? [String: Any]
            ?? findEndpoint(r["overlay"], key: "watchEndpoint")
            ?? findEndpoint(col0, key: "watchEndpoint")
        let vid = ((r["playlistItemData"] as? [String: Any])?["videoId"] as? String) ?? (watch?["videoId"] as? String) ?? ""
        if !vid.isEmpty {
            let pid = (watch?["playlistId"] as? String) ?? fallbackPl
            return MediaItem(id: "s_\(vid)", videoId: vid, playlistId: pid, browseId: "", title: title, subtitle: sub, art: art, duration: "", isCollection: false, isYouTubeVideo: false)
        }
        let browse = (r["navigationEndpoint"] as? [String: Any])?["browseEndpoint"] as? [String: Any]
            ?? findEndpoint(col0, key: "browseEndpoint")
        if let bid = browse?["browseId"] as? String, !bid.isEmpty {
            let pid = bid.hasPrefix("VL") ? String(bid.dropFirst(2)) : ""
            return MediaItem(id: "c_\(bid)", videoId: "", playlistId: pid, browseId: bid, title: title, subtitle: sub, art: art, duration: "", isCollection: true, isYouTubeVideo: false)
        }
        return nil
    }

    private func parseYtmHome(_ data: [String: Any]) -> [MediaSection] {
        var sections: [MediaSection] = []
        func walk(_ n: Any) {
            if sections.count >= 8 { return }
            if let d = n as? [String: Any] {
                if let s = d["musicCarouselShelfRenderer"] as? [String: Any] {
                    let hdr = (s["header"] as? [String: Any])?["musicCarouselShelfBasicHeaderRenderer"] as? [String: Any]
                    let title = runsText(hdr?["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
                    var items: [MediaItem] = []
                    for c in (s["contents"] as? [[String: Any]]) ?? [] {
                        if let r = c["musicTwoRowItemRenderer"] as? [String: Any], let it = parseYtmTwoRow(r) { items.append(it) }
                        else if let r = c["musicResponsiveListItemRenderer"] as? [String: Any], let it = parseYtmListItem(r) { items.append(it) }
                    }
                    if !items.isEmpty { sections.append(MediaSection(id: "sec_\(sections.count)", title: title.isEmpty ? "Quick Picks" : title, items: Array(items.prefix(16)))) }
                    return
                }
                for v in d.values { walk(v) }
            } else if let arr = n as? [Any] {
                for x in arr { walk(x) }
            }
        }
        walk(data)
        return sections
    }

    private func parseYtmLibrary(_ data: [String: Any]) -> [MediaItem] {
        var items: [MediaItem] = [
            MediaItem(id: "c_VLLM", videoId: "", playlistId: "LM", browseId: "VLLM", title: "Liked Music", subtitle: "Your liked songs", art: "", duration: "", isCollection: true, isYouTubeVideo: false)
        ]
        var seen: Set<String> = ["VLLM"]
        func walk(_ n: Any) {
            if let d = n as? [String: Any] {
                if let r = d["musicTwoRowItemRenderer"] as? [String: Any], let it = parseYtmTwoRow(r), !it.browseId.isEmpty, seen.insert(it.browseId).inserted {
                    items.append(it); return
                }
                for v in d.values { walk(v) }
            } else if let arr = n as? [Any] {
                for x in arr { walk(x) }
            }
        }
        walk(data)
        return items
    }

    private func parseYtmPlaylist(_ data: [String: Any], browseId: String) -> (String, [MediaItem]) {
        var title = ""
        let pid = browseId.hasPrefix("VL") ? String(browseId.dropFirst(2)) : ""
        var tracks: [MediaItem] = []
        var seen: Set<String> = []
        func walk(_ n: Any) {
            if let d = n as? [String: Any] {
                if title.isEmpty, let hdr = (d["musicResponsiveHeaderRenderer"] as? [String: Any]) ?? (d["musicDetailHeaderRenderer"] as? [String: Any]) {
                    title = runsText(hdr["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if let r = d["musicResponsiveListItemRenderer"] as? [String: Any], let it = parseYtmListItem(r, fallbackPl: pid), !it.videoId.isEmpty, seen.insert(it.videoId).inserted {
                    tracks.append(it); return
                }
                for v in d.values { walk(v) }
            } else if let arr = n as? [Any] {
                for x in arr { walk(x) }
            }
        }
        walk(data)
        return (title, tracks)
    }

    private func parseYtmSearch(_ data: [String: Any]) -> [MediaItem] {
        var items: [MediaItem] = []
        var seen: Set<String> = []
        func walk(_ n: Any) {
            if items.count >= 24 { return }
            if let d = n as? [String: Any] {
                if let r = d["musicResponsiveListItemRenderer"] as? [String: Any], let it = parseYtmListItem(r), !it.videoId.isEmpty, seen.insert(it.videoId).inserted {
                    items.append(it); return
                }
                for v in d.values { walk(v) }
            } else if let arr = n as? [Any] {
                for x in arr { walk(x) }
            }
        }
        walk(data)
        return items
    }

    private func parseYtmQueue(_ data: [String: Any]) -> [MediaItem] {
        var items: [MediaItem] = []
        var seen: Set<String> = []
        func walk(_ n: Any) {
            if items.count >= 35 { return }
            if let d = n as? [String: Any] {
                if let r = d["playlistPanelVideoRenderer"] as? [String: Any], let vid = r["videoId"] as? String, !vid.isEmpty, seen.insert(vid).inserted {
                    items.append(MediaItem(
                        id: "q_\(vid)", videoId: vid, playlistId: "", browseId: "",
                        title: runsText(r["title"]).trimmingCharacters(in: .whitespacesAndNewlines),
                        subtitle: runsText(r["shortBylineText"] ?? r["longBylineText"]).trimmingCharacters(in: .whitespacesAndNewlines),
                        art: bestThumb(r["thumbnail"], videoId: vid),
                        duration: runsText(r["lengthText"]).trimmingCharacters(in: .whitespacesAndNewlines),
                        isCollection: false, isYouTubeVideo: false
                    ))
                    return
                }
                for v in d.values { walk(v) }
            } else if let arr = n as? [Any] {
                for x in arr { walk(x) }
            }
        }
        walk(data)
        return items
    }

    private func parseYtVideo(_ r: [String: Any]) -> MediaItem? {
        let vid = (r["videoId"] as? String) ?? ((r["navigationEndpoint"] as? [String: Any])?["watchEndpoint"] as? [String: Any])?["videoId"] as? String ?? ""
        guard vid.count == 11 else { return nil }
        let title = runsText(r["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return nil }
        let ch = runsText(r["ownerText"] ?? r["shortBylineText"] ?? r["longBylineText"]).trimmingCharacters(in: .whitespacesAndNewlines)
        let views = runsText(r["shortViewCountText"] ?? r["viewCountText"]).trimmingCharacters(in: .whitespacesAndNewlines)
        let pub = runsText(r["publishedTimeText"]).trimmingCharacters(in: .whitespacesAndNewlines)
        let dur = runsText(r["lengthText"]).trimmingCharacters(in: .whitespacesAndNewlines)
        let isLive = dur.lowercased().contains("live")
        let sub = [ch, views, pub].filter { !$0.isEmpty }.joined(separator: " · ")
        return MediaItem(id: "yt_\(vid)", videoId: vid, playlistId: "", browseId: "", title: title, subtitle: sub, art: bestThumb(r["thumbnail"], videoId: vid), duration: isLive ? "LIVE" : dur, isCollection: false, isYouTubeVideo: true, isLive: isLive)
    }

    private func parseYtLockup(_ l: [String: Any]) -> MediaItem? {
        let vid = (l["contentId"] as? String) ?? (findEndpoint(l["rendererContext"], key: "watchEndpoint")?["videoId"] as? String) ?? ""
        guard vid.count == 11 else { return nil }
        guard let meta = (l["metadata"] as? [String: Any])?["lockupMetadataViewModel"] as? [String: Any],
              let title = (meta["title"] as? [String: Any])?["content"] as? String, !title.isEmpty else { return nil }
        var parts: [String] = []
        if let rows = ((meta["metadata"] as? [String: Any])?["contentMetadataViewModel"] as? [String: Any])?["metadataRows"] as? [[String: Any]] {
            for row in rows {
                for p in (row["metadataParts"] as? [[String: Any]]) ?? [] {
                    if let t = (p["text"] as? [String: Any])?["content"] as? String, !t.isEmpty { parts.append(t) }
                }
            }
        }
        let imgModel = (l["contentImage"] as? [String: Any])?["thumbnailViewModel"]
        return MediaItem(id: "yt_\(vid)", videoId: vid, playlistId: "", browseId: "", title: title, subtitle: parts.prefix(3).joined(separator: " · "), art: bestThumb(imgModel, videoId: vid), duration: "", isCollection: false, isYouTubeVideo: true)
    }

    private func parseYtFeed(_ data: [String: Any], limit: Int) -> [MediaItem] {
        var videos: [MediaItem] = []
        var seen: Set<String> = []
        func walk(_ n: Any) {
            if videos.count >= limit { return }
            if let d = n as? [String: Any] {
                for key in ["videoRenderer", "gridVideoRenderer", "compactVideoRenderer", "playlistVideoRenderer"] {
                    if let r = d[key] as? [String: Any], let v = parseYtVideo(r), seen.insert(v.videoId).inserted {
                        videos.append(v); return
                    }
                }
                if let l = d["lockupViewModel"] as? [String: Any], let v = parseYtLockup(l), seen.insert(v.videoId).inserted {
                    videos.append(v); return
                }
                for v in d.values { walk(v) }
            } else if let arr = n as? [Any] {
                for x in arr { walk(x) }
            }
        }
        walk(data)
        return videos
    }

    private func parseYtWatchNext(_ data: [String: Any], videoId: String) -> WatchDetails {
        var title = "", views = "", date = "", channel = "", desc = ""
        var related: [MediaItem] = []
        var seen: Set<String> = [videoId]
        func walk(_ n: Any) {
            if let d = n as? [String: Any] {
                if title.isEmpty, let p = d["videoPrimaryInfoRenderer"] as? [String: Any] {
                    title = runsText(p["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
                    let vc = (p["viewCount"] as? [String: Any])?["videoViewCountRenderer"] as? [String: Any]
                    views = runsText(vc?["shortViewCount"] ?? vc?["viewCount"]).trimmingCharacters(in: .whitespacesAndNewlines)
                    date = runsText(p["relativeDateText"] ?? p["dateText"]).trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if channel.isEmpty, let s = d["videoSecondaryInfoRenderer"] as? [String: Any] {
                    let owner = (s["owner"] as? [String: Any])?["videoOwnerRenderer"] as? [String: Any]
                    channel = runsText(owner?["title"]).trimmingCharacters(in: .whitespacesAndNewlines)
                    desc = ((s["attributedDescription"] as? [String: Any])?["content"] as? String) ?? runsText(s["description"]).trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if related.count < 20, let r = d["compactVideoRenderer"] as? [String: Any], let v = parseYtVideo(r), seen.insert(v.videoId).inserted {
                    related.append(v); return
                }
                if related.count < 20, let l = d["lockupViewModel"] as? [String: Any], let v = parseYtLockup(l), seen.insert(v.videoId).inserted {
                    related.append(v); return
                }
                for v in d.values { walk(v) }
            } else if let arr = n as? [Any] {
                for x in arr { walk(x) }
            }
        }
        walk(data)
        return WatchDetails(videoId: videoId, title: title, channel: channel, views: views, date: date, description: desc, related: related)
    }
}

/// Modal Google Sign-In sheet that uses WKWebView ONLY during sign-in, then closes cleanly.
struct GoogleSignInSheet: UIViewRepresentable {
    var onSignedIn: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onSignedIn: onSignedIn) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = context.coordinator
        wv.customUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1"
        if let url = URL(string: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F") {
            wv.load(URLRequest(url: url))
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        let onSignedIn: () -> Void
        private var finished = false
        init(onSignedIn: @escaping () -> Void) { self.onSignedIn = onSignedIn }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard !finished, let host = webView.url?.host?.lowercased() else { return }
            if host == "music.youtube.com" || host == "www.youtube.com" || host == "m.youtube.com" {
                finished = true
                onSignedIn()
            }
        }
    }
}
