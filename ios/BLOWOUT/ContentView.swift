import SwiftUI
import AVKit

enum AppTab: String, CaseIterable {
    case music = "Music"
    case youtube = "YouTube"
    case dsp = "DSP"
    case settings = "Settings"

    var icon: String {
        switch self {
        case .music: return "music.note"
        case .youtube: return "play.rectangle.fill"
        case .dsp: return "waveform"
        case .settings: return "gearshape.fill"
        }
    }
}

struct ContentView: View {
    @StateObject private var player = NativePlayer()
    @StateObject private var engine = YouTubeEngine()
    @StateObject private var lyrics = LyricsModel()

    @State private var tab: AppTab = .music
    @State private var ytmSection = "Home"
    @State private var ytSection = "Home"
    @State private var ytmSearch = ""
    @State private var ytSearch = ""
    @State private var showPlaylist = false
    @State private var showSignIn = false
    @State private var showNowPlaying = false
    @State private var showWatchSheet = false
    @State private var watchingVideo: MediaItem?
    @State private var playQueue: [MediaItem] = []
    @State private var queueIndex: Int = -1
    @State private var toast: String?

    var body: some View {
        ZStack(alignment: .bottom) {
            Theme.surfaceLowest.ignoresSafeArea()

            VStack(spacing: 0) {
                Group {
                    switch tab {
                    case .music: musicView
                    case .youtube: youtubeView
                    case .dsp: dspView
                    case .settings: settingsView
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                if let cur = player.current {
                    miniPlayerBar(cur)
                }
                bottomTabBar
            }

            if let msg = toast ?? engine.statusError {
                Text(msg)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(.ultraThinMaterial, in: Capsule())
                    .overlay(Capsule().stroke(Color.white.opacity(0.14), lineWidth: 1))
                    .padding(.bottom, player.current != nil ? 136 : 74)
            }
        }
        .onAppear {
            player.onTrackEnded = { playNext() }
            player.onNextRequested = { playNext() }
            player.onPrevRequested = { playPrev() }
        }
        .task {
            await engine.syncCookiesFromWebKit()
            await engine.loadYtmHome()
        }
        .sheet(isPresented: $showSignIn) {
            NavigationStack {
                GoogleSignInSheet {
                    showSignIn = false
                    Task {
                        await engine.syncCookiesFromWebKit()
                        await engine.loadYtmHome()
                        await engine.loadYtmLibrary()
                        await engine.loadYtHome()
                    }
                }
                .navigationTitle("Sign in with Google")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { showSignIn = false }
                    }
                }
            }
        }
        .sheet(isPresented: $showNowPlaying) {
            LyricsView(player: player, lyrics: lyrics, onPrev: playPrev, onNext: playNext)
        }
        .sheet(isPresented: $showWatchSheet) {
            youtubeWatchSheet
        }
        .sheet(isPresented: $showPlaylist) {
            playlistSheet
        }
    }

    // MARK: - Playback Wiring

    private func playItem(_ item: MediaItem, queue: [MediaItem]? = nil) {
        if item.isCollection {
            Task {
                await engine.loadYtmPlaylist(browseId: item.browseId, fallbackTitle: item.title)
                showPlaylist = true
            }
            return
        }
        if let q = queue {
            playQueue = q.filter { !$0.isCollection }
            queueIndex = playQueue.firstIndex(where: { $0.videoId == item.videoId }) ?? -1
        }
        if item.isYouTubeVideo {
            watchingVideo = item
            showWatchSheet = true
        }
        Task {
            showToast("Loading \(item.title)…")
            if let stream = await engine.resolveStream(videoId: item.videoId, preferVideo: item.isYouTubeVideo) {
                let np = NowPlayingItem(
                    videoId: item.videoId,
                    title: item.title,
                    artist: item.subtitle,
                    artURL: item.art,
                    isYouTubeVideo: item.isYouTubeVideo
                )
                player.playStream(url: stream.url, item: np, headers: stream.headers)
                toast = nil
                if item.isYouTubeVideo {
                    await engine.loadYtWatchDetails(videoId: item.videoId)
                } else {
                    await engine.loadYtmQueue(videoId: item.videoId, playlistId: item.playlistId)
                    if playQueue.isEmpty {
                        playQueue = engine.ytmQueue
                        queueIndex = playQueue.firstIndex(where: { $0.videoId == item.videoId }) ?? 0
                    }
                }
            } else {
                showToast("Could not resolve stream — try signing in under Settings.")
            }
        }
    }

