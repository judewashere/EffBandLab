import Foundation
import Observation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

@MainActor @Observable final class Studio {
    fileprivate(set) var track: Track?
    fileprivate(set) var reference: Reference?
    fileprivate(set) var mix: Mix?
    var controls = Controls() {
        didSet { if oldValue != controls { schedule() } }
    }
    let presets: PresetLibrary
    private var presetSelection: UUID?
    init(presets: PresetLibrary = .shared) { self.presets = presets }

    var selectedPreset: NamedPreset? {
        guard let presetSelection else { return nil }
        return presets.entries.first { $0.id == presetSelection }
    }
    var selectedPresetID: UUID? { selectedPreset?.id }
    var presetModified: Bool {
        selectedPreset.map { $0.controls != controls } ?? false
    }
    var original = false { didSet { track?.player.original(original) } }
    var looping = false { didSet { track?.player.loop(looping) } }
    var levelMatch = false { didSet { track?.player.levelMatch(levelMatch) } }
    private(set) var playing = false
    private(set) var position = 0.0
    private(set) var meterLeft = -120.0
    private(set) var meterRight = -120.0
    private(set) var momentary = -120.0
    private(set) var updating = false
    private(set) var loading: String?
    private(set) var exporting: Double?
    var error: String?
    var notice: String?
    var document: ExportDocument?
    var showingSave = false
    var filename = ""
    var showOptions = false
    var exportAfterDismiss = false
    var showImport = false
    var pickingReference = false
    var format: ExportFormat = .wav24
    var exportRate = 0.0
    // A selection belongs to this window, independent of tracks and presets.
    // Never promote the device resolved by System default to a preference.
    @ObservationIgnored private var preferredMicrophone: Microphone?
    var recording: Recording? {
        didSet {
            if let oldValue { preferredMicrophone = oldValue.selectedMicrophone }
        }
    }
    private(set) var previousRecording: PreviousRecording?

    var locked: Bool { loading != nil || exporting != nil || showingSave || recording != nil }
    var ready: Bool { mix != nil && !updating && !locked }
    var analysis: Measurement? {
        if original { return track?.source }
        return updating ? nil : mix?.measurement
    }
    var waveform: Measurement? { original ? track?.source : (mix?.measurement ?? track?.source) }
    var progress: Double {
        guard let track else { return 0 }
        return min(1, max(0, position / track.duration))
    }
    var curveSettings: ebl_settings { updating ? controls.settings : mix?.settings ?? controls.settings }
    var currentAutoGain: Double? {
        let active = controls.activeFX
        guard !active.isEmpty else { return track?.autoGain }
        guard let effects = mix?.effects, effects.stages == active else { return nil }
        return effects.autoGain
    }

    @ObservationIgnored private let worker = StudioWorker()
    @ObservationIgnored private let output = AudioOutput()
    @ObservationIgnored private var render: Task<Void, Never>?
    @ObservationIgnored private var operation: Task<Void, Never>?
    @ObservationIgnored private var toast: Task<Void, Never>?
    @ObservationIgnored private var exportRevision: UInt64 = 0

    func pick(reference: Bool = false) {
        guard !locked, !reference || track != nil else { return }
        pause()
        pickingReference = reference
        showImport = true
    }

    func picked(_ result: Result<URL, Error>) {
        switch result {
        case .success(let url):
            if pickingReference { loadReference(url) } else { load(url) }
        case .failure(let err): report(err)
        }
    }

    func load(_ url: URL?) {
        load(url.map(TrackSource.file) ?? .testSignal)
    }

    func load(_ source: TrackSource) {
        guard !locked else { return }
        stop()
        render?.cancel()
        _ = track?.player.request()
        loading = "Analyzing audio"
        notice = nil
        operation = Task {
            do {
                let next = try await worker.load(source)
                try Task.checkCancellation()
                previousRecording = nil
                install(next, mix: nil, reference: nil)
                loading = nil
                schedule(immediate: true)
            } catch {
                guard !Task.isCancelled else { return }
                loading = nil
                if updating { schedule(immediate: true) }
                report(error)
            }
        }
    }

