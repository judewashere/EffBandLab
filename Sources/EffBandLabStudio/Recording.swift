import Foundation
import Observation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// A take is private to the sheet until the replacement, its processing
/// chain and the new preview have all succeeded.
@MainActor @Observable final class Recording: Identifiable {
    enum Phase { case ready, finding, authorizing, recording, finishing, review, applying }
    let id = UUID()
    let backing: Track?
    let playhead: Double
    let looping: Bool
    var overdub: Bool
    var fromPlayhead: Bool
    var playAlong = false
    var levelDB = 0.0
    private(set) var phase: Phase = .ready
    private(set) var take: Track?
    private(set) var elapsed = 0.0
    private(set) var limit = 0.0
    private(set) var peak: Float = 0
    private(set) var history: [Float] = []
    private(set) var playing = false
    private(set) var previewPosition = 0.0
    private(set) var error: String?
    private(set) var note: String?
    private(set) var latency = 0.0
    private(set) var microphones = MicrophoneList()
    private(set) var selectedMicrophone: Microphone?
    private(set) var activeMicrophone: Microphone?
    private(set) var interfaceChannels = 0
    private(set) var searched = false
    var startTime: Double { fromPlayhead ? playhead : 0 }
    var requiresDiscoveryAccess: Bool { device.needsDiscoveryAccess }
    var selectionMissing: Bool {
        // iOS exposes the input list only during an active session. An
        // unchecked preference will be verified by Find or Start recording.
        searched && selectedMicrophone != nil && microphones.input(selectedMicrophone?.id) == nil
    }

    @ObservationIgnored private let device: any RecordingDevice
    @ObservationIgnored private let output = AudioOutput()
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var input: RecordingBuffer?
    @ObservationIgnored private var lastSignal = ContinuousClock.now
    @ObservationIgnored private var lastDeviceCheck = ContinuousClock.now

    init(backing: Track?, position: Double, looping: Bool, device: any RecordingDevice = MicrophoneDevice(),
         preferredMicrophone: Microphone? = nil) {
        self.backing = backing
        self.looping = looping
        self.device = device
        selectedMicrophone = preferredMicrophone
        playhead = position < (backing?.duration ?? 0) ? max(0, position) : 0
        fromPlayhead = playhead > 0
        overdub = backing != nil
    }

    func selectMicrophone(_ id: String?) {
        guard phase == .ready else { return }
        if let id {
            guard let selected = microphones.input(id) else { return }
            selectedMicrophone = selected
        } else {
            selectedMicrophone = nil
        }
        error = nil
        note = nil
    }

    /// Passive refresh never requests access or activates a session.
    func refreshInputs() {
        guard phase == .ready else { return }
        lastDeviceCheck = .now
        do {
            if let available = try device.microphones(find: false) { setDevices(available) }
        } catch { self.error = error.localizedDescription }
    }

    private func setDevices(_ available: MicrophoneList) {
        let missing = selectionMissing
        if !searched { searched = true }
        if available != microphones { microphones = available }
        if missing && !selectionMissing { error = nil }
        if let selected = available.input(selectedMicrophone?.id), selected != selectedMicrophone {
            selectedMicrophone = selected
        }
    }

    /// On iOS, the explicit Find action requests access to enumerate the
    /// available ports, then releases the session without recording.
    func findMicrophones() {
        guard phase == .ready else { return }
        error = nil
        note = nil
        phase = .finding
        task = Task {
            do {
                try Task.checkCancellation()
                if device.needsDiscoveryAccess { try await device.authorize() }
                try Task.checkCancellation()
                if let available = try device.microphones(find: true) { setDevices(available) }
                phase = .ready
                if microphones.inputs.isEmpty {
                    note = "Only System default is available. Connect a microphone and refresh to check again."
                }
            } catch {
                guard !Task.isCancelled else { return }
                device.stop()
                self.error = error.localizedDescription
                phase = .ready
            }
        }
    }

    func routeChanged(disconnected: Bool) {
        if phase == .recording {
            if disconnected || activeMicrophone?.id != device.currentMicrophone?.id {
                stop(note: "The audio connection changed. Recording stopped to keep the original microphone input.")
            }
        } else if phase == .ready {
            refreshInputs()
            if device.needsDiscoveryAccess && searched {
                note = "Audio devices changed. Refresh the microphone list before choosing an input."
            }
        } else if disconnected && playing {
            stopPreview()
        }
    }

    /// Called only by Start recording. Cancellation during the system prompt
    /// must not enable the mic if permission is eventually granted.
    func start() {
        guard phase == .ready else { return }
        error = nil
        note = nil
        if selectedMicrophone != nil && !device.needsDiscoveryAccess { refreshInputs() }
        if selectionMissing {
            error = Microphone.disconnected.localizedDescription
            return
        }
        activeMicrophone = nil
        peak = 0
        elapsed = 0
        limit = 0
        history.removeAll(keepingCapacity: true)
        phase = .authorizing
        task = Task {
            do {
                try Task.checkCancellation()
                try await device.authorize()
                try Task.checkCancellation()
                let guide = playAlong ? backing.map {
                    RecordingGuide(player: $0.player, start: startTime, resume: playhead, looping: looping)
                } : nil
                let capture = try await device.start(guide: guide, microphone: selectedMicrophone?.id)
                try Task.checkCancellation()
                guard let actual = device.currentMicrophone,
                      selectedMicrophone == nil || selectedMicrophone?.id == actual.id else {
                    throw Microphone.mismatch
                }
                activeMicrophone = actual
                interfaceChannels = capture.interfaceChannels
                input = capture
                limit = Double(capture.capacity) / capture.rate
                lastSignal = .now
                lastDeviceCheck = .now
                phase = .recording
            } catch {
                guard !Task.isCancelled else { return }
                device.stop()
                self.error = error.localizedDescription
                phase = .ready
            }
        }
    }

