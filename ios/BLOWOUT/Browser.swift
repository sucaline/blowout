import SwiftUI
import WebKit
import AVFoundation
import MediaPlayer

/// What the page says is playing, as reported by the BLOWOUT engine inside it.
struct Track: Equatable {
    var title: String
    var artist: String
    var album: String
    var time: Double
    var duration: Double
    var rate: Double
    var paused: Bool
    var at: Date
}

/// Breaks the strong retain cycle between WKUserContentController and Browser.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

/// Memory-hardened WKWebView host with bundled WebKit adblock, BLOWOUT DSP engine,
/// Jetsam crash recovery, memory-warning cache purging, and native iOS Lock Screen controls.
final class Browser: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    // Safari UA so Google Sign-In works cleanly inside WKWebView.
    static let iPhoneAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1"
    static let macAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15"

    let webView: WKWebView
    @Published var address = ""
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var loading = false
    @Published var desktop = false
    @Published var track: Track?
    @Published var recoveredNotice: String?

    var isYouTubeVideoSite: Bool {
        guard let host = URL(string: address)?.host?.lowercased() else { return false }
        return host == "www.youtube.com" || host == "m.youtube.com" || host == "youtube.com"
    }

    private var observers: [NSKeyValueObservation] = []
    private var wasPlaying = false
    private var bgTask: UIBackgroundTaskIdentifier = .invalid
    private var lastLoadedURL: URL?

    override init() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsAirPlayForMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.websiteDataStore = .default()
        config.suppressesIncrementalRendering = false

        let controller = WKUserContentController()
        config.userContentController = controller
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()

        // Use weak proxy so WKUserContentController never leaks Browser + WKWebView.
        controller.add(WeakMessageHandler(self), name: "blowout")
        installScripts()
        setupNotifications()
        setupRemoteCommands()

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.customUserAgent = Browser.iPhoneAgent
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsLinkPreview = false
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 0.055, green: 0.059, blue: 0.075, alpha: 1.0)
        webView.scrollView.backgroundColor = webView.backgroundColor
        if #available(iOS 16.4, *) { webView.isInspectable = true }

        observers = [
            webView.observe(\.canGoBack) { [weak self] web, _ in
                DispatchQueue.main.async { self?.canGoBack = web.canGoBack }
            },
            webView.observe(\.canGoForward) { [weak self] web, _ in
                DispatchQueue.main.async { self?.canGoForward = web.canGoForward }
            },
            webView.observe(\.isLoading) { [weak self] web, _ in
                DispatchQueue.main.async { self?.loading = web.isLoading }
            },
            webView.observe(\.url) { [weak self] web, _ in
                DispatchQueue.main.async {
                    self?.lastLoadedURL = web.url
                    self?.address = web.url?.absoluteString ?? ""
                }
            },
        ]

        go("https://music.youtube.com/")
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "blowout")
        endBackgroundTask()
    }

    // MARK: - Scripts (uBlock Origin Lite + BLOWOUT DSP + low-churn bridge)

    private static func adblockScript() -> String? {
        guard let jsURL = Bundle.main.url(forResource: "ubol-webkit", withExtension: "js"),
              let ubol = try? String(contentsOf: jsURL, encoding: .utf8) else { return nil }
        let css: String
        if let cssURL = Bundle.main.url(forResource: "youtube", withExtension: "css"),
           let raw = try? String(contentsOf: cssURL, encoding: .utf8),
           let encoded = try? JSONSerialization.data(withJSONObject: [raw]),
           let json = String(data: encoded, encoding: .utf8) {
            css = String(json.dropFirst().dropLast())
        } else {
            css = "\"\""
        }
        return """
        if (/(^|\\.)youtube\\.com$/.test(location.hostname)) {
          try { \(ubol) } catch (e) {}
          (function () {
            var s = document.createElement('style');
            s.textContent = \(css);
            (document.head || document.documentElement).appendChild(s);
          })();
        }
        """
    }

    /// extension/page.js with throttled message passing (prevents 10Hz SwiftUI/Foundation RAM churn)
    /// and periodic DOM feed trimming so long YouTube/YTM sessions stay well under iOS Jetsam limits.
    static func engineScript() -> String? {
        guard let url = Bundle.main.url(forResource: "page", withExtension: "js"),
              let page = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        let prelude = #"""
        (function () {
          if (!/^(music\.|www\.|m\.)youtube\.com$|^open\.spotify\.com$/.test(location.hostname)) return;
          window.__blowoutBookmarklet = 1;

          // Keep playing in the background when the screen locks or you switch apps.
          var realHidden = null;
          try { realHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden').get; } catch (e) {}
          try {
            Object.defineProperty(document, 'hidden', { get: function () { return false; }, configurable: true });
            Object.defineProperty(document, 'visibilityState', { get: function () { return 'visible'; }, configurable: true });
          } catch (e) {}
          var stop = function (e) { e.stopImmediatePropagation(); };
          window.addEventListener('visibilitychange', stop, true);
          document.addEventListener('visibilitychange', stop, true);
          window.addEventListener('blur', stop, true);
          window.addEventListener('freeze', stop, true);
          try { document.hasFocus = function () { return true; }; } catch (e) {}

          // Throttle native bridge messages: only post on track/state change or >= 1.2s elapsed.
          var lastKey = '';
          var lastPaused = null;
          var lastPostedAt = 0;
          var lastTime = -10;
          document.addEventListener('blowout:out', function (event) {
            try {
              var message = JSON.parse(event.detail);
              if (message.type !== 'track' || !message.track) return;
              var t = message.track;
              var key = (t.title || '') + '\n' + (t.artist || '');
              var now = Date.now();
              var stateChanged = key !== lastKey || t.paused !== lastPaused || Math.abs((t.time || 0) - lastTime) >= 2.5;
              if (!stateChanged && now - lastPostedAt < 1200) return;
              lastKey = key;
              lastPaused = t.paused;
              lastTime = t.time || 0;
              lastPostedAt = now;
              window.webkit.messageHandlers.blowout.postMessage(t);
            } catch (e) {}
          });

          // Trim off-screen thumbnail canvases & excess feed nodes every 45s to keep WebContent RAM low.
          setInterval(function () {
            try {
              var items = document.querySelectorAll('ytm-rich-item-renderer, ytm-video-with-context-renderer, ytmusic-responsive-list-item-renderer');
              if (items.length > 90) {
                for (var i = 0; i < items.length - 70; i++) {
                  var r = items[i].getBoundingClientRect();
                  if (r.bottom < -1200) items[i].remove();
                }
              }
            } catch (e) {}
          }, 45000);
        """#
        return prelude + "\n" + page + "\n})();"
    }

    private func installScripts() {
        let controller = webView.configuration.userContentController
        controller.removeAllUserScripts()
        if let adblock = Browser.adblockScript() {
            controller.addUserScript(WKUserScript(source: adblock, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        }
        if let source = Browser.engineScript() {
            controller.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
    }

    // MARK: - Track Bridge + Lock Screen Now Playing

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "blowout", let d = message.body as? [String: Any] else { return }
        func number(_ key: String) -> Double { (d[key] as? NSNumber)?.doubleValue ?? 0 }
        let rate = number("rate")
        let next = Track(
            title: d["title"] as? String ?? "",
            artist: d["artist"] as? String ?? "",
            album: d["album"] as? String ?? "",
            time: number("time"),
            duration: number("duration"),
            rate: rate > 0 ? rate : 1,
            paused: (d["paused"] as? NSNumber)?.boolValue ?? true,
            at: Date()
        )
        track = next
        updateNowPlaying(next)
    }

    private func updateNowPlaying(_ t: Track) {
        guard !t.title.isEmpty else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: t.title,
            MPMediaItemPropertyArtist: t.artist,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: t.time,
            MPNowPlayingInfoPropertyPlaybackRate: t.paused ? 0.0 : t.rate,
        ]
        if !t.album.isEmpty { info[MPMediaItemPropertyAlbumTitle] = t.album }
        if t.duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = t.duration }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func setupRemoteCommands() {
        let cmd = MPRemoteCommandCenter.shared()
        cmd.playCommand.isEnabled = true
        cmd.playCommand.addTarget { [weak self] _ in
            self?.control("resume")
            return .success
        }
        cmd.pauseCommand.isEnabled = true
        cmd.pauseCommand.addTarget { [weak self] _ in
            self?.control("toggle")
            return .success
        }
        cmd.togglePlayPauseCommand.isEnabled = true
        cmd.togglePlayPauseCommand.addTarget { [weak self] _ in
            self?.control("toggle")
            return .success
        }
        cmd.nextTrackCommand.isEnabled = true
        cmd.nextTrackCommand.addTarget { [weak self] _ in
            self?.control("next")
            return .success
        }
        cmd.previousTrackCommand.isEnabled = true
        cmd.previousTrackCommand.addTarget { [weak self] _ in
            self?.control("prev")
            return .success
        }
        cmd.changePlaybackPositionCommand.isEnabled = true
        cmd.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let ev = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            self?.control("seek", time: ev.positionTime)
            return .success
        }
    }

    /// Play, pause, skip or seek the page's player.
    func control(_ action: String, time: Double? = nil) {
        var message: [String: Any] = ["type": "control", "action": action]
        if let time = time { message["time"] = time }
        guard let data = try? JSONSerialization.data(withJSONObject: message),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("document.dispatchEvent(new CustomEvent('blowout:in', { detail: JSON.stringify(\(json)) }))", completionHandler: nil)
        if var t = track {
            if action == "seek", let time = time { t.time = time; t.at = Date() }
            if action == "toggle" {
                t.time = t.time + (t.paused ? 0 : Date().timeIntervalSince(t.at) * t.rate)
                t.at = Date()
                t.paused.toggle()
            }
            if action == "resume" { t.paused = false; t.at = Date() }
            track = t
            updateNowPlaying(t)
        }
    }

    // MARK: - Navigation

    func go(_ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return }
        var target: URL?
        if t.hasPrefix("http://") || t.hasPrefix("https://") {
            target = URL(string: t)
        } else if !t.contains(" "), t.contains("."), let guess = URL(string: "https://" + t) {
            target = guess
        }
        if target == nil, var search = URLComponents(string: isYouTubeVideoSite ? "https://www.youtube.com/results" : "https://music.youtube.com/search") {
            search.queryItems = [URLQueryItem(name: isYouTubeVideoSite ? "search_query" : "q", value: t)]
            target = search.url
        }
        if let url = target { webView.load(URLRequest(url: url)) }
    }

    func toggleDesktop() {
        desktop.toggle()
        webView.customUserAgent = desktop ? Browser.macAgent : Browser.iPhoneAgent
        webView.reload()
    }

    // MARK: - Memory Pressure, Background Handoff & Audio Interruptions

    private func setupNotifications() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(aboutToLeave), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(wentToBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(cameBack), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(handleMemoryWarning), name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
        center.addObserver(self, selector: #selector(handleAudioInterruption(_:)), name: AVAudioSession.interruptionNotification, object: nil)
    }

    @objc private func handleMemoryWarning() {
        URLCache.shared.removeAllCachedResponses()
        // Purge volatile memory caches while keeping cookies & localStorage (Google sign-in stays intact!).
        let volatileTypes: Set<String> = [WKWebsiteDataTypeMemoryCache, WKWebsiteDataTypeFetchCache]
        WKWebsiteDataStore.default().removeData(ofTypes: volatileTypes, modifiedSince: .distantPast) {}
    }

    @objc private func handleAudioInterruption(_ note: Notification) {
        guard let info = note.userInfo,
              let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        if type == .ended {
            let optRaw = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            if AVAudioSession.InterruptionOptions(rawValue: optRaw).contains(.shouldResume) {
                try? AVAudioSession.sharedInstance().setActive(true)
                control("resume")
            }
        }
    }

    @objc private func aboutToLeave() {
        if let t = track { wasPlaying = !t.paused && Date().timeIntervalSince(t.at) < 4 } else { wasPlaying = false }
    }

    @objc private func cameBack() {
        wasPlaying = false
        endBackgroundTask()
    }

    @objc private func wentToBackground() {
        guard wasPlaying else { return }
        try? AVAudioSession.sharedInstance().setActive(true)
        endBackgroundTask()
        bgTask = UIApplication.shared.beginBackgroundTask(withName: "BLOWOUTAudioHandoff") { [weak self] in
            self?.endBackgroundTask()
        }
        // Single clean resume handoff while the background assertion is live.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
            guard let self = self, self.wasPlaying else { return }
            self.control("resume")
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
                self?.endBackgroundTask()
            }
        }
    }

    private func endBackgroundTask() {
        if bgTask != .invalid {
            UIApplication.shared.endBackgroundTask(bgTask)
            bgTask = .invalid
        }
    }

    // MARK: - WKNavigationDelegate / WKUIDelegate

    /// Recover automatically if iOS Jetsam terminates the WebContent process under memory pressure.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        handleMemoryWarning()
        recoveredNotice = "Recovered player after iOS memory cleanup"
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in
            self?.recoveredNotice = nil
        }
        if let url = lastLoadedURL ?? webView.url {
            webView.load(URLRequest(url: url))
        } else {
            go("https://music.youtube.com/")
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, preferences: WKWebpagePreferences, decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void) {
        preferences.preferredContentMode = desktop ? .desktop : .mobile
        if let scheme = navigationAction.request.url?.scheme?.lowercased(),
           !["http", "https", "about", "blob", "data"].contains(scheme) {
            decisionHandler(.cancel, preferences)
            return
        }
        decisionHandler(.allow, preferences)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            webView.load(URLRequest(url: url))
        }
        return nil
    }
}

struct WebViewHost: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
