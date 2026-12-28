import Foundation
import AVFoundation
import MediaPlayer
import CoreMedia
import UIKit

enum ClipStyle: String, CaseIterable, Identifiable {
    case soft = "Soft"
    case hard = "Hard"
    case square = "Square"
    var id: String { rawValue }
}

struct DSPSettings: Equatable {
    var on: Bool = false
    var bass: Double = 14.0       // dB (-12..40)
    var freq: Double = 120.0      // Hz (60..250)
    var loud: Double = 6.0        // dB (0..40)
    var clip: ClipStyle = .hard
    var out: Double = 0.85        // 0..1
    var speed: Double = 1.0       // 0.5..2.0
    var keepPitch: Bool = true
}

/// Shared lock-free DSP state read on the real-time MTAudioProcessingTap render thread.
final class DSPSharedState {
    var on: Bool = false
    var bassDb: Float = 14.0
    var freqHz: Float = 120.0
    var loudDb: Float = 6.0
    var clipMode: Int32 = 1 // 0 = soft, 1 = hard, 2 = square
    var outGain: Float = 0.85
    var sampleRate: Float = 44100.0

    // Stereo biquad low-shelf filter state (Transposed Direct Form II)
    var z1L: Float = 0, z2L: Float = 0
    var z1R: Float = 0, z2R: Float = 0
    var peakLevel: Float = 0

    func resetFilter() {
        z1L = 0; z2L = 0; z1R = 0; z2R = 0
    }

    func update(from s: DSPSettings) {
        on = s.on
        bassDb = Float(s.bass)
        freqHz = Float(s.freq)
        loudDb = Float(s.loud)
        clipMode = s.clip == .soft ? 0 : (s.clip == .square ? 2 : 1)
        outGain = Float(s.out)
    }

    /// Process a buffer of Float32 audio samples in place on the real-time audio thread.
    func processBuffer(_ bufferList: UnsafeMutablePointer<AudioBufferList>, frameCount: Int) {
        let abl = UnsafeMutableAudioBufferListPointer(bufferList)
        guard !abl.isEmpty else { return }

        let active = on
        let sr = max(8000.0, sampleRate)
        let f0 = min(max(freqHz, 40.0), sr * 0.45)
        let a = powf(10.0, (active ? bassDb : 0.0) / 40.0)
        let w0 = 2.0 * Float.pi * f0 / sr
        let cosW = cosf(w0)
        let sinW = sinf(w0)
        let alpha = sinW / sqrtf(2.0) // Q = 0.7071
        let twoSqrtAAlpha = 2.0 * sqrtf(a) * alpha

        let b0 = a * ((a + 1.0) - (a - 1.0) * cosW + twoSqrtAAlpha)
        let b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cosW)
        let b2 = a * ((a + 1.0) - (a - 1.0) * cosW - twoSqrtAAlpha)
        let a0 = (a + 1.0) + (a - 1.0) * cosW + twoSqrtAAlpha
        let a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cosW)
        let a2 = (a + 1.0) + (a - 1.0) * cosW - twoSqrtAAlpha

        let nb0 = b0 / a0
        let nb1 = b1 / a0
        let nb2 = b2 / a0
        let na1 = a1 / a0
        let na2 = a2 / a0

        let drive = active ? powf(10.0, loudDb / 20.0) : 1.0
        let out = active ? outGain : 1.0
        let mode = clipMode
        var maxPeak: Float = 0.0

        for chIndex in 0..<abl.count {
            guard let raw = abl[chIndex].mData else { continue }
            let samples = raw.assumingMemoryBound(to: Float.self)
            let count = min(frameCount, Int(abl[chIndex].mDataByteSize) / MemoryLayout<Float>.size)

            var z1 = (chIndex == 0) ? z1L : z1R
            var z2 = (chIndex == 0) ? z2L : z2R

            for i in 0..<count {
                var x = samples[i]
                if active {
                    // 1. Low-shelf bass filter
                    let y = nb0 * x + z1
                    z1 = nb1 * x - na1 * y + z2
                    z2 = nb2 * x - na2 * y
                    // 2. Loudness drive
                    var d = y * drive
                    // 3. Clipper (Hard / Soft / Square)
                    if mode == 0 {
                        let absD = fabsf(d)
                        if absD > 0.5 {
                            d = (d >= 0 ? 1.0 : -1.0) * (0.5 + 0.4 * tanhf((absD - 0.5) / 0.4))
                        }
                    } else if mode == 2 {
                        d = tanhf(40.0 * d)
                    } else {
                        if d > 1.0 { d = 1.0 }
                        else if d < -1.0 { d = -1.0 }
                    }
                    // 4. Post-clipper output volume
                    x = d * out
                    samples[i] = x
                }
                let ax = fabsf(x)
                if ax > maxPeak { maxPeak = ax }
            }

            if chIndex == 0 { z1L = z1; z2L = z2 }
            else if chIndex == 1 { z1R = z1; z2R = z2 }
        }
        peakLevel = max(maxPeak, peakLevel * 0.72)
    }
}

