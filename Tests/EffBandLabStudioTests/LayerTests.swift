import AVFoundation
import EffBandLabCore
import XCTest
@testable import EffBandLabStudio

@MainActor
final class LayerTests: XCTestCase {
    private func gain(_ db: Double) -> FXStage {
        var stage = FXKind.all[0].defaults
        stage.values[1] = db
        return stage
    }

    private func maxError(_ a: [Float], _ b: UnsafePointer<Float>, from start: Int) -> Float {
        var worst: Float = 0
        for i in a.indices { worst = max(worst, abs(a[i] - b[start + i])) }
        return worst
    }

    func testSeparatedStereoMixAndMasterCallbacksStayLiveThroughEdits() async throws {
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source())
        let source = try XCTUnwrap(studio.track)
        let pcm = try SamplePlanes(source.audio)
        try studio.replace([gain(-10)], on: .track)
        try studio.replace([gain(-3)], on: .master)
        studio.arrange(.duplicate)
        await studio.waitForIdle()
        let track = try XCTUnwrap(studio.track)
        XCTAssertNil(studio.error)
        XCTAssertEqual(studio.arrangement.layers.count, 2)
        let a = studio.arrangement.layers[0], b = studio.arrangement.layers[1]
        XCTAssertTrue(a.audio === source.audio)
        XCTAssertTrue(a.asset === b.asset)
        XCTAssertNotEqual(a.id, b.id)
        XCTAssertEqual(b.inserts, [gain(-10)])
        try studio.changeLayer(a.id, .pan(-1))
        try studio.changeLayer(b.id, .pan(1))
        try studio.changeLayer(b.id, .level(-8))
        try studio.replace([gain(-4)], on: .track)
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement.layers.first?.inserts, [gain(-10)])
        XCTAssertEqual(studio.controls.activeFX, [gain(-3)])
        XCTAssertTrue(studio.track?.player === track.player)
        XCTAssertEqual(studio.comparison, "Mix")
        let effects = try XCTUnwrap(studio.mix?.effects)
        let sum = try SamplePlanes(XCTUnwrap(effects.layerSum))
        let feed = try SamplePlanes(effects.audio)
        for i in [10, 804, 4901, 8770] {
            XCTAssertEqual(sum.left[i], pcm.left[i] * Float(pow(10.0, -10.0 / 20)), accuracy: 0.000001)
            XCTAssertEqual(sum.right[i], pcm.right[i] * Float(pow(10.0, -12.0 / 20)), accuracy: 0.000001)
            XCTAssertEqual(feed.left[i], pcm.left[i] * Float(pow(10.0, -13.0 / 20)), accuracy: 0.000001)
            XCTAssertEqual(feed.right[i], pcm.right[i] * Float(pow(10.0, -15.0 / 20)), accuracy: 0.000001)
        }
        studio.original = true
        XCTAssertEqual(studio.analysis?.maxs, effects.layerMeasurement?.maxs)
        studio.togglePlay()
        _ = try output.read(1200)
        let heard = try output.read(2777)
        XCTAssertLessThan(maxError(heard[0], sum.left, from: 1200), 0.000001)
        XCTAssertLessThan(maxError(heard[1], sum.right, from: 1200), 0.000001)

        // All subsequent changes are sent while the audio graph is running.
        try studio.changeLayer(b.id, .solo)
        await studio.waitForIdle()
        XCTAssertNotNil(studio.mix?.unmeasured)
        XCTAssertTrue(studio.playing)
        XCTAssertNil(studio.analysis)
        _ = try output.read(1000)
        let solo = try output.read(512)
        XCTAssertTrue(solo[0].allSatisfy { abs($0) < 0.000001 })
        XCTAssertLessThan(maxError(solo[1], sum.right, from: 4977), 0.000001)
        try studio.changeLayer(b.id, .mute)
        await studio.waitForIdle()
        _ = try output.read(1024)
        XCTAssertTrue(try output.read(512).flatMap { $0 }.allSatisfy { abs($0) < 0.000001 })
        try studio.changeLayer(b.id, .mute)
        try studio.changeLayer(b.id, .solo)
        for value in 1...15 { try studio.changeLayer(b.id, .level(-Double(value))) }
        try studio.edit(.set(0, slot: 1, value: -1), on: .track)
        await studio.waitForIdle()
        XCTAssertTrue(studio.track?.player === track.player)
        XCTAssertTrue(studio.playing)
        let pending = try XCTUnwrap(studio.mix)
        XCTAssertNil(pending.effects)
        XCTAssertEqual(pending.unmeasured?.layers.count, 2)
        XCTAssertEqual(pending.unmeasured?.master, [gain(-3)])
        let worker = StudioWorker()
        let export = try await worker.stage(track, mix: pending, format: .wav32, rate: 44_100) { _ in }
        let external = try StereoPCM.read(export.url).audio
        let left = (0..<source.audio.frames).map { pcm.left[$0] * Float(pow(10.0, -10.0 / 20)) }
        let right = (0..<source.audio.frames).map { pcm.right[$0] * Float(pow(10.0, -16.0 / 20)) }
        let independent = try StereoPCM(left: left, right: right, rate: source.rate)
            .applyingFX([gain(-3)]).rendered(pending.settings, rate: 44_100)
        XCTAssertEqual(external.frames, independent.frames)
        for side: Int32 in [0, 1] {
            let out = try XCTUnwrap(ebl_audio_channel(external.handle, side))
            let reference = try XCTUnwrap(ebl_audio_channel(independent.handle, side))
            var worst: Float = 0
            for i in 0..<min(external.frames, independent.frames) { worst = max(worst, abs(out[i] - reference[i])) }
            XCTAssertLessThan(worst, 0.000001)
        }
        studio.togglePlay()
        await studio.waitForIdle()
        XCTAssertNotNil(studio.mix?.effects?.layerSum)
        XCTAssertNotNil(studio.analysis)
        XCTAssertEqual(studio.arrangement.layers[0].inserts, [gain(-10)])
        XCTAssertTrue(studio.arrangement.layers[0].audio === source.audio)
    }

    func testOffsetRateConversionSourceIsolationAndRemovalUndo() async throws {
        let output = SilentOutput()
        let backing = try SilentOutput.source(12_000, rate: 24_000)
        let studio = try await output.load(backing)
        let other = try SilentOutput.source(4_400, rate: 8_000)
        let file = try StagedFile(format: .wav32)
        try other.write(to: file.url, format: .wav32)
        let bytes = try Data(contentsOf: file.url)
        let first = try XCTUnwrap(studio.arrangement.selected)
        studio.arrange(.add(.file(file.url)))
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        let added = try XCTUnwrap(studio.arrangement.selected)
        XCTAssertEqual(added.audio.rate, 24_000)
        XCTAssertEqual(added.audio.frames, 13_200)
        XCTAssertEqual(studio.track?.audio.frames, 13_200)
        let prior = studio.arrangement
        studio.arrange(.offset(3_217))
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertEqual(studio.arrangement.frames, 16_417)
        XCTAssertEqual(studio.track?.audio.frames, 16_417)
        XCTAssertTrue(studio.arrangement.selected?.audio === added.audio)
        let before = try SamplePlanes(first.audio)
        let samples = try SamplePlanes(added.audio)
        let mix = try SamplePlanes(XCTUnwrap(studio.mix?.effects?.layerSum))
        XCTAssertEqual(mix.left[3_216], before.left[3_216])
        XCTAssertEqual(mix.left[3_269], before.left[3_269] + samples.left[52], accuracy: 0.000001)
        XCTAssertEqual(mix.right[14_112], samples.right[14_112 - 3_217], accuracy: 0.000001)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, prior)
        studio.arrange(.remove)
        await studio.waitForIdle()
        XCTAssertEqual(studio.comparison, "Original")
        XCTAssertEqual(studio.arrangement.layers, [first])
        XCTAssertTrue(studio.track?.audio === first.audio)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, prior)
        XCTAssertEqual(try Data(contentsOf: file.url), bytes)
        studio.load(.testSignal)
        XCTAssertNotNil(studio.pendingReplacement)
        XCTAssertEqual(studio.arrangement, prior)
    }

    func testLastRemovalStopsPlaybackAndUndoRestoresMixWithoutTouchingSavedWork() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let suite = "EffBandLab.RemovalTests." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: folder)
        }
        let output = SilentOutput()
        let studio = Studio(presets: PresetLibrary(defaults: defaults), output: output)
        let file = try StagedFile(format: .wav32)
        try SilentOutput.source(96_000).write(to: file.url, format: .wav32)
        let originalBytes = try Data(contentsOf: file.url)
        studio.load(file.url)
        await studio.waitForIdle()
        let track = try XCTUnwrap(studio.track)
        try studio.replace([gain(-7)], on: .track)
        studio.controls = Controls(profile: 3, intensity: 75, inputGain: -6, low: -2, fx: [gain(-4)])
        try studio.savePreset(name: "Keep this sound")
        let preset = try XCTUnwrap(studio.selectedPreset)
        studio.tempo = TempoGrid(bpm: 138, beatsPerBar: 3, subdivision: 2, showGrid: true, click: true, countInBars: 1)
        studio.looping = true
        studio.levelMatch = true
        studio.original = true
        studio.format = .wav32
        studio.exportRate = 44_100
        studio.loadReference(file.url)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        let reference = try XCTUnwrap(studio.reference)
        let tempo = studio.tempo
        let state = studio.arrangement
        let files = ProjectFiles(directory: folder)
        studio.presentBackups(files: files)
        let backups = try XCTUnwrap(studio.backups)
        await backups.waitForIdle()
        backups.snapshot()
        await backups.waitForIdle()
        let saved = try XCTUnwrap(backups.snapshots.first)
        studio.backups = nil
        studio.seek(0.2)
        studio.togglePlay()
        _ = try output.read(720)
        studio.refresh()
        let position = studio.position
        XCTAssertTrue(output.running)
        studio.controls.mid = 1.5 // Measurement is in flight when removed.
        let controls = studio.controls
        studio.showLayers = true
        studio.arrange(.remove)
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, Arrangement())
        XCTAssertNil(studio.track)
        XCTAssertNil(studio.reference)
        XCTAssertNil(studio.mix)
        XCTAssertNil(studio.waveform)
        XCTAssertNil(studio.analysis)
        XCTAssertNil(studio.selectedPreset)
        XCTAssertFalse(studio.ready || studio.locked || studio.updating || studio.liveReady || studio.playing)
        XCTAssertFalse(studio.showLayers || studio.levelMatch || studio.looping || studio.original)
        XCTAssertFalse(output.running)
        XCTAssertEqual(track.player.meters.playing, 0)
        XCTAssertEqual(studio.position, 0)
        XCTAssertEqual(studio.meterLeft, -120)
        XCTAssertTrue(studio.inserts.isEmpty)
        XCTAssertEqual(studio.controls, Controls())
        XCTAssertEqual(studio.tempo, TempoGrid())
        XCTAssertEqual(studio.exportRate, 0)
        XCTAssertNotNil(studio.previousRecording?.removedSettings)
        let mic = try SyntheticInput()
        studio.presentRecording(device: mic)
        let recording = try XCTUnwrap(studio.recording)
        XCTAssertNil(recording.backing)
        XCTAssertEqual(recording.tempo, TempoGrid())
        XCTAssertEqual(mic.authorizations, 0)
        recording.discard()
        studio.recording = nil
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertEqual(studio.arrangement, state)
        XCTAssertTrue(studio.track?.audio === track.audio)
        XCTAssertTrue(studio.reference?.audio === reference.audio)
        XCTAssertEqual(studio.selectedPresetID, preset.id)
        XCTAssertEqual(studio.controls, controls)
        XCTAssertEqual(studio.mix?.settings.match_enabled, 1)
        XCTAssertEqual(studio.tempo, tempo)
        XCTAssertEqual(studio.format, .wav32)
        XCTAssertEqual(studio.exportRate, 44_100)
        XCTAssertTrue(studio.levelMatch && studio.looping && studio.original && studio.ready && studio.liveReady)
        XCTAssertFalse(studio.playing || output.running)
        XCTAssertEqual(studio.position, position, accuracy: 0.0001)
        XCTAssertEqual(try Data(contentsOf: file.url), originalBytes)
        XCTAssertEqual(PresetLibrary(defaults: defaults).entries.first, preset)
        let onDisk = try await files.read(saved)
        XCTAssertEqual(onDisk.controls, preset.controls)
        XCTAssertEqual(onDisk.arrangement.selected?.inserts, state.selected?.inserts)
    }

    func testRemoveFirstToEmptyAndUndoEveryRemovalPlusPrecedingEdit() async throws {
        let studio = try await SilentOutput().load(SilentOutput.source(2_400))
        for _ in 1..<Arrangement.limit {
            studio.arrange(.duplicate)
            await studio.waitForIdle()
        }
        let original = studio.arrangement
        try studio.changeLayer(try XCTUnwrap(original.active), .pan(0.5))
        var states: [Arrangement] = []
        for _ in 0..<Arrangement.limit {
            let first = try XCTUnwrap(studio.arrangement.layers.first)
            studio.selectLayer(first.id)
            states.append(studio.arrangement)
            studio.arrange(.remove)
            await studio.waitForIdle()
            XCTAssertNil(studio.error)
            XCTAssertFalse(studio.arrangement.layers.contains { $0.id == first.id })
        }
        XCTAssertEqual(studio.arrangement, Arrangement())
        var blank = studio.arrangement
        XCTAssertThrowsError(try blank.remove())
        XCTAssertEqual(studio.previousRecording?.olderLayers.count, Arrangement.limit)
        XCTAssertTrue(studio.previousRecording?.olderLayers.allSatisfy { $0.audio == nil && $0.olderLayers.isEmpty } == true)
        for state in states.reversed() {
            studio.undoRecording()
            await studio.waitForIdle()
            XCTAssertEqual(studio.arrangement, state)
            XCTAssertTrue(studio.ready)
        }
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, original)
        XCTAssertNil(studio.previousRecording)
    }

    func testCancelledRemovalAndFailedNewLoadKeepTheRightUndo() async throws {
        let studio = try await SilentOutput().load(SilentOutput.source(4_800))
        let state = studio.arrangement
        studio.arrange(.remove)
        studio.cancelOperation()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, state)
        XCTAssertNil(studio.previousRecording)
        try studio.replace([gain(-8)], on: .track)
        try studio.replace([gain(-3)], on: .master)
        studio.arrange(.remove)
        await studio.waitForIdle()
        studio.load(FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav"))
        await studio.waitForIdle()
        XCTAssertNil(studio.pendingReplacement)
        XCTAssertNotNil(studio.error)
        XCTAssertNotNil(studio.previousRecording?.removedSettings)
        studio.error = nil
        studio.undoRecording()
        studio.cancelOperation()
        await studio.waitForIdle()
        XCTAssertNotNil(studio.previousRecording?.removedSettings)
        XCTAssertNil(studio.track)
        let fresh = try StagedFile(format: .wav32)
        try SilentOutput.source(2_000, rate: 8_000).write(to: fresh.url, format: .wav32)
        studio.load(fresh.url)
        await studio.waitForIdle()
        XCTAssertTrue(studio.ready)
        XCTAssertNil(studio.pendingReplacement)
        XCTAssertNil(studio.previousRecording)
        XCTAssertEqual(studio.track?.rate, 8_000)
        XCTAssertTrue(studio.inserts.isEmpty)
        XCTAssertEqual(studio.controls, Controls())
    }

    func testSamplerCopiesAtPlayheadAndReplacesOnlySelectedLayer() async throws {
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source(32_000))
        try studio.replace([gain(-4)], on: .track)
        await studio.waitForIdle()
        let first = try XCTUnwrap(studio.arrangement.selected)
        studio.seek(0.5)
        studio.presentSampler(output: output)
        let sampler = try XCTUnwrap(studio.sampler)
        sampler.edit { $0.start = 20; $0.end = 3020; $0.reversed = true }
        sampler.apply(in: studio, asLayer: true, atPlayhead: true)
        await sampler.waitForIdle()
        XCTAssertNil(sampler.error)
        XCTAssertNil(studio.sampler)
        XCTAssertEqual(studio.arrangement.layers.count, 2)
        XCTAssertEqual(studio.arrangement.layers[0], first)
        let second = try XCTUnwrap(studio.arrangement.selected)
        XCTAssertEqual(second.audio.frames, 3000)
        XCTAssertEqual(second.offset, 16_000)
        XCTAssertTrue(second.inserts.isEmpty)
        XCTAssertTrue(second.asset.seed.source === first.audio)
        XCTAssertEqual(try SamplePlanes(second.audio).left[0], try SamplePlanes(first.audio).left[3019])
        try studio.replace([gain(2)], on: .track)
        try studio.changeLayer(second.id, .level(-7))
        await studio.waitForIdle()
        let saved = studio.arrangement
        studio.presentSampler(output: output)
        let reopened = try XCTUnwrap(studio.sampler)
        XCTAssertEqual(reopened.edit.start, 20)
        reopened.edit { $0.reversed = false; $0.start = 2 }
        reopened.apply(in: studio)
        await reopened.waitForIdle()
        XCTAssertNil(reopened.error)
        XCTAssertEqual(studio.arrangement.layers[0], first)
        let updated = try XCTUnwrap(studio.arrangement.selected)
        XCTAssertEqual(updated.id, second.id)
        XCTAssertEqual(updated.audio.frames, 3018)
        XCTAssertEqual(updated.inserts, [gain(2)])
        XCTAssertEqual(updated.offset, 16000)
        XCTAssertEqual(updated.level, -7)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, saved)
    }

    func testSamplerUsesTheSelectedDuplicatesTitle() async throws {
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source(2400, rate: 8000))
        let first = try XCTUnwrap(studio.arrangement.selected)
        studio.arrange(.duplicate)
        await studio.waitForIdle()
        let duplicate = try XCTUnwrap(studio.arrangement.selected)
        XCTAssertNotEqual(duplicate.title, first.title)
        studio.presentSampler(output: output)
        let sampler = try XCTUnwrap(studio.sampler)
        XCTAssertEqual(sampler.title, duplicate.title)
        sampler.edit { $0.end = 1800 }
        sampler.apply(in: studio, asLayer: true)
        await sampler.waitForIdle()
        XCTAssertNil(sampler.error)
        XCTAssertEqual(studio.arrangement.selected?.title, duplicate.title + " · Slice")
        XCTAssertEqual(studio.arrangement.layers.first, first)
        XCTAssertTrue(studio.arrangement.selected?.asset.seed.source === first.audio)
    }

    func testBadInputsCancellationAndLayerCapacityPreservePreviousMix() async throws {
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source(2048, rate: 8000))
        let first = try XCTUnwrap(studio.arrangement.selected)
        XCTAssertThrowsError(try studio.changeLayer(first.id, .level(.nan)))
        XCTAssertThrowsError(try studio.changeLayer(first.id, .pan(.infinity)))
        studio.arrange(.duplicate)
        studio.cancelOperation()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement.layers, [first])
        for _ in 1..<Arrangement.limit {
            studio.arrange(.duplicate)
            await studio.waitForIdle()
            XCTAssertNil(studio.error)
        }
        let before = studio.arrangement
        let track = try XCTUnwrap(studio.track)
        XCTAssertEqual(before.layers.count, 8)
        XCTAssertEqual(Set(before.layers.map(\.id)).count, 8)
        XCTAssertTrue(before.layers.allSatisfy { $0.audio === first.audio })
        for action in [LayerOperation.duplicate, .offset(Int.max), .offset(-1)] {
            studio.error = nil
            studio.arrange(action)
            await studio.waitForIdle()
            XCTAssertNotNil(studio.error)
            XCTAssertTrue(studio.ready)
            XCTAssertTrue(studio.track?.audio === track.audio)
            XCTAssertEqual(studio.arrangement, before)
        }
        studio.error = nil
        studio.presentSampler(output: output)
        let attempted = try XCTUnwrap(studio.sampler)
        attempted.apply(in: studio, asLayer: true)
        await attempted.waitForIdle()
        XCTAssertNotNil(attempted.error)
        XCTAssertEqual(studio.arrangement, before)
        studio.sampler = nil
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement.layers.count, 7)
        let missing = try StagedFile(format: .wav32)
        let safe = studio.arrangement
        studio.arrange(.add(.file(missing.url)))
        await studio.waitForIdle()
        XCTAssertNotNil(studio.error)
        XCTAssertEqual(studio.arrangement, safe)
    }

    func testRecordingLatencyTrimsOnlyLeadingPreRoll() async throws {
        let worker = StudioWorker()
        let source = try SilentOutput.source(2000, rate: 8000)
        let take = try Track(source, title: "Recording", channels: 2)
        let layer = try await worker.layer(take, rate: source.rate, offset: -0.05, level: -4)
        XCTAssertEqual(layer.offset, 0)
        XCTAssertEqual(layer.audio.frames, 1600)
        XCTAssertEqual(try SamplePlanes(layer.audio).left[0], try SamplePlanes(source).left[400])
        XCTAssertEqual(take.audio.frames, 2000)
        XCTAssertEqual(layer.level, -4)
    }

    func testAutomaticGainDependsOnlyOnInitialDrySource() async throws {
        let audio = try SilentOutput.source(4800, rate: 24_000)
        let first = try await SilentOutput().load(audio)
        let second = try await SilentOutput().load(audio)
        let initial = try XCTUnwrap(first.currentAutoGain)
        try first.changeLayer(XCTUnwrap(first.arrangement.active), .level(-9))
        first.arrange(.duplicate)
        second.arrange(.duplicate)
        await first.waitForIdle()
        await second.waitForIdle()
        for layer in second.arrangement.layers { try second.changeLayer(layer.id, .level(-9)) }
        await second.waitForIdle()
        XCTAssertEqual(first.currentAutoGain, initial)
        XCTAssertEqual(second.currentAutoGain, initial)
        XCTAssertEqual(first.mix?.settings.input_gain_db, initial)
        XCTAssertEqual(first.mix?.measurement.maxs, second.mix?.measurement.maxs)
        let layers = first.arrangement
        var changed = layers
        XCTAssertThrowsError(try changed.edit(XCTUnwrap(layers.active)) { $0.pan = 99 })
        XCTAssertThrowsError(try changed.append(XCTUnwrap(layers.selected)))
        XCTAssertEqual(changed, layers)
    }

    func testResourceRejectionStopsStaleGraphAndUndoRecovers() async throws {
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source(8192, rate: 192_000))
        studio.arrange(.duplicate)
        await studio.waitForIdle()
        let before = studio.arrangement
        studio.original = true
        studio.togglePlay()
        XCTAssertTrue(studio.playing)
        _ = try output.read(300)
        // Six 4-second stereo delay lines at this rate exceed the 64 MiB
        // graph budget. The engine rejects them before allocating history.
        let echo = FXStage(slug: "delay", bypass: false, values: [9, 4000, 4000, 0, 0, 0, 0, 1, 0, 0, 1, 0])
        XCTAssertTrue(echo.valid)
        try studio.replace(Array(repeating: echo, count: 6), on: .track)
        await studio.waitForIdle()
        XCTAssertNotNil(studio.error)
        XCTAssertFalse(studio.liveReady)
        XCTAssertFalse(studio.ready)
        XCTAssertFalse(output.running)
        studio.togglePlay()
        XCTAssertFalse(studio.playing)
        studio.error = nil
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertTrue(studio.ready)
        XCTAssertTrue(studio.liveReady)
        XCTAssertEqual(studio.arrangement, before)
        XCTAssertNil(studio.error)

        // Clearing the last layer must not trap a rejected rack in an
        // undo record that can never be loaded to correct its settings.
        studio.arrange(.remove)
        await studio.waitForIdle()
        let single = studio.arrangement
        try studio.replace(Array(repeating: echo, count: 6), on: .track)
        await studio.waitForIdle()
        XCTAssertNotNil(studio.error)
        studio.error = nil
        let rejected = studio.arrangement
        studio.arrange(.remove)
        await studio.waitForIdle()
        XCTAssertNil(studio.track)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, rejected)
        XCTAssertNotNil(studio.error)
        XCTAssertFalse(studio.liveReady || studio.ready || studio.playing || output.running)
        studio.error = nil
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, single)
        XCTAssertTrue(studio.ready)
        XCTAssertNil(studio.error)
    }

    func testRecordedKeysCanBecomeIndependentDryLayer() async throws {
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source(12_000))
        try studio.replace([gain(-8)], on: .track)
        try studio.replace([gain(-3)], on: .master)
        await studio.waitForIdle()
        let prior = studio.arrangement
        let backing = try XCTUnwrap(studio.track)
        studio.seek(0.25)
        studio.presentSampler(output: output)
        let sampler = try XCTUnwrap(studio.sampler)
        sampler.recordKeys()
        sampler.down(60)
        sampler.down(67)
        let block = try output.read(1701)
        sampler.finishPerformance()
        await sampler.waitForIdle()
        let performance = try XCTUnwrap(sampler.performance)
        sampler.apply(in: studio, asLayer: true, atPlayhead: true)
        await sampler.waitForIdle()
        XCTAssertNil(sampler.error)
        XCTAssertEqual(studio.arrangement.layers.count, 2)
        XCTAssertTrue(studio.arrangement.layers[0].audio === backing.audio)
        XCTAssertEqual(studio.arrangement.layers[0].inserts, [gain(-8)])
        let layer = try XCTUnwrap(studio.arrangement.selected)
        XCTAssertTrue(layer.audio === performance.audio)
        XCTAssertTrue(layer.inserts.isEmpty)
        XCTAssertEqual(layer.offset, 3000)
        let raw = try SamplePlanes(layer.audio)
        XCTAssertEqual(raw.left[750], block[0][750])
        let dry = try SamplePlanes(backing.audio)
        let feed = try SamplePlanes(XCTUnwrap(studio.mix?.effects?.audio))
        let expected = (dry.left[3750] * Float(pow(10.0, -8.0 / 20)) + raw.left[750]) * Float(pow(10.0, -3.0 / 20))
        XCTAssertEqual(feed.left[3750], expected, accuracy: 0.000001)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, prior)
    }
}
