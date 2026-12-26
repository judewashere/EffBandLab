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
        didSet {
            if oldValue.fx != controls.fx { bypassedMaster = nil }
            if oldValue != controls && !restoringBackup { schedule() }
        }
    }
    // Portable presets describe the master. Each track owns its own rack.
    private var pendingInserts: [FXStage] = []
    private var bypassedMaster: [FXStage]?
    @ObservationIgnored private var restoringBackup = false
    private(set) var arrangement = Arrangement()
    var inserts: [FXStage] { arrangement.selected?.inserts ?? pendingInserts }
    var comparison: String { arrangement.mixed ? "Mix" : "Original" }
    var tempo = TempoGrid() {
        didSet { track?.player.beats.set(tempo) }
    }
    var showTimeline = false
    var stemImport: StemImport? {
        didSet { if oldValue !== stemImport { oldValue?.cancel() } }
    }
    var showImportedLayers = false
    var showLayers = false
    var nextLayerTool: LayerTool?
    var pendingReplacement: TrackSource?
    var backups: BackupSession? {
        didSet { if oldValue !== backups { oldValue?.cancel() } }
    }
    @ObservationIgnored private var editGroup: String?
    @ObservationIgnored private var editTime = ContinuousClock.now
    let presets: PresetLibrary
    private var presetSelection: UUID?
    init(presets: PresetLibrary = .shared, output: any PreviewOutput = AudioOutput()) {
        self.presets = presets
        self.output = output
    }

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
    var levelMatch = false {
        didSet {
            track?.player.levelMatch(levelMatch)
            if levelMatch && mix?.unmeasured != nil && !updating { schedule(immediate: true) }
        }
    }
    private(set) var liveReady = false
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
    var pendingStems: StemRequest?
    var stemFile: StemFile?
    var savingStems = false
    private(set) var renderingStems = false
    var showingSave = false
    var filename = ""
    var showOptions = false
    var rack: FXBus?
    var sampler: Sampler? {
        didSet { if oldValue !== sampler { oldValue?.close() } }
    }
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
            if let oldValue {
                preferredMicrophone = oldValue.selectedMicrophone
                tempo = oldValue.tempo
            }
        }
    }
    private(set) var previousRecording: PreviousRecording?

    var locked: Bool {
        loading != nil || exporting != nil || showingSave || savingStems || recording != nil || sampler != nil ||
            backups != nil || showTimeline || stemImport != nil
    }
    var ready: Bool { mix != nil && !updating && !locked }
    var analysis: Measurement? {
        if original && !arrangement.mixed { return track?.source }
        guard !updating && mix?.unmeasured == nil else { return nil }
        return original ? mix?.effects?.layerMeasurement : mix?.measurement
    }
    var waveform: Measurement? {
        if original { return arrangement.mixed ? mix?.effects?.layerMeasurement ?? track?.source : track?.source }
        return mix?.measurement ?? track?.source
    }
    var progress: Double {
        guard let track else { return 0 }
        return min(1, max(0, position / track.duration))
    }
    var curveSettings: ebl_settings { updating ? controls.settings : mix?.settings ?? controls.settings }
    var currentAutoGain: Double? { track?.autoGain }

    @ObservationIgnored private let worker = StudioWorker()
    @ObservationIgnored private let mixer = LiveMixer()
    @ObservationIgnored private let output: any PreviewOutput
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
        if let url, url.pathExtension.lowercased() == "zip" {
            presentStemImport([url])
            return
        }
        if let url, url.pathExtension.lowercased() == "eblproj" {
            presentBackups(opening: url)
            return
        }
        load(url.map(TrackSource.file) ?? .testSignal)
    }

    func load(_ source: TrackSource, replaceLayers: Bool = false) {
        guard !locked, rack == nil, !showLayers, !showOptions else { return }
        let edited = previousRecording != nil || arrangement.mixed || track?.sampleSeed != nil ||
            ["Mic", "Keys", "Comp", "Timeline"].contains(track?.codec ?? "")
        if track != nil && edited && !replaceLayers {
            pendingReplacement = source
            return
        }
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

    private func install(_ next: Track, mix: Mix?, reference: Reference?, position: Double = 0,
                         original: Bool = false, project: Arrangement? = nil) {
        arrangement = project ?? Arrangement(next, inserts: inserts)
        pendingInserts = []
        editGroup = nil
        track = next
        next.player.beats.set(tempo)
        if !format.fits(exportRate, source: next.rate, frames: next.audio.frames) ||
            exportRate == format.recommendedRate(source: next.rate, frames: next.audio.frames) {
            exportRate = 0
        }
        self.reference = reference
        self.mix = mix
        liveReady = mix != nil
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
                              preferredMicrophone: preferredMicrophone, tempo: tempo)
    }

    func presentSampler(output: any SamplerOutput = AudioOutput()) {
        guard !locked, let track else { return }
        if playing { position = track.player.meters.position_seconds }
        stop()
        notice = nil
        var seed = arrangement.selected?.asset.seed ?? track.sampleSeed ?? SampleSeed(track)
        if let selected = arrangement.selected { seed.title = selected.title }
        sampler = Sampler(seed: seed, output: output)
    }

    func presentTimeline() {
        guard !locked, let track else { return }
        if playing { position = track.player.meters.position_seconds }
        stop()
        notice = nil
        showTimeline = true
    }

    func presentStemImport(_ files: [URL] = []) {
        guard !locked, !showLayers, !showOptions, !showImport, rack == nil else { return }
        guard !arrangement.full else {
            error = "The mix already has eight layers. Make room in Layers before importing more tracks."
            return
        }
        if playing { position = track?.player.meters.position_seconds ?? 0 }
        stop()
        notice = nil
        showImportedLayers = false
        let session = StemImport(existing: arrangement)
        stemImport = session
        if !files.isEmpty { session.choose(files) }
    }

    /// Publish only a completely decoded, validated and measured project.
    /// A failure in any selected member never replaces an earlier layer.
    func commitStems(_ project: Arrangement, name: String?, in session: StemImport) async throws {
        guard stemImport === session, arrangement == session.original else { throw CancellationError() }
        let prior = track.map { snapshot($0, layer: true) }
        let title = track?.title ?? name ?? project.layers.first?.title ?? "Stems"
        let next = try await worker.timeline(project, name: title, keepName: name != nil)
        let measured = try await prepare(next, reference: reference, request: next.player.request(), project: project)
        try Task.checkCancellation()
        guard stemImport === session, arrangement == session.original else { throw CancellationError() }
        render?.cancel()
        updating = false
        previousRecording = prior
        install(next, mix: measured, reference: reference, position: 0, original: original, project: project)
        showImportedLayers = true
        stemImport = nil
    }

    /// Build the new player and offline measurement before committing any
    /// edit. A failed render, stale editor or dismissal leaves the mix intact.
    func commitTimeline(_ audio: StereoPCM, title: String, replacing id: UInt64?, offset: Int) async throws {
        guard showTimeline, let track else { throw CancellationError() }
        guard audio.rate == track.rate, offset >= 0, offset <= StereoPCM.frameLimit - audio.frames else {
            throw StudioError("This clip falls outside the project timeline. Move it earlier or shorten it.")
        }
        let prior = arrangement
        let edited = try await worker.editedAudio(audio, title: title, codec: "Timeline")
        var project = prior
        var layer = StudioLayer(edited)
        layer.offset = offset
        if let id {
            try project.edit(id) {
                $0.asset = layer.asset
                $0.title = title
                $0.originalRegion = nil
                $0.offset = offset
            }
        } else {
            try project.append(layer)
        }
        let next = try await worker.timeline(project, name: track.title)
        let result = try await prepare(next, reference: reference, request: next.player.request(), project: project)
        try Task.checkCancellation()
        guard showTimeline, prior == arrangement, track.player === self.track?.player else { throw CancellationError() }
        render?.cancel()
        updating = false
        previousRecording = snapshot(track, layer: true)
        install(next, mix: result, reference: reference, position: layer.start, project: project)
    }

    func applySample(_ session: Sampler, asLayer: Bool = false, atPlayhead: Bool = false) async throws {
        guard sampler === session, let track else { throw CancellationError() }
        guard let selected = arrangement.selected else { throw StudioError("Select a layer first.") }
        let current: Track
        if let performance = session.performance {
            current = performance
        } else {
            // Reopening a slice always works from the original stereo planes.
            // Neither the prior crop nor the master can be applied twice.
            var seed = selected.asset.seed
            seed.title = session.title
            seed.edit = session.edit
            seed.keys = session.keys
            current = try await worker.sample(seed)
        }
        try Task.checkCancellation()
        var project = arrangement
        let next: Track
        let ref: Reference?
        let start: Double
        if asLayer || arrangement.mixed {
            if asLayer {
                var layer = try await worker.layer(current, rate: track.rate, offset: atPlayhead ? position : 0)
                if session.performance == nil { layer.title += " · Slice" }
                try project.append(layer)
                start = layer.start
            } else {
                try project.edit(selected.id) { row in
                    row.asset = LayerAsset(current)
                    row.originalRegion = nil
                    if session.performance != nil { row.title = current.title }
                }
                start = selected.start
            }
            next = try await worker.timeline(project, name: track.title)
            ref = reference
        } else {
            next = current
            project = Arrangement(next, inserts: inserts)
            ref = nil
            start = 0
        }
        let result = try await prepare(next, reference: ref, request: next.player.request(), project: project)
        try Task.checkCancellation()
        guard sampler === session else { throw CancellationError() }
        render?.cancel()
        updating = false
        if asLayer || arrangement.mixed || session.performance != nil || track.sampleSeed == nil ||
            previousRecording?.samplerUndo != true {
            previousRecording = snapshot(track, sampler: true)
        }
        install(next, mix: result, reference: ref, position: start, project: project)
        sampler = nil
    }

    func applyRecording(_ session: Recording, take: Track, keepAll: Bool = false) async throws {
        guard recording === session else { throw CancellationError() }
        let overdub = session.overdub && track != nil
        let ref = overdub ? reference : nil
        let start = overdub ? session.startTime : 0
        let next: Track
        var project = arrangement
        if keepAll && session.takes.count > 1 {
            // Preserve every pass as an independent dry source. Only the
            // chosen one is audible until the user unmutes the others.
            var layers = overdub ? project.layers : []
            var selected = -1
            let rate = overdub ? session.rate : session.takes[0].track.rate
            for pass in session.takes {
                var layer = try await worker.layer(pass.track, rate: rate, offset: pass.offset, level: pass.levelDB)
                if !overdub { layer.inserts = inserts }
                layer.muted = pass.id != session.selectedTake
                layer.title = pass.name
                if !layer.muted { selected = layers.count }
                layers.append(layer)
            }
            let gain = overdub ? project.inputGain ?? take.autoGain : session.takes[0].track.autoGain
            project = try Arrangement(restoring: layers, selected: selected, dryGain: gain)
            next = try await worker.timeline(project, name: overdub ? track?.title ?? take.title : take.title)
        } else if overdub, let track {
            // Capture and retain only the microphone. Live backing and
            // master FX never become part of the new layer's PCM.
            let layer = try await worker.layer(take, rate: track.rate, offset: start - session.latency, level: session.levelDB)
            try project.append(layer)
            next = try await worker.timeline(project, name: track.title, codec: "Overdub")
        } else {
            next = take
            project = Arrangement(next, inserts: inserts)
        }
        try Task.checkCancellation()
        let rendered = try await prepare(next, reference: ref, request: next.player.request(), project: project)
        try Task.checkCancellation()
        guard recording === session else { throw CancellationError() }
        render?.cancel()
        updating = false
        previousRecording = track.map { snapshot($0) }
        install(next, mix: rendered, reference: ref, position: start, project: project)
        recording = nil
    }

    func undoRecording() {
        guard !locked, let previousRecording else { return }
        if previousRecording.liveEdit {
            arrangement = previousRecording.project
            self.previousRecording = previousRecording.earlierLayer
            editGroup = nil
            schedule(immediate: true)
            return
        }
        stop()
        loading = "Restoring previous track"
        operation = Task {
            do {
                let next = try await worker.restore(previousRecording)
                // When restoring into a blank studio, use the normal open
                // path. Even a previously rejected rack must remain editable
                // so the user can undo it or bypass an effect. Playback stays
                // disabled until a fresh preview has been accepted.
                let rendered: Mix?
                if previousRecording.removedSettings != nil {
                    rendered = nil
                } else {
                    rendered = try await prepare(next, reference: previousRecording.reference,
                                                 request: next.player.request(), project: previousRecording.project)
                }
                try Task.checkCancellation()
                render?.cancel()
                updating = false
                if let saved = previousRecording.removedSettings {
                    restoringBackup = true
                    controls = saved.controls
                    restoringBackup = false
                    bypassedMaster = saved.bypassedMaster
                    presetSelection = saved.preset
                    tempo = saved.tempo
                    looping = saved.loop
                    levelMatch = saved.match
                    format = saved.format
                    exportRate = saved.exportRate
                    pendingReplacement = nil
                }
                install(next, mix: rendered, reference: previousRecording.reference,
                        position: previousRecording.position, original: previousRecording.original,
                        project: previousRecording.project)
                self.previousRecording = previousRecording.earlierLayer
                loading = nil
                if rendered == nil { schedule(immediate: true) }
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
        operation = Task {
            var processing = false
            do {
                let ref = try await worker.reference(url)
                processing = true
                let result = try await prepare(track, reference: ref, request: request, importingReference: true)
                try Task.checkCancellation()
                reference = ref
                mix = result
                liveReady = true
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
        if !inserts.isEmpty { try? replace([], on: .track) }
        if controls == Controls() { schedule(immediate: true) } else { controls = Controls() }
    }

    func stages(on bus: FXBus) -> [FXStage] { bus == .track ? inserts : controls.fx ?? [] }

    func replace(_ stages: [FXStage], on bus: FXBus, group: String? = nil) throws {
        guard !locked else { throw StudioError("Finish the current operation before editing effects.") }
        guard stages.count <= FXBus.capacity else {
            throw StudioError("A rack holds up to \(FXBus.capacity) effects. Remove an effect or choose the other rack.")
        }
        guard stages.allSatisfy(\.valid) else { throw StudioError("Check the effect parameters.") }
        if bus == .master { controls.fx = stages.isEmpty ? nil : stages }
        else if let id = arrangement.active { try changeLayer(id, .inserts(stages, group: group)) }
        else { pendingInserts = stages }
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

    /// For a new recording, an undo or a reference change, publish only
    /// after the entire operation has succeeded. Keep the prior track on error.
    private func prepare(_ track: Track, reference: Reference?, request: UInt64,
                         project: Arrangement? = nil, restoredControls: Controls? = nil,
                         importingReference: Bool = false) async throws -> Mix {
        let state = project ?? arrangement
        let controls = restoredControls ?? self.controls
        let rack = state.selected?.inserts ?? []
        let route = try FXRoute(inserts: rack, controls: controls, layers: state.mixLayers)
        let next = try await worker.master(track, reference: reference, controls: controls,
                                           inserts: rack, layers: state.mixLayers, request: request,
                                           allowPausedMatch: !importingReference)
        try await mixer.publish(track, route: route, settings: next.settings)
        return next
    }

    func presentBackups(opening file: URL? = nil, files: ProjectFiles = .shared) {
        guard !locked, rack == nil, !showLayers, !showOptions, !showImport else { return }
        if playing { position = track?.player.meters.position_seconds ?? 0 }
        stop()
        notice = nil
        let current = track.map {
            ProjectBackup(name: $0.title, arrangement: arrangement, controls: controls,
                          reference: reference, bypassedMaster: bypassedMaster, tempo: tempo.settings)
        }
        let browser = BackupSession(current: current, files: files)
        backups = browser
        if let file { browser.open(file) }
        else { browser.refresh() }
    }

    /// Build a fully independent preview, including reference matching, before
    /// committing. A rejected graph, cancellation or stale sheet keeps every
    /// layer, edit, preset and undo record in the previous window state.
    func restoreProject(_ project: ProjectBackup, in session: BackupSession) async throws {
        guard backups === session else { throw CancellationError() }
        try Task.checkCancellation()
        let next = try await worker.timeline(project.arrangement, name: project.name, keepName: true)
        let mix = try await prepare(next, reference: project.reference, request: next.player.request(),
                                    project: project.arrangement, restoredControls: project.controls)
        try Task.checkCancellation()
        guard backups === session else { throw CancellationError() }
        render?.cancel()
        updating = false
        previousRecording = nil
        presetSelection = nil
        pendingReplacement = nil
        restoringBackup = true
        controls = project.controls
        restoringBackup = false
        bypassedMaster = project.bypassedMaster
        tempo.use(project.tempo)
        install(next, mix: mix, reference: project.reference, project: project.arrangement)
        error = nil
        backups = nil
        notice = "Restored \(project.name)"
        toast?.cancel()
        toast = Task {
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            notice = nil
        }
    }

    private func schedule(immediate: Bool = false, measureOnly: Bool = false) {
        render?.cancel()
        guard let track else { updating = false; return }
        updating = !measureOnly
        let id = track.player.request()
        let settings = controls, ref = reference, rack = inserts, layers = arrangement.mixLayers
        render = Task {
            do {
                let route = try FXRoute(inserts: rack, controls: settings, layers: layers)
                let matching = ref != nil && settings.matchAmount > 0
                var master = settings.resolved(for: track)
                if !measureOnly {
                    // Keep the last accepted curve while a new reference
                    // comparison is in flight. Fader changes are immediate.
                    if matching, let accepted = mix?.settings, accepted.match_enabled != 0 {
                        master.match_enabled = 1
                        master.match_gains_db = accepted.match_gains_db
                        master.match_trim_db = accepted.match_trim_db
                        master.match_width = accepted.match_width
                    }
                    try await mixer.publish(track, route: route, settings: master)
                    try Task.checkCancellation()
                    liveReady = true
                }
                if !immediate && (!playing || matching || levelMatch) {
                    try await Task.sleep(for: .milliseconds(190))
                }
                if playing && !matching && !levelMatch {
                    // No whole-file pass during ordinary playback. The
                    // waveform remains dry until we measure at pause.
                    mix = Mix(settings: master, measurement: track.source, unmeasured: route)
                    updating = false
                    return
                }
                let next = try await worker.master(track, reference: ref, controls: settings, inserts: rack,
                                                   layers: layers, request: id, allowPausedMatch: true)
                if matching { try await mixer.publish(track, route: route, settings: next.settings) }
                try Task.checkCancellation()
                mix = next
                updating = false
            } catch {
                guard !Task.isCancelled else { return }
                // A rejected graph leaves the previous C++ program intact.
                // It may contain a stale mute, solo or insert assignment.
                mix = nil
                updating = false
                liveReady = false
                if recording?.playAlong == true {
                    recording?.interrupt()
                    recording?.playAlong = false
                }
                stop()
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
            guard liveReady else { return }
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
        measureIfNeeded()
    }

    private func measureIfNeeded() {
        if !updating && mix?.unmeasured != nil && !locked {
            schedule(immediate: true, measureOnly: true)
        }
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
        measureIfNeeded()
    }

    func cancelOperation() {
        operation?.cancel()
        exportRevision &+= 1
        if loading != nil {
            loading = nil
            schedule(immediate: true)
        }
        exporting = nil
        renderingStems = false
    }

    func presentExportOptions() {
        guard ready else { return }
        pause()
        pendingStems = nil
        showOptions = true
    }

    func exportStems(_ request: StemRequest) {
        guard ready, let track else { return }
        pause()
        showOptions = false
        let project = arrangement
        exportRevision &+= 1
        let revision = exportRevision
        renderingStems = true
        exporting = 0
        operation = Task {
            do {
                let file = try await worker.stageStems(project, title: track.title, request: request) { [weak self] fraction in
                    Task { @MainActor in
                        if let self, self.exportRevision == revision, let old = self.exporting, fraction > old {
                            self.exporting = fraction
                        }
                    }
                }
                try Task.checkCancellation()
                guard revision == exportRevision else { return }
                stemFile = file
                savingStems = true
                renderingStems = false
                exporting = nil
            } catch {
                guard !Task.isCancelled, revision == exportRevision else { return }
                renderingStems = false
                exporting = nil
                report(error)
            }
        }
    }

    func stemsSaved(_ result: Result<URL, Error>?) {
        savingStems = false
        stemFile = nil
        if let result { saved(result) }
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

extension Studio {
    private func snapshot(_ track: Track, sampler: Bool = false, layer: Bool = false,
                          live: Bool = false) -> PreviousRecording {
        PreviousRecording(audio: track.audio, title: track.title, codec: track.codec, channels: track.channels,
                          reference: reference, position: position, original: original, project: arrangement,
                          sampleSeed: track.sampleSeed, samplerUndo: sampler, layerUndo: layer, liveEdit: live)
    }

    func selectLayer(_ id: UInt64) {
        guard !locked else { return }
        arrangement.select(id)
        editGroup = nil
    }

    func changeLayer(_ id: UInt64, _ change: LayerAdjustment) throws {
        guard !locked, let track else { throw StudioError("Finish the current operation before editing layers.") }
        var next = arrangement
        try next.edit(id) { row in
            switch change {
            case let .level(value): row.level = value
            case let .pan(value): row.pan = value
            case .mute: row.muted.toggle()
            case .solo: row.solo.toggle()
            case let .inserts(rows, _):
                if rows != row.inserts { row.bypassedRack = nil }
                row.inserts = rows
            }
        }
        guard next.layers != arrangement.layers else { return }
        // One undo per slider gesture, without storing every intermediate mix.
        let group = change.group.map { "\(id).\($0)" }
        let now = ContinuousClock.now
        if group == nil || group != editGroup || now - editTime > .milliseconds(450) {
            previousRecording = snapshot(track, layer: true, live: true)
        }
        editGroup = group
        editTime = now
        arrangement = next
        schedule()
    }

    /// The transport and pending measurement are already stopped. Do not
    /// send an empty arrangement to the mixer or leave effects for a new take.
    private func clearLastLayer(_ previous: PreviousRecording) {
        var undo = previous
        undo.removedSettings = RemovedMixSettings(
            controls: controls, bypassedMaster: bypassedMaster, preset: presetSelection,
            tempo: tempo, loop: looping, match: levelMatch, format: format, exportRate: exportRate)
        previousRecording = undo
        track = nil
        mix = nil
        reference = nil
        liveReady = false
        updating = false
        position = 0
        arrangement = Arrangement()
        editGroup = nil
        pendingInserts = []
        presetSelection = nil
        controls = Controls()
        bypassedMaster = nil
        original = false
        looping = false
        levelMatch = false
        tempo = TempoGrid()
        exportRate = 0
        pendingStems = nil
        pendingReplacement = nil
        nextLayerTool = nil
        showImportedLayers = false
        notice = nil
        loading = nil
        showLayers = false
    }

    /// Structural edits allocate a new timeline. Do all I/O, conversion,
    /// measurement and graph setup off the UI thread, then commit as a unit.
    func arrange(_ action: LayerOperation) {
        guard !locked, let track else { return }
        if playing { position = track.player.meters.position_seconds }
        stop()
        render?.cancel()
        _ = track.player.request()
        var previous = snapshot(track, layer: true)
        var project = arrangement
        loading = "Preparing layers"
        operation = Task {
            do {
                switch action {
                case .add(let input):
                    guard !project.full else { throw StudioError("A mix can hold eight layers.") }
                    let loaded = try await worker.load(input)
                    try project.append(await worker.layer(loaded, rate: track.rate))
                case .duplicate:
                    try project.duplicate()
                case .remove:
                    try project.remove()
                    try Task.checkCancellation()
                    previous.retainEarlierLayer(previousRecording)
                    if project.layers.isEmpty {
                        clearLastLayer(previous)
                        return
                    }
                case .offset(let frame):
                    guard let selected = project.selected else { throw StudioError("Select a layer first.") }
                    try project.edit(selected.id) { $0.offset = frame }
                }
                try Task.checkCancellation()
                let next = try await worker.timeline(project, name: track.title)
                let result = try await prepare(next, reference: reference, request: next.player.request(), project: project)
                try Task.checkCancellation()
                updating = false
                previousRecording = previous
                install(next, mix: result, reference: reference, position: previous.position,
                        original: previous.original, project: project)
                loading = nil
            } catch {
                guard !Task.isCancelled else { return }
                loading = nil
                if updating || mix?.unmeasured != nil { schedule(immediate: true) }
                report(error)
            }
        }
    }
}