private let tapInit: MTAudioProcessingTapInitCallback = { tap, clientInfo, tapStorageOut in
    tapStorageOut.pointee = clientInfo
}

private let tapFinalize: MTAudioProcessingTapFinalizeCallback = { tap in
    let storage = MTAudioProcessingTapGetStorage(tap)
    Unmanaged<DSPSharedState>.fromOpaque(storage).release()
}

private let tapPrepare: MTAudioProcessingTapPrepareCallback = { tap, _, processingFormat in
    let state = Unmanaged<DSPSharedState>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
    state.sampleRate = Float(processingFormat.pointee.mSampleRate)
    state.resetFilter()
}

private let tapUnprepare: MTAudioProcessingTapUnprepareCallback = { tap in
    let state = Unmanaged<DSPSharedState>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
    state.resetFilter()
}

private let tapProcess: MTAudioProcessingTapProcessCallback = { tap, numberFrames, _, bufferListInOut, numberFramesOut, flagsOut in
    var timeRange = CMTimeRange.zero
    let status = MTAudioProcessingTapGetSourceAudio(tap, numberFrames, bufferListInOut, flagsOut, &timeRange, numberFramesOut)
    guard status == noErr else { return }
    let state = Unmanaged<DSPSharedState>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
    state.processBuffer(bufferListInOut, frameCount: Int(numberFramesOut.pointee))
}

struct NowPlayingItem: Equatable {
    var videoId: String
    var title: String
    var artist: String
    var artURL: String
    var isYouTubeVideo: Bool
}

/// Rock-solid native AVPlayer + MTAudioProcessingTap engine.
/// Never drops audio on lock screen, backgrounding, or switching songs.
@MainActor
final class NativePlayer: ObservableObject {
    let player = AVPlayer()
    let dspState = DSPSharedState()

    @Published var current: NowPlayingItem?
    @Published var isPlaying: Bool = false
    @Published var isLoading: Bool = false
    @Published var currentTime: Double = 0
    @Published var duration: Double = 0
    @Published var looping: Bool = false
    @Published var peak: Float = 0
    @Published var dsp = DSPSettings() {
        didSet {
            dspState.update(from: dsp)
            applyRateAndPitch()
        }
    }

    var onTrackEnded: (() -> Void)?
    var onNextRequested: (() -> Void)?
    var onPrevRequested: (() -> Void)?

    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var interruptionObserver: NSObjectProtocol?
    private var artworkTask: Task<Void, Never>?
    private var cachedArtImage: UIImage?
    private var cachedArtURL: String = ""

    init() {
        player.automaticallyWaitsToMinimizeStalling = true
        player.allowsExternalPlayback = true
        dspState.update(from: dsp)
        setupTimeObserver()
        setupNotifications()
        setupRemoteCommands()
    }

    deinit {
        if let obs = timeObserver { player.removeTimeObserver(obs) }
        if let obs = endObserver { NotificationCenter.default.removeObserver(obs) }
        if let obs = interruptionObserver { NotificationCenter.default.removeObserver(obs) }
    }

