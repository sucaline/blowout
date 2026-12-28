import SwiftUI
import AVFoundation

enum Theme {
    static let surfaceLowest = Color(red: 0.055, green: 0.059, blue: 0.075)
    static let surface = Color(red: 0.082, green: 0.088, blue: 0.110)
    static let surfaceHigh = Color(red: 0.125, green: 0.135, blue: 0.168)
    static let accent = Color(red: 0.569, green: 0.722, blue: 1.000)
    static let onAccent = Color(red: 0.043, green: 0.051, blue: 0.078)
    static let textPrimary = Color.white
    static let textMuted = Color.white.opacity(0.62)
}

@main
struct BlowoutApp: App {
    init() {
        // Keep URLCache memory strictly bounded so iOS Jetsam doesn't kill the app during long sessions.
        URLCache.shared = URLCache(
            memoryCapacity: 6 * 1024 * 1024,
            diskCapacity: 24 * 1024 * 1024,
            diskPath: "blowout-urlcache"
        )

        // "playback" keeps audio running with the screen locked and ignores the silent switch.
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [])
        try? session.setActive(true)
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .preferredColorScheme(.dark)
        }
    }
}
