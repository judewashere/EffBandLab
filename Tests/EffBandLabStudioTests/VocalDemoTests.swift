import EffBandLabCore
import Foundation
import XCTest
@testable import EffBandLabStudio

@MainActor
final class VocalDemoTests: XCTestCase {
    func testBundledVoiceAndStarterPreset() async throws {
        let storage = "EffBandLab.VocalDemoTests." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: storage))
        defer { defaults.removePersistentDomain(forName: storage) }
        let studio = Studio(presets: PresetLibrary(defaults: defaults))
        studio.load(.vocalDemo)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertTrue(studio.ready)
        XCTAssertFalse(studio.playing)
        let track = try XCTUnwrap(studio.track)
        XCTAssertEqual(track.title, "A Dream Within a Dream")
        XCTAssertEqual(track.channels, 2)
        XCTAssertEqual(track.rate, 44_100)
        XCTAssertEqual(track.audio.frames, 24 * 44_100)
        XCTAssertEqual(track.source.stats.lufs_integrated, -18.7, accuracy: 0.1)
        XCTAssertEqual(track.source.stats.true_peak_db, -3.6, accuracy: 0.1)
        let first = try XCTUnwrap(studio.mix)
        XCTAssertEqual(first.measurement.stats.lufs_integrated, -13, accuracy: 0.1)
        // A centered opening and an audible stereo middle, with quiet loop boundaries.
        let left = try XCTUnwrap(ebl_audio_channel(track.audio.handle, 0))
        let right = try XCTUnwrap(ebl_audio_channel(track.audio.handle, 1))
        func sideRMS(_ seconds: Range<Int>) -> Double {
            let n = 44_100
            var power = 0.0
            for frame in seconds.lowerBound * n ..< seconds.upperBound * n {
                let side = Double(left[frame] - right[frame]) / 2
                power += side * side
            }
            return sqrt(power / Double(n * seconds.count))
        }
        XCTAssertLessThan(sideRMS(0..<2), 0.00003)
        XCTAssertGreaterThan(sideRMS(5..<14), 0.005)
        for i in [0, track.audio.frames - 1] {
            XCTAssertEqual(left[i], 0)
            XCTAssertEqual(right[i], 0)
        }
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let starter = try PresetTransfer.read(root.appendingPathComponent("docs/Shoreline-Voice.effbandlab.json"))
        let preset = try studio.presets.create(name: starter.name, controls: starter.controls)
        try studio.recallPreset(preset)
        await studio.waitForIdle()
        let tuned = try XCTUnwrap(studio.mix)
        XCTAssertEqual(tuned.settings.profile, 5)
        XCTAssertEqual(tuned.settings.auto_gain, 0)
        XCTAssertEqual(tuned.measurement.stats.lufs_integrated, -15.7, accuracy: 0.1)
        XCTAssertLessThanOrEqual(tuned.measurement.stats.true_peak_db, -1.49)
        XCTAssertLessThan(tuned.measurement.stats.correlation, track.source.stats.correlation)
        XCTAssertNotEqual(tuned.measurement.maxs, first.measurement.maxs)
        studio.seek(0.375)
        studio.original = true
        studio.levelMatch = true
        studio.controls.mid = -2
        await studio.waitForIdle()
        XCTAssertTrue(studio.presetModified)
        try studio.recallPreset(preset)
        await studio.waitForIdle()
        XCTAssertFalse(studio.presetModified)
        XCTAssertEqual(studio.analysis?.maxs, track.source.maxs)
        XCTAssertEqual(studio.position, 9, accuracy: 0.001)
        XCTAssertEqual(studio.mix?.measurement.maxs, tuned.measurement.maxs)
        // File export always renders the recalled master, even while monitoring Original.
        studio.format = .wav32
        studio.export()
        await studio.waitForIdle()
        let url = try XCTUnwrap(studio.document?.file.url)
        let output = try StereoPCM.read(url).audio
        XCTAssertEqual(output.frames, track.audio.frames)
        XCTAssertEqual(Measurement(output).maxs, tuned.measurement.maxs)
        if let path = ProcessInfo.processInfo.environment["EBL_CODEC_FIXTURES"] {
            // Cross-check the exported Apple JSON and rendered PCM with the offline page.
            let folder = URL(fileURLWithPath: path).appendingPathComponent("voice")
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try PresetTransfer(preset).data.write(to: folder.appendingPathComponent("preset.json"), options: .atomic)
            try Data(contentsOf: url).write(to: folder.appendingPathComponent("reference-float.wav"), options: .atomic)
            let worker = StudioWorker()
            for (format, name) in [(ExportFormat.wav24, "Master.wav"), (.mp3, "Master-MP3.mp3"),
                                   (.aac, "Master-AAC.m4a"), (.alac, "Master-ALAC.m4a")] {
                let staged = try await worker.stage(track, mix: tuned, format: format, rate: nil) { _ in }
                let exported = try StereoPCM.read(staged.url)
                XCTAssertEqual(exported.channels, 2)
                XCTAssertEqual(exported.audio.frames, track.audio.frames)
                XCTAssertEqual(exported.audio.rate, track.rate)
                try Data(contentsOf: staged.url).write(to: folder.appendingPathComponent(name), options: .atomic)
            }
        }
        studio.saved(.success(url))
        studio.load(.testSignal)
        await studio.waitForIdle()
        XCTAssertTrue(studio.ready)
        XCTAssertEqual(studio.track?.duration, 12)
        XCTAssertEqual(studio.selectedPreset?.name, "Shoreline Voice")
        XCTAssertEqual(studio.controls, starter.controls)
        XCTAssertEqual(studio.position, 0)
        XCTAssertTrue(studio.levelMatch)
        XCTAssertFalse(studio.original)
    }
}