    private func install(_ next: Track, mix: Mix?, reference: Reference?, position: Double = 0, original: Bool = false) {
        track = next
        if !format.fits(exportRate, source: next.rate, frames: next.audio.frames) ||
            exportRate == format.recommendedRate(source: next.rate, frames: next.audio.frames) {
            exportRate = 0
        }
        self.reference = reference
        self.mix = mix
        self.original = original
        next.player.loop(looping)
        next.player.levelMatch(levelMatch)
        self.position = min(position, next.duration)
        next.player.seek(self.position)
    }

    func presentRecording(device: any RecordingDevice = MicrophoneDevice()) {
        guard !locked else { return }
        if playing { position = track?.player.meters.position_seconds ?? 0 }
        stop()
        notice = nil
        recording = Recording(backing: track, position: position, looping: looping, device: device,
                              preferredMicrophone: preferredMicrophone)
    }

    func applyRecording(_ session: Recording, take: Track) async throws {
        guard recording === session else { throw CancellationError() }
        let overdub = session.overdub && track != nil
        let ref = overdub ? reference : nil
        let start = overdub ? session.startTime : 0
        let next: Track
        if overdub, let track {
            // Mix dry sources so the mastering chain only runs once.
            next = try await worker.overdub(take, onto: track, offset: start - session.latency, levelDB: session.levelDB)
        } else {
            next = take
        }
        try Task.checkCancellation()
        let rendered = try await worker.master(next, reference: ref, controls: controls, request: next.player.request())
        try Task.checkCancellation()
        guard recording === session else { throw CancellationError() }
        render?.cancel()
        updating = false
        previousRecording = track.map {
            PreviousRecording(audio: $0.audio, title: $0.title, codec: $0.codec, channels: $0.channels,
                              reference: reference, position: position, original: original)
        }
        install(next, mix: rendered, reference: ref, position: start)
        recording = nil
    }

    func undoRecording() {
        guard !locked, let previousRecording else { return }
        stop()
        loading = "Restoring previous track"
        operation = Task {
            do {
                let next = try await worker.restore(previousRecording)
                let rendered = try await worker.master(next, reference: previousRecording.reference,
                                                       controls: controls, request: next.player.request())
                try Task.checkCancellation()
                render?.cancel()
                updating = false
                install(next, mix: rendered, reference: previousRecording.reference,
                        position: previousRecording.position, original: previousRecording.original)
                self.previousRecording = nil
                loading = nil
            } catch {
                guard !Task.isCancelled else { return }
                loading = nil
                report(error)
            }
        }
    }

    func loadReference(_ url: URL) {
        guard !locked, let track else { return }
        pause()
        render?.cancel()
        let request = track.player.request()
        loading = "Matching reference"
        let settings = controls
        operation = Task {
            var processing = false
            do {
                let ref = try await worker.reference(url)
                processing = true
                let result = try await worker.master(track, reference: ref, controls: settings, request: request)
                try Task.checkCancellation()
                reference = ref
                mix = result
                updating = false
                loading = nil
            } catch {
                guard !Task.isCancelled else { return }
                loading = nil
                // Streaming preview can publish a partial render before an
                // error. Restore the last accepted reference and controls.
                if processing || updating { schedule(immediate: true) }
                report(error)
            }
        }
    }

    func clearReference() {
        guard !locked else { return }
        reference = nil
        schedule(immediate: true)
    }

    func reset() {
        guard !locked else { return }
        presetSelection = nil
        reference = nil
        if controls == Controls() { schedule(immediate: true) } else { controls = Controls() }
    }

    /// Change the active chain only. A saved preset requires an explicit
    /// update, and bypassing every stage retains their order and values.
    func setFXEnabled(_ enabled: Bool, at index: Int? = nil) {
        guard !locked, var chain = controls.fx else { return }
        if let index {
            guard chain.indices.contains(index) else { return }
            chain[index].bypass = !enabled
        } else {
            for i in chain.indices { chain[i].bypass = !enabled }
        }
        controls.fx = chain
    }

    func savePreset(name: String) throws {
        try importPreset(name: name, settings: controls, apply: true)
    }

    func importPreset(name: String, settings: Controls, apply: Bool) throws {
        guard !locked else { throw StudioError("Finish the current operation before saving settings.") }
        let item = try presets.create(name: name, controls: settings)
        // Never alter the active chain until the new entry is safely stored.
        if apply { try recallPreset(item) }
    }