    func playStream(url: URL, item: NowPlayingItem, headers: [String: String] = [:]) {
        isLoading = true
        current = item
        currentTime = 0
        duration = 0

        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])
        try? AVAudioSession.sharedInstance().setActive(true)

        var options: [String: Any] = [:]
        if !headers.isEmpty {
            options["AVURLAssetHTTPHeaderFieldsKey"] = headers
        }
        let asset = AVURLAsset(url: url, options: options)
        let playerItem = AVPlayerItem(asset: asset)
        playerItem.audioTimePitchAlgorithm = dsp.keepPitch ? .timeDomain : .varispeed

        // Attach native real-time BLOWOUT DSP tap to the audio track once loaded
        Task { [weak self] in
            guard let self = self else { return }
            if let tracks = try? await asset.loadTracks(withMediaType: .audio), let audioTrack = tracks.first {
                if let mix = self.makeAudioMix(for: audioTrack) {
                    playerItem.audioMix = mix
                }
            }
            if let dur = try? await asset.load(.duration) {
                let sec = CMTimeGetSeconds(dur)
                if sec.isFinite && sec > 0 { self.duration = sec }
            }
            self.updateNowPlaying()
        }

        if let obs = endObserver { NotificationCenter.default.removeObserver(obs) }
        endObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: playerItem,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                if self.looping {
                    self.seek(to: 0)
                    self.resume()
                } else {
                    self.isPlaying = false
                    self.onTrackEnded?()
                }
            }
        }

        player.replaceCurrentItem(with: playerItem)
        applyRateAndPitch()
        player.play()
        if dsp.speed != 1.0 { player.rate = Float(dsp.speed) }
        isPlaying = true
        isLoading = false
        loadArtwork(for: item.artURL)
        updateNowPlaying()
    }

    private func makeAudioMix(for track: AVAssetTrack) -> AVMutableAudioMix? {
        var callbacks = MTAudioProcessingTapCallbacks(
            version: kMTAudioProcessingTapCallbacksVersion_0,
            clientInfo: Unmanaged.passRetained(dspState).toOpaque(),
            init: tapInit,
            finalize: tapFinalize,
            prepare: tapPrepare,
            unprepare: tapUnprepare,
            process: tapProcess
        )
        var tapOut: Unmanaged<MTAudioProcessingTap>?
        let err = MTAudioProcessingTapCreate(kCFAllocatorDefault, &callbacks, kMTAudioProcessingTapCreationFlag_PostEffects, &tapOut)
        guard err == noErr, let tap = tapOut?.takeRetainedValue() else { return nil }

        let params = AVMutableAudioMixInputParameters(track: track)
        params.audioTapProcessor = tap
        let mix = AVMutableAudioMix()
        mix.inputParameters = [params]
        return mix
    }

    func togglePlayPause() {
        if isPlaying {
            player.pause()
            isPlaying = false
        } else {
            resume()
        }
        updateNowPlaying()
    }

    func resume() {
        try? AVAudioSession.sharedInstance().setActive(true)
        player.play()
        if dsp.speed != 1.0 { player.rate = Float(dsp.speed) }
        isPlaying = true
        updateNowPlaying()
    }

    func pause() {
        player.pause()
        isPlaying = false
        updateNowPlaying()
    }

    func seek(to seconds: Double) {
        let clamped = max(0, duration > 0 ? min(duration, seconds) : seconds)
        let target = CMTime(seconds: clamped, preferredTimescale: 600)
        player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
        currentTime = clamped
        updateNowPlaying()
    }

    func applyPreset(_ name: String) {
        dsp.on = true
        switch name {
        case "Warm":
            dsp.bass = 10; dsp.freq = 130; dsp.loud = 4; dsp.clip = .soft
        case "Boosted":
            dsp.bass = 20; dsp.freq = 120; dsp.loud = 12; dsp.clip = .hard
        case "Fried":
            dsp.bass = 30; dsp.freq = 140; dsp.loud = 24; dsp.clip = .hard
        case "Earrape":
            dsp.bass = 40; dsp.freq = 180; dsp.loud = 38; dsp.clip = .square
        default:
            break
        }
    }

    private func applyRateAndPitch() {
        player.currentItem?.audioTimePitchAlgorithm = dsp.keepPitch ? .timeDomain : .varispeed
        if isPlaying {
            player.rate = Float(dsp.speed)
        }
    }

    private func setupTimeObserver() {
        let interval = CMTime(seconds: 0.2, preferredTimescale: 600)
        timeObserver = player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                let sec = CMTimeGetSeconds(time)
                if sec.isFinite && sec >= 0 { self.currentTime = sec }
                if let itemDur = self.player.currentItem?.duration {
                    let d = CMTimeGetSeconds(itemDur)
                    if d.isFinite && d > 0 { self.duration = d }
                }
                self.isPlaying = self.player.timeControlStatus == .playing || self.player.rate > 0
                self.peak = self.dspState.peakLevel
            }
        }
    }

    private func setupNotifications() {
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            guard let info = note.userInfo,
                  let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                if type == .began {
                    self.isPlaying = false
                } else if type == .ended {
                    let optRaw = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                    if AVAudioSession.InterruptionOptions(rawValue: optRaw).contains(.shouldResume) {
                        self.resume()
                    }
                }
            }
        }
    }

    private func setupRemoteCommands() {
        let cmd = MPRemoteCommandCenter.shared()
        cmd.playCommand.isEnabled = true
        cmd.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.resume() }
            return .success
        }
        cmd.pauseCommand.isEnabled = true
        cmd.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.pause() }
            return .success
        }
        cmd.togglePlayPauseCommand.isEnabled = true
        cmd.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.togglePlayPause() }
            return .success
        }
        cmd.nextTrackCommand.isEnabled = true
        cmd.nextTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.onNextRequested?() }
            return .success
        }
        cmd.previousTrackCommand.isEnabled = true
        cmd.previousTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.onPrevRequested?() }
            return .success
        }
        cmd.changePlaybackPositionCommand.isEnabled = true
        cmd.changePlaybackPositionCommand.addTarget { [weak self] ev in
            guard let e = ev as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            Task { @MainActor in self?.seek(to: e.positionTime) }
            return .success
        }
    }

    private func loadArtwork(for urlStr: String) {
        guard !urlStr.isEmpty, urlStr != cachedArtURL, let url = URL(string: urlStr) else { return }
        cachedArtURL = urlStr
        artworkTask?.cancel()
        artworkTask = Task {
            guard let (data, _) = try? await URLSession.shared.data(from: url),
                  let img = UIImage(data: data), !Task.isCancelled else { return }
            self.cachedArtImage = img
            self.updateNowPlaying()
        }
    }

    func updateNowPlaying() {
        guard let item = current else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: item.title,
            MPMediaItemPropertyArtist: item.artist,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentTime,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? dsp.speed : 0.0,
        ]
        if duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
        if let img = cachedArtImage {
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}