    private func playNext() {
        let list = playQueue.isEmpty ? engine.ytmQueue : playQueue
        guard !list.isEmpty else { return }
        let nextIdx = (queueIndex + 1) % list.count
        queueIndex = nextIdx
        playItem(list[nextIdx])
    }

    private func playPrev() {
        if player.currentTime > 3 {
            player.seek(to: 0)
            return
        }
        let list = playQueue.isEmpty ? engine.ytmQueue : playQueue
        guard !list.isEmpty else { return }
        let prevIdx = queueIndex > 0 ? queueIndex - 1 : list.count - 1
        queueIndex = prevIdx
        playItem(list[prevIdx])
    }

    private func showToast(_ msg: String) {
        toast = msg
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) {
            if toast == msg { toast = nil }
        }
    }

    // MARK: - Music Tab

    private var musicView: some View {
        VStack(spacing: 10) {
            headerBar(title: "YouTube Music", tabs: ["Home", "Library", "Search", "Up Next"], selected: $ytmSection) { sel in
                Task {
                    if sel == "Home" && engine.ytmHome.isEmpty { await engine.loadYtmHome() }
                    else if sel == "Library" { await engine.loadYtmLibrary() }
                }
            }

            searchField(placeholder: "Search songs, artists, albums…", text: $ytmSearch) {
                ytmSection = "Search"
                Task { await engine.searchYtm(ytmSearch) }
            }

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 20) {
                    if engine.busy {
                        ProgressView().tint(Theme.accent).frame(maxWidth: .infinity).padding(.top, 32)
                    } else if ytmSection == "Home" {
                        ForEach(engine.ytmHome) { section in
                            VStack(alignment: .leading, spacing: 10) {
                                Text(section.title)
                                    .font(.system(size: 17, weight: .bold))
                                    .foregroundColor(.white)
                                    .padding(.horizontal, 16)
                                ScrollView(.horizontal, showsIndicators: false) {
                                    LazyHStack(spacing: 12) {
                                        ForEach(section.items) { item in
                                            musicCard(item, queue: section.items)
                                        }
                                    }
                                    .padding(.horizontal, 16)
                                }
                            }
                        }
                    } else if ytmSection == "Library" {
                        if !engine.signedIn {
                            signInPrompt("Sign in with Google to access Liked Music and playlists.")
                        } else {
                            LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 12) {
                                ForEach(engine.ytmLibrary) { item in
                                    musicCard(item, queue: nil, wide: true)
                                }
                            }
                            .padding(.horizontal, 16)
                        }
                    } else if ytmSection == "Search" {
                        ForEach(engine.ytmSearchSongs) { song in
                            trackRow(song, queue: engine.ytmSearchSongs)
                        }
                        .padding(.horizontal, 16)
                    } else if ytmSection == "Up Next" {
                        let list = engine.ytmQueue.isEmpty ? playQueue : engine.ytmQueue
                        if list.isEmpty {
                            Text("Play a song to build your Up Next queue.")
                                .foregroundColor(Theme.textMuted)
                                .frame(maxWidth: .infinity)
                                .padding(.top, 40)
                        } else {
                            ForEach(list) { song in
                                trackRow(song, queue: list)
                            }
                            .padding(.horizontal, 16)
                        }
                    }
                }
                .padding(.bottom, 20)
            }
        }
    }

    // MARK: - YouTube Tab (Lyrics Disabled)

    private var youtubeView: some View {
        VStack(spacing: 10) {
            headerBar(title: "YouTube", tabs: ["Home", "Subs", "History", "Search"], selected: $ytSection) { sel in
                Task {
                    if sel == "Home" && engine.ytHome.isEmpty { await engine.loadYtHome() }
                    else if sel == "Subs" { await engine.loadYtSubs() }
                    else if sel == "History" { await engine.loadYtHistory() }
                }
            }

            searchField(placeholder: "Search YouTube videos…", text: $ytSearch) {
                ytSection = "Search"
                Task { await engine.searchYt(ytSearch) }
            }

            ScrollView {
                LazyVStack(spacing: 14) {
                    if engine.busy {
                        ProgressView().tint(Theme.accent).frame(maxWidth: .infinity).padding(.top, 32)
                    } else {
                        let list: [MediaItem] = {
                            switch ytSection {
                            case "Subs": return engine.ytSubs
                            case "History": return engine.ytHistory
                            case "Search": return engine.ytSearch
                            default: return engine.ytHome
                            }
                        }()
                        if (ytSection == "Subs" || ytSection == "History") && !engine.signedIn {
                            signInPrompt("Sign in with Google to view your \(ytSection).")
                        } else if list.isEmpty {
                            Text("No videos loaded yet.").foregroundColor(Theme.textMuted).padding(.top, 40)
                        } else {
                            ForEach(list) { video in
                                youtubeVideoCard(video, list: list)
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 20)
            }
            .task {
                if engine.ytHome.isEmpty { await engine.loadYtHome() }
            }
        }
    }

    // MARK: - Native 16:9 YouTube Watch Sheet (No Lyrics)

    private var youtubeWatchSheet: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    VideoPlayer(player: player.player)
                        .aspectRatio(16 / 9, contentMode: .fit)
                        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))

                    VStack(alignment: .leading, spacing: 8) {
                        Text(engine.watchDetails?.title.isEmpty == false ? engine.watchDetails!.title : (watchingVideo?.title ?? ""))
                            .font(.system(size: 18, weight: .bold))
                            .foregroundColor(.white)

                        HStack {
                            Text(engine.watchDetails?.channel.isEmpty == false ? engine.watchDetails!.channel : (watchingVideo?.subtitle ?? ""))
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundColor(Theme.accent)
                            Spacer()
                            if let d = engine.watchDetails {
                                Text([d.views, d.date].filter { !$0.isEmpty }.joined(separator: " · "))
                                    .font(.system(size: 12))
                                    .foregroundColor(Theme.textMuted)
                            }
                        }

                        HStack(spacing: 10) {
                            Button {
                                player.looping.toggle()
                            } label: {
                                Label(player.looping ? "Looping" : "Loop", systemImage: "repeat")
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .background(player.looping ? Theme.accent : Theme.surfaceHigh, in: Capsule())
                                    .foregroundColor(player.looping ? Theme.onAccent : .white)
                            }
                            Button {
                                player.dsp.on.toggle()
                            } label: {
                                Label(player.dsp.on ? "DSP On" : "DSP Off", systemImage: "waveform")
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .background(player.dsp.on ? Theme.accent : Theme.surfaceHigh, in: Capsule())
                                    .foregroundColor(player.dsp.on ? Theme.onAccent : .white)
                            }
                        }
                    }
                    .padding(14)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))

                    if let related = engine.watchDetails?.related, !related.isEmpty {
                        Text("UP NEXT")
                            .font(.system(size: 12, weight: .bold))
                            .foregroundColor(Theme.textMuted)
                            .padding(.top, 4)
                        ForEach(related) { rv in
                            youtubeVideoCard(rv, list: related)
                        }
                    }
                }
                .padding(16)
            }
            .background(Theme.surfaceLowest.ignoresSafeArea())
            .navigationTitle("Watch")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { showWatchSheet = false }
                }
            }
        }
    }

    // MARK: - DSP Rack Tab

    private var dspView: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("BLOWOUT DSP")
                            .font(.system(size: 22, weight: .bold))
                            .foregroundColor(.white)
                        Text("Native real-time audio engine (AVPlayer + MTAudioProcessingTap)")
                            .font(.system(size: 12))
                            .foregroundColor(Theme.textMuted)
                    }
                    Spacer()
                    Toggle("", isOn: $player.dsp.on)
                        .labelsHidden()
                        .tint(Theme.accent)
                }

                // Live Peak Meter
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Theme.surfaceHigh)
                        Capsule()
                            .fill(player.peak > 0.92 ? Color.red : Theme.accent)
                            .frame(width: max(6, geo.size.width * CGFloat(min(1.0, player.peak))))
                    }
                }
                .frame(height: 8)

                // Presets
                HStack(spacing: 8) {
                    ForEach(["Warm", "Boosted", "Fried", "Earrape"], id: \.self) { preset in
                        Button(preset) { player.applyPreset(preset) }
                            .font(.system(size: 13, weight: .semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(Theme.surfaceHigh, in: Capsule())
                            .foregroundColor(.white)
                    }
                }

                VStack(spacing: 14) {
                    dspSlider("Bass Boost", value: $player.dsp.bass, range: 0...40, unit: "dB")
                    dspSlider("Bass Reach", value: $player.dsp.freq, range: 60...250, unit: "Hz")
                    dspSlider("Loudness Drive", value: $player.dsp.loud, range: 0...40, unit: "dB")
                    dspSlider("Output Volume", value: $player.dsp.out, range: 0.05...1.0, unit: "%", scale: 100)
                    dspSlider("Speed", value: $player.dsp.speed, range: 0.5...2.0, unit: "x", decimals: 2)

                    HStack {
                        Text("Clip Curve").font(.system(size: 14, weight: .medium)).foregroundColor(.white)
                        Spacer()
                        Picker("Clip", selection: $player.dsp.clip) {
                            ForEach(ClipStyle.allCases) { c in Text(c.rawValue).tag(c) }
                        }
                        .pickerStyle(.segmented)
                        .frame(width: 210)
                    }

                    Toggle(isOn: $player.dsp.keepPitch) {
                        Text("Keep pitch when changing speed")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundColor(.white)
                    }
                    .tint(Theme.accent)
                }
                .padding(16)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            }
            .padding(16)
        }
    }

    private func dspSlider(_ title: String, value: Binding<Double>, range: ClosedRange<Double>, unit: String, scale: Double = 1, decimals: Int = 0) -> some View {
        VStack(spacing: 4) {
            HStack {
                Text(title).font(.system(size: 13.5, weight: .medium)).foregroundColor(.white)
                Spacer()
                Text(String(format: "%.\(decimals)f%@", value.wrappedValue * scale, unit))
                    .font(.system(size: 13, weight: .semibold).monospacedDigit())
                    .foregroundColor(Theme.accent)
            }
            Slider(value: value, in: range).tint(Theme.accent)
        }
    }

    // MARK: - Settings Tab

    private var settingsView: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Settings")
                    .font(.system(size: 24, weight: .bold))
                    .foregroundColor(.white)

                VStack(alignment: .leading, spacing: 12) {
                    Text("Google Account")
                        .font(.system(size: 16, weight: .bold))
                        .foregroundColor(.white)
                    Text(engine.signedIn ? "Signed in. Your Home picks, Liked Music, playlists, Subscriptions, and Watch History are synced." : "Sign in once to unlock personalized feeds, Liked Music, playlists, and Subscriptions.")
                        .font(.system(size: 13))
                        .foregroundColor(Theme.textMuted)
                    HStack(spacing: 10) {
                        Button(engine.signedIn ? "Switch Account" : "Sign in with Google") { showSignIn = true }
                            .font(.system(size: 13.5, weight: .semibold))
                            .padding(.horizontal, 16)
                            .padding(.vertical, 10)
                            .background(Theme.accent, in: Capsule())
                            .foregroundColor(Theme.onAccent)
                        if engine.signedIn {
                            Button("Sign out") { Task { await engine.signOut() } }
                                .font(.system(size: 13.5, weight: .semibold))
                                .padding(.horizontal, 16)
                                .padding(.vertical, 10)
                                .background(Theme.surfaceHigh, in: Capsule())
                                .foregroundColor(.white)
                        }
                    }
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))

                VStack(alignment: .leading, spacing: 6) {
                    Text("Native Audio Engine")
                        .font(.system(size: 16, weight: .bold))
                        .foregroundColor(.white)
                    Text("BLOWOUT iOS streams directly through Apple's AVPlayer + MTAudioProcessingTap instead of WKWebView Web Audio—eliminating background dropouts and cutting memory usage by ~90%.")
                        .font(.system(size: 13))
                        .foregroundColor(Theme.textMuted)
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            }
            .padding(16)
        }
    }

    // MARK: - Playlist Sheet & Reusable Components

    private var playlistSheet: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 8) {
                    if let first = engine.activePlaylistTracks.first {
                        Button {
                            showPlaylist = false
                            playItem(first, queue: engine.activePlaylistTracks)
                        } label: {
                            Label("Play All (\(engine.activePlaylistTracks.count))", systemImage: "play.fill")
                                .font(.system(size: 14, weight: .bold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 12)
                                .background(Theme.accent, in: Capsule())
                                .foregroundColor(Theme.onAccent)
                        }
                        .padding(.bottom, 8)
                    }
                    ForEach(engine.activePlaylistTracks) { track in
                        trackRow(track, queue: engine.activePlaylistTracks) {
                            showPlaylist = false
                        }
                    }
                }
                .padding(16)
            }
            .background(Theme.surfaceLowest.ignoresSafeArea())
            .navigationTitle(engine.activePlaylistTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { showPlaylist = false }
                }
            }
        }
    }

    private func headerBar(title: String, tabs: [String], selected: Binding<String>, onSelect: @escaping (String) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(title)
                    .font(.system(size: 22, weight: .bold))
                    .foregroundColor(.white)
                Spacer()
                Button(engine.signedIn ? "Account" : "Sign in") {
                    if engine.signedIn { tab = .settings } else { showSignIn = true }
                }
                .font(.system(size: 12.5, weight: .semibold))
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(Theme.surfaceHigh, in: Capsule())
                .foregroundColor(engine.signedIn ? Theme.accent : .white)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(tabs, id: \.self) { t in
                        let active = selected.wrappedValue == t
                        Button(t) {
                            selected.wrappedValue = t
                            onSelect(t)
                        }
                        .font(.system(size: 13, weight: .semibold))
                        .padding(.horizontal, 14)
                        .padding(.vertical, 7)
                        .background(active ? Theme.accent : Theme.surfaceHigh, in: Capsule())
                        .foregroundColor(active ? Theme.onAccent : Theme.textMuted)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
    }

    private func searchField(placeholder: String, text: Binding<String>, onSubmit: @escaping () -> Void) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundColor(Theme.textMuted)
            TextField(placeholder, text: text)
                .font(.system(size: 14))
                .foregroundColor(.white)
                .submitLabel(.search)
                .onSubmit(onSubmit)
            if !text.wrappedValue.isEmpty {
                Button { text.wrappedValue = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundColor(Theme.textMuted)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(Theme.surfaceHigh, in: Capsule())
        .padding(.horizontal, 16)
    }

    private func musicCard(_ item: MediaItem, queue: [MediaItem]?, wide: Bool = false) -> some View {
        Button { playItem(item, queue: queue) } label: {
            VStack(alignment: .leading, spacing: 6) {
                AsyncImage(url: URL(string: item.art)) { img in
                    img.resizable().scaledToFill()
                } placeholder: {
                    ZStack {
                        Theme.surfaceHigh
                        Image(systemName: item.browseId == "VLLM" ? "heart.fill" : "music.note")
                            .font(.system(size: 26))
                            .foregroundColor(Theme.accent)
                    }
                }
                .frame(width: wide ? nil : 136, height: 136)
                .frame(maxWidth: wide ? .infinity : 136)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))

                Text(item.title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)
                Text(item.subtitle)
                    .font(.system(size: 11.5))
                    .foregroundColor(Theme.textMuted)
                    .lineLimit(1)
            }
            .padding(8)
            .frame(width: wide ? nil : 152, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func trackRow(_ item: MediaItem, queue: [MediaItem], afterTap: (() -> Void)? = nil) -> some View {
        Button {
            afterTap?()
            playItem(item, queue: queue)
        } label: {
            HStack(spacing: 12) {
                AsyncImage(url: URL(string: item.art)) { img in
                    img.resizable().scaledToFill()
                } placeholder: {
                    Theme.surfaceHigh
                }
                .frame(width: 48, height: 48)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(.white)
                        .lineLimit(1)
                    Text(item.subtitle)
                        .font(.system(size: 12))
                        .foregroundColor(Theme.textMuted)
                        .lineLimit(1)
                }
                Spacer()
                if !item.duration.isEmpty {
                    Text(item.duration)
                        .font(.system(size: 12))
                        .foregroundColor(Theme.textMuted)
                }
            }
            .padding(8)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func youtubeVideoCard(_ video: MediaItem, list: [MediaItem]) -> some View {
        Button { playItem(video, queue: list) } label: {
            VStack(alignment: .leading, spacing: 8) {
                ZStack(alignment: .bottomTrailing) {
                    AsyncImage(url: URL(string: video.art)) { img in
                        img.resizable().scaledToFill()
                    } placeholder: {
                        Theme.surfaceHigh
                    }
                    .aspectRatio(16 / 9, contentMode: .fill)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

                    if !video.duration.isEmpty {
                        Text(video.duration)
                            .font(.system(size: 11, weight: .bold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(video.isLive ? Color.red : Color.black.opacity(0.8), in: RoundedRectangle(cornerRadius: 6))
                            .padding(8)
                    }
                }

                Text(video.title)
                    .font(.system(size: 14.5, weight: .semibold))
                    .foregroundColor(.white)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)

                if !video.subtitle.isEmpty {
                    Text(video.subtitle)
                        .font(.system(size: 12))
                        .foregroundColor(Theme.textMuted)
                        .lineLimit(1)
                }
            }
            .padding(10)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func signInPrompt(_ msg: String) -> some View {
        VStack(spacing: 12) {
            Text(msg)
                .font(.system(size: 13.5))
                .foregroundColor(Theme.textMuted)
                .multilineTextAlignment(.center)
            Button("Sign in with Google") { showSignIn = true }
                .font(.system(size: 13.5, weight: .semibold))
                .padding(.horizontal, 18)
                .padding(.vertical, 10)
                .background(Theme.accent, in: Capsule())
                .foregroundColor(Theme.onAccent)
        }
        .padding(32)
        .frame(maxWidth: .infinity)
    }

    private func miniPlayerBar(_ cur: NowPlayingItem) -> some View {
        HStack(spacing: 12) {
            Button {
                if cur.isYouTubeVideo { showWatchSheet = true }
                else { showNowPlaying = true }
            } label: {
                HStack(spacing: 10) {
                    AsyncImage(url: URL(string: cur.artURL)) { img in
                        img.resizable().scaledToFill()
                    } placeholder: {
                        Theme.surfaceHigh
                    }
                    .frame(width: cur.isYouTubeVideo ? 56 : 42, height: cur.isYouTubeVideo ? 34 : 42)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

                    VStack(alignment: .leading, spacing: 2) {
                        Text(cur.title)
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundColor(.white)
                            .lineLimit(1)
                        Text(cur.artist)
                            .font(.system(size: 11.5))
                            .foregroundColor(Theme.textMuted)
                            .lineLimit(1)
                    }
                }
            }
            .buttonStyle(.plain)

            Spacer()

            Button { player.togglePlayPause() } label: {
                Image(systemName: player.isPlaying ? "pause.fill" : "play.fill")
                    .font(.system(size: 18, weight: .bold))
                    .foregroundColor(Theme.onAccent)
                    .frame(width: 36, height: 36)
                    .background(Theme.accent, in: Circle())
            }

            Button { playNext() } label: {
                Image(systemName: "forward.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(width: 32, height: 32)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(Color.white.opacity(0.10), lineWidth: 1))
        .padding(.horizontal, 10)
        .padding(.bottom, 6)
    }

    private var bottomTabBar: some View {
        HStack {
            ForEach(AppTab.allCases, id: \.self) { t in
                let active = tab == t
                Button { tab = t } label: {
                    VStack(spacing: 4) {
                        Image(systemName: t.icon)
                            .font(.system(size: 17, weight: .semibold))
                        Text(t.rawValue)
                            .font(.system(size: 10.5, weight: .semibold))
                    }
                    .foregroundColor(active ? Theme.accent : Theme.textMuted)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                }
            }
        }
        .padding(.horizontal, 8)
        .background(Theme.surface)
        .overlay(alignment: .top) {
            Rectangle().fill(Color.white.opacity(0.07)).frame(height: 1)
        }
    }
}