    func poll() {
        if phase == .ready, !device.needsDiscoveryAccess, lastDeviceCheck.duration(to: .now) > .seconds(1) {
            refreshInputs()
        }
        if phase == .recording, let input {
            if lastDeviceCheck.duration(to: .now) > .milliseconds(160) {
                lastDeviceCheck = .now
                routeChanged(disconnected: false)
                if phase != .recording { return }
            }
            let frames = input.frames
            let duration = Double(frames) / input.rate
            if duration != elapsed {
                lastSignal = .now
                elapsed = duration
                peak = input.peak
                history.append(input.blockPeak)
                if history.count > 120 { history.removeFirst() }
            }
            if frames == input.capacity {
                stop(note: "Reached the take limit. Review the recorded audio below.")
            } else if !device.running || lastSignal.duration(to: .now) > .seconds(3) {
                interrupt()
            }
        } else if playing, let take {
            let meter = take.player.meters
            previewPosition = meter.position_seconds
            if meter.playing == 0 || !output.running {
                playing = false
                output.fadeThenStop()
                previewPosition = 0
            }
        }
    }

    func stop(note: String? = nil) {
        guard phase == .recording, let input else { return }
        device.stop()
        self.input = nil
        self.note = note
        peak = input.peak
        elapsed = Double(input.frames) / input.rate
        latency = playAlong ? input.alignmentDelay : 0
        phase = .finishing
        task = Task {
            do {
                let captured = try await StudioWorker().finish(input)
                try Task.checkCancellation()
                take = captured
                captured.player.original(true)
                phase = .review
            } catch {
                guard !Task.isCancelled else { return }
                self.error = error.localizedDescription
                self.note = nil
                phase = .ready
            }
        }
    }

    func playPreview() {
        guard phase == .review, let take else { return }
        if playing {
            stopPreview()
            return
        }
        do {
            error = nil
            take.player.seek(0)
            try output.start(take.player)
            take.player.play(true)
            playing = true
        } catch {
            output.stop()
            self.error = error.localizedDescription
        }
    }

    private func stopPreview() {
        take?.player.play(false)
        if playing || output.running { output.stop() }
        playing = false
        previewPosition = 0
    }

    func interrupt() {
        if phase == .authorizing || phase == .finding {
            let finding = phase == .finding
            task?.cancel()
            device.stop()
            phase = .ready
            note = finding ? "Microphone search was interrupted. Try again when you’re ready."
                : "Recording was interrupted. Tap Start recording when you’re ready."
        } else if phase == .recording {
            stop(note: "Recording was interrupted. You can still use the audio captured so far.")
        }
        stopPreview()
    }

    func discard() {
        task?.cancel()
        task = nil
        device.stop()
        stopPreview()
        take = nil
        input = nil
        phase = .ready
    }

    func use(in studio: Studio) {
        guard phase == .review, let take, studio.recording === self else { return }
        stopPreview()
        phase = .applying
        error = nil
        task = Task {
            do {
                try await studio.applyRecording(self, take: take)
                self.take = nil
            } catch {
                guard !Task.isCancelled else { return }
                self.error = error.localizedDescription
                phase = .review
            }
        }
    }

    func waitForIdle() async { await task?.value }
}

/// Retain only the previous dry source and its reference for undo. Keeping an
/// old player, wet renders and analysis alive can double peak memory use.
struct PreviousRecording: Sendable {
    let audio: StereoPCM
    let title: String
    let codec: String?
    let channels: Int
    let reference: Reference?
    let position: Double
    let original: Bool
}

extension StudioWorker {
    func finish(_ buffer: RecordingBuffer) throws -> Track {
        try Task.checkCancellation()
        let audio = try buffer.finish()
        try Task.checkCancellation()
        return try Track(audio, title: "Recording", channels: buffer.channels, codec: "Mic")
    }

    func overdub(_ take: Track, onto track: Track, offset: Double, levelDB: Double) throws -> Track {
        try Task.checkCancellation()
        guard offset.isFinite, (-2...(track.duration + 2)).contains(offset), (-24...12).contains(levelDB) else {
            throw StudioError("Check the overdub position and level.")
        }
        let start = Int64((offset * track.rate).rounded())
        let frames = Int64((take.duration * track.rate).rounded())
        guard start + frames > 0 else {
            throw StudioError("This take ended before playback started. Choose New track to use it on its own.")
        }
        guard start + frames <= StereoPCM.frameLimit, frames <= StereoPCM.frameLimit else {
            throw StudioError("This overdub is too long for memory on this device. Choose New track to use the take on its own.")
        }
        let result = ebl_recorder_mix(track.audio.handle, take.audio.handle, start, 1, pow(10, levelDB / 20), 0,
                                      { _, _ in Task.isCancelled ? 0 : 1 }, nil)
        guard let result else {
            try Task.checkCancellation()
            throw StudioError("Couldn't mix this overdub. Try a shorter take or choose New track.")
        }
        let audio = try StereoPCM(taking: result)
        try Task.checkCancellation()
        return try Track(audio, title: track.title, channels: max(track.channels, take.channels), codec: "Overdub")
    }

    func restore(_ previous: PreviousRecording) throws -> Track {
        try Task.checkCancellation()
        return try Track(previous.audio, title: previous.title, channels: previous.channels, codec: previous.codec)
    }
}
