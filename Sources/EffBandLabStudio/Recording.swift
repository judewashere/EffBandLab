import Foundation
import Observation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// Takes are independent dry sources. Offset is expressed in seconds so a
/// changed input device rate does not move an earlier pass on the timeline.
struct RecordedTake: Identifiable, Sendable {
    let id = UUID()
    let track: Track
    var startTime: Double
    let latency: Double
    let name: String
    var peak: Float = 0
    var history: [Float] = []
    var levelDB = 0.0
    var playedAlong = false
    var timed = false
    var comp = false
    var microphone: Microphone?
    var channels = 0
    var offset: Double { startTime - latency }
}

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
    var tempo: TempoGrid
    private(set) var takes: [RecordedTake] = []
    private(set) var selectedTake: UUID?
    var rate: Double { backing?.rate ?? takes.first?.track.rate ?? 48_000 }
    var selection: RecordedTake? { takes.first { $0.id == selectedTake } }
    private var sequence = 0
    static let takeLimit = 8
    private(set) var countRemaining = 0
    var availableFrames: Int {
        max(0, StereoPCM.frameLimit - takes.reduce(0) { $0 + $1.track.audio.frames })
    }
    var canRecord: Bool { takes.count < Self.takeLimit && availableFrames >= 8_000 }
    var canComp: Bool { takes.count >= 2 && takes.count <= Self.takeLimit }
    var canReposition: Bool { !(selection?.comp ?? false) && !playAlong && !(selection?.timed ?? false) }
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
    var startTime: Double {
        if phase == .review || phase == .applying, let selected = selection, !canReposition { return selected.startTime }
        return fromPlayhead ? playhead : 0
    }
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
         preferredMicrophone: Microphone? = nil, tempo: TempoGrid = TempoGrid()) {
        self.backing = backing
        self.tempo = tempo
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
        guard phase == .ready, canRecord else { return }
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
                device.configure(tempo: tempo, start: startTime, availableFrames: availableFrames)
                let capture = try await device.start(guide: guide, microphone: selectedMicrophone?.id)
                try Task.checkCancellation()
                guard let actual = device.currentMicrophone,
                      selectedMicrophone == nil || selectedMicrophone?.id == actual.id else {
                    throw Microphone.mismatch
                }
                activeMicrophone = actual
                interfaceChannels = capture.interfaceChannels
                input = capture
                countRemaining = capture.countRemaining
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
            if countRemaining > 0, input.countRemaining != countRemaining {
                countRemaining = input.countRemaining
                lastSignal = .now
            }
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
        if countRemaining > 0 && input.frames == 0 {
            countRemaining = 0
            phase = .ready
            self.note = "Count-in stopped. No take was added."
            return
        }
        countRemaining = 0
        latency = playAlong || tempo.click || tempo.countInBars > 0 ? input.alignmentDelay : 0
        phase = .finishing
        task = Task {
            do {
                let captured = try await StudioWorker().finish(input)
                try Task.checkCancellation()
                sequence += 1
                let item = RecordedTake(track: captured, startTime: startTime, latency: latency, name: "Take \(sequence)",
                                        peak: peak, history: history, levelDB: levelDB, playedAlong: playAlong,
                                        timed: tempo.click || tempo.countInBars > 0,
                                        microphone: activeMicrophone, channels: interfaceChannels)
                takes.append(item)
                review(item, clearNote: false)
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

    func stopPreview() {
        take?.player.play(false)
        if playing || output.running { output.stop() }
        playing = false
        previewPosition = 0
    }

    private func remember() {
        guard phase == .review, let index = takes.firstIndex(where: { $0.id == selectedTake }) else { return }
        takes[index].levelDB = levelDB
        let start = startTime
        takes[index].startTime = start
    }

    private func review(_ item: RecordedTake, clearNote: Bool = true) {
        stopPreview()
        error = nil
        if clearNote { note = nil }
        selectedTake = item.id
        take = item.track
        item.track.player.original(true)
        elapsed = item.track.duration
        peak = item.peak
        history = item.history
        latency = item.latency
        levelDB = item.levelDB
        playAlong = item.playedAlong
        fromPlayhead = item.startTime > 0
        activeMicrophone = item.microphone
        interfaceChannels = item.channels
        phase = .review
    }

    func select(_ id: UUID) {
        guard phase == .ready || phase == .review else { return }
        remember()
        guard let item = takes.first(where: { $0.id == id }) else { return }
        review(item)
    }

    func another() {
        guard phase == .review, canRecord else { return }
        remember()
        stopPreview()
        take = nil
        activeMicrophone = nil
        elapsed = 0
        peak = 0
        history = []
        note = nil
        error = nil
        phase = .ready
        refreshInputs()
    }

    func removeSelected() {
        guard phase == .review else { return }
        stopPreview()
        takes.removeAll { $0.id == selectedTake }
        if let last = takes.last { review(last) }
        else { discard() }
    }

    func prepareComp() {
        remember()
        stopPreview()
    }

    func addComp(_ audio: StereoPCM, offset: Int) async throws {
        guard phase == .review, canComp, audio.rate == rate, offset >= 0,
              offset <= StereoPCM.frameLimit - audio.frames else {
            throw StudioError("Couldn’t add this comp. Check the length and number of takes.")
        }
        let before = selectedTake
        let title = "Comp \(sequence + 1)"
        let track = try await StudioWorker().editedAudio(audio, title: title, codec: "Comp")
        try Task.checkCancellation()
        guard phase == .review, before == selectedTake else { throw CancellationError() }
        let peak = max(track.source.maxs.max() ?? 0, -(track.source.mins.min() ?? 0))
        let item = RecordedTake(track: track, startTime: Double(offset) / rate, latency: 0, name: title,
                                peak: peak, comp: true)
        sequence += 1
        takes.append(item)
        review(item)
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
        takes.removeAll()
        selectedTake = nil
        countRemaining = 0
        input = nil
        phase = .ready
    }

    func use(in studio: Studio, keepAll: Bool = false) {
        guard phase == .review, let take, studio.recording === self else { return }
        remember()
        stopPreview()
        phase = .applying
        error = nil
        task = Task {
            do {
                try await studio.applyRecording(self, take: take, keepAll: keepAll)
                self.take = nil
                self.takes.removeAll()
                self.selectedTake = nil
            } catch {
                guard !Task.isCancelled else { return }
                self.error = error.localizedDescription
                phase = .review
            }
        }
    }

    func waitForIdle() async { await task?.value }
}

/// A blank session starts with fresh controls. Restore these together with
/// the dry arrangement, before rebuilding its live preview.
struct RemovedMixSettings: Sendable {
    let controls: Controls
    let bypassedMaster: [FXStage]?
    let preset: UUID?
    let tempo: TempoGrid
    let loop, match: Bool
    let format: ExportFormat
    let exportRate: Double
}

/// Most edits have one undo. Consecutive layer removals also retain earlier
/// arrangements, sharing their dry assets without retaining mixed timelines.
struct PreviousRecording: Sendable {
    var audio: StereoPCM?
    let title: String
    let codec: String?
    let channels: Int
    let reference: Reference?
    let position: Double
    let original: Bool
    let project: Arrangement
    var sampleSeed: SampleSeed? = nil
    var samplerUndo = false
    var layerUndo = false
    var liveEdit = false
    var removedSettings: RemovedMixSettings?
    var olderLayers: [PreviousRecording] = []

    mutating func retainEarlierLayer(_ previous: PreviousRecording?) {
        guard var earlier = previous, earlier.layerUndo else { return }
        olderLayers = earlier.olderLayers
        earlier.olderLayers = []
        earlier.audio = nil
        olderLayers.append(earlier)
    }

    var earlierLayer: PreviousRecording? {
        var remaining = olderLayers
        guard var earlier = remaining.popLast() else { return nil }
        earlier.olderLayers = remaining
        return earlier
    }
}

extension StudioWorker {
    func finish(_ buffer: RecordingBuffer) throws -> Track {
        try Task.checkCancellation()
        let audio = try buffer.finish()
        try Task.checkCancellation()
        return try Track(audio, title: "Recording", channels: buffer.channels, codec: "Mic")
    }

    func restore(_ previous: PreviousRecording) throws -> Track {
        try Task.checkCancellation()
        guard let audio = previous.audio else {
            return try timeline(previous.project, name: previous.title, codec: previous.codec, keepName: true)
        }
        return try Track(audio, title: previous.title, channels: previous.channels, codec: previous.codec,
                         sampleSeed: previous.sampleSeed, projectGain: previous.project.inputGain)
    }
}
