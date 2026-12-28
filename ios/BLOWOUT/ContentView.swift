import SwiftUI

struct ContentView: View {
    @StateObject private var browser = Browser()
    @StateObject private var lyrics = LyricsModel()
    @State private var typed = ""
    @State private var showLyrics = false
    @FocusState private var focused: Bool

    var body: some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 0) {
                addressBar
                WebViewHost(webView: browser.webView)
                toolbar
            }
            .background(Theme.surfaceLowest.ignoresSafeArea())

            if let notice = browser.recoveredNotice {
                Text(notice)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(Theme.textPrimary)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(.ultraThinMaterial, in: Capsule())
                    .overlay(Capsule().stroke(Color.white.opacity(0.12), lineWidth: 1))
                    .padding(.bottom, 68)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
        }
        .animation(.easeOut(duration: 0.2), value: browser.recoveredNotice)
        .sheet(isPresented: $showLyrics) {
            LyricsView(browser: browser, lyrics: lyrics)
        }
        .onReceive(browser.$address) { value in
            if !focused { typed = ContentView.pretty(value) }
        }
    }

    private var addressBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundColor(Theme.textMuted)
                TextField(browser.isYouTubeVideoSite ? "Search YouTube or paste link…" : "Search YouTube Music or paste link…", text: $typed)
                    .focused($focused)
                    .keyboardType(.webSearch)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit {
                        browser.go(typed)
                        focused = false
                    }
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(Theme.textPrimary)
                if browser.loading {
                    ProgressView()
                        .scaleEffect(0.8)
                        .tint(Theme.accent)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(Theme.surfaceHigh, in: Capsule())
            .overlay(Capsule().stroke(Color.white.opacity(0.08), lineWidth: 1))
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Theme.surface)
    }

    private var toolbar: some View {
        HStack(spacing: 4) {
            icon("chevron.left", enabled: browser.canGoBack) { browser.webView.goBack() }
            icon("chevron.right", enabled: browser.canGoForward) { browser.webView.goForward() }
            Spacer()
            pill("Music", active: !browser.isYouTubeVideoSite) { browser.go("https://music.youtube.com/") }
            pill("YouTube", active: browser.isYouTubeVideoSite) { browser.go("https://www.youtube.com/") }
            if !browser.isYouTubeVideoSite {
                pill("Lyrics", active: false) { showLyrics = true }
            }
            Spacer()
            icon("arrow.clockwise") { browser.webView.reload() }
            icon(browser.desktop ? "desktopcomputer" : "iphone") { browser.toggleDesktop() }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Theme.surface)
        .overlay(alignment: .top) {
            Rectangle().fill(Color.white.opacity(0.07)).frame(height: 1)
        }
    }

    private func icon(_ name: String, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: name)
                .font(.system(size: 16.5, weight: .semibold))
                .frame(width: 36, height: 36)
        }
        .foregroundColor(enabled ? Theme.textPrimary : Theme.textPrimary.opacity(0.25))
        .disabled(!enabled)
    }

    private func pill(_ title: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 12.5, weight: .semibold))
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 13)
                .padding(.vertical, 8)
                .background(active ? Theme.accent : Theme.surfaceHigh, in: Capsule())
                .foregroundColor(active ? Theme.onAccent : Theme.textPrimary)
                .overlay(
                    Capsule().stroke(Color.white.opacity(active ? 0.0 : 0.09), lineWidth: 1)
                )
        }
    }

    static func pretty(_ address: String) -> String {
        guard let url = URL(string: address), let host = url.host else { return address }
        return host + (url.path == "/" ? "" : url.path)
    }
}