    func updatePreset(_ preset: NamedPreset) throws {
        guard !locked else { throw StudioError("Finish the current operation before updating settings.") }
        try presets.update(preset, controls: controls)
        presetSelection = preset.id
    }

    func recallPreset(_ preset: NamedPreset) throws {
        guard !locked else { throw StudioError("Finish the current operation before recalling settings.") }
        try presets.checkCurrent(preset)
        presetSelection = preset.id
        // Assign all controls at once. The normal render path recomputes
        // automatic gain and reference matching for this window's audio.
        controls = preset.controls
    }

    private func schedule(immediate: Bool = false) {
        render?.cancel()
        guard let track else { updating = false; return }
        updating = true
        let id = track.player.request()
        let settings = controls, ref = reference
        render = Task {
            do {
                if !immediate { try await Task.sleep(for: .milliseconds(135)) }
                let next = try await worker.master(track, reference: ref, controls: settings, request: id)
                try Task.checkCancellation()
                mix = next
                updating = false
            } catch {
                guard !Task.isCancelled else { return }
                mix = nil
                updating = false
                original = true
                report(error)
            }
        }
    }

    func togglePlay() {
        guard let track, !locked else { return }
        if playing {
            pause()
            return
        }
        do {
            if position >= track.duration { seek(0) }
            try output.start(track.player)
            track.player.play(true)
            playing = true
        } catch {
            stop()
            report(error)
        }
    }

    func seek(_ fraction: Double) {
        guard let track, fraction.isFinite else { return }
        position = min(Double(track.audio.frames - 1) / track.rate, max(0, fraction * track.duration))
        track.player.seek(position)
    }

    func skip(_ seconds: Double) {
        guard let track else { return }
        seek((position + seconds) / track.duration)
    }

    func refresh() {
        guard playing, let track else { return }
        let m = track.player.meters
        position = m.position_seconds
        meterLeft = Double(m.peak_l_db)
        meterRight = Double(m.peak_r_db)
        momentary = Double(m.lufs_momentary)
        if !output.running { stop() }
        else if m.playing == 0 { pause() }
    }

    private func pause() {
        guard playing, let track else { return }
        track.player.play(false)
        position = track.player.meters.position_seconds
        playing = false
        output.fadeThenStop()
        clearMeters()
    }

    private func clearMeters() {
        meterLeft = -120
        meterRight = -120
        momentary = -120
    }

    func stop() {
        track?.player.play(false)
        output.stop()
        playing = false
        clearMeters()
    }

    func cancelOperation() {
        operation?.cancel()
        exportRevision &+= 1
        if loading != nil {
            loading = nil
            schedule(immediate: true)
        }
        exporting = nil
    }

    func presentExportOptions() {
        guard ready else { return }
        pause()
        showOptions = true
    }

    func export() {
        guard ready, let track, let mix else { return }
        pause()
        showOptions = false
        let kind = format
        let rate = exportRate > 0 ? exportRate : nil
        filename = kind.suggestedName(title: track.title, profile: controls.selection.name)
        exportRevision &+= 1
        let revision = exportRevision
        exporting = 0
        operation = Task {
            do {
                let file = try await worker.stage(track, mix: mix, format: kind, rate: rate) { [weak self] value in
                    Task { @MainActor in
                        if let self, self.exportRevision == revision,
                           let old = self.exporting, value > old { self.exporting = value }
                    }
                }
                try Task.checkCancellation()
                document = ExportDocument(file: file)
                exporting = nil
                showingSave = true
            } catch {
                guard !Task.isCancelled else { return }
                exporting = nil
                report(error)
            }
        }
    }

    func saved(_ result: Result<URL, Error>) {
        showingSave = false
        document = nil
        switch result {
        case .success(let url):
            notice = "Saved \(url.lastPathComponent)"
            toast?.cancel()
            toast = Task {
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
                notice = nil
            }
        case .failure(let err): report(err)
        }
    }

    private func report(_ err: Error) {
        if err is CancellationError || (err as? CocoaError)?.code == .userCancelled { return }
        error = err.localizedDescription
    }

    func waitForIdle() async {
        await operation?.value
        await render?.value
    }
}
