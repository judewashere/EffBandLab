import EffBandLabCore
import Foundation
import XCTest
@testable import EffBandLabStudio

@MainActor
final class FXPresetTests: XCTestCase {
    private final class MemoryDefaults: UserDefaults {
        var stored: Data?
        override func data(forKey key: String) -> Data? { stored }
        override func object(forKey key: String) -> Any? { stored }
        override func set(_ value: Any?, forKey key: String) { stored = value as? Data }
    }

    private let stages = [
        FXStage(slug: "gain", bypass: true, values: [1, -9.125, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]),
        FXStage(slug: "threeBandEq", bypass: false, values: [2, -9, 8, -7, 920, 220, 7000, 1.2, -4, 0, 1, 0])
    ]

    func testImportOnlyOrSaveAndApply() throws {
        let studio = Studio(presets: PresetLibrary(defaults: MemoryDefaults()))
        studio.controls.low = 1.75
        try studio.savePreset(name: "Active")
        let before = studio.selectedPreset
        let incoming = Controls(intensity: 75, fx: stages)
        try studio.importPreset(name: "Saved", settings: incoming, apply: false)
        XCTAssertEqual(studio.selectedPreset, before)
        XCTAssertEqual(studio.controls.low, 1.75)
        XCTAssertNil(studio.controls.fx)
        XCTAssertThrowsError(try studio.importPreset(name: "Saved", settings: incoming, apply: true))
        XCTAssertEqual(studio.selectedPreset, before)
        XCTAssertNil(studio.controls.fx)
        try studio.importPreset(name: "Applied", settings: incoming, apply: true)
        XCTAssertEqual(studio.selectedPreset?.name, "Applied")
        XCTAssertEqual(studio.controls, incoming)
        XCTAssertFalse(studio.presetModified)
        XCTAssertEqual(studio.presets.entries.count, 3)
    }

    // A deterministic broadband source above the three-second matching
    // minimum. No hardware, user audio or network connection is involved.
    private func source() throws -> StereoPCM {
        var state: UInt32 = 2718
        func sample() -> Float {
            state = state &* 1_664_525 &+ 1_013_904_223
            return Float(Int32(bitPattern: state)) / Float(Int32.max) * 0.2
        }
        let left = (0..<78_000).map { _ in sample() }
        let right = left.map { $0 * 0.65 + sample() * 0.35 }
        return try StereoPCM(left: left, right: right, rate: 24_000)
    }

    func testFXPreviewDrySwitchMatchingAndResampledExport() async throws {
        let track = try Track(source(), title: "Stereo", channels: 2)
        let reference = Reference(title: "Reference", audio: track.audio)
        let worker = StudioWorker()
        let player = track.player
        var controls = Controls(profile: 1, intensity: 55, matchAmount: 37.5, fx: stages)
        let wet = try track.audio.applyingFX(stages)
        var sourceGain = controls.settings
        sourceGain.auto_gain = 0
        sourceGain.input_gain_db = track.autoGain
        let expectedSettings = try wet.matched(to: reference.audio, amount: 0.375, base: sourceGain)
        let mix = try await worker.master(track, reference: reference, controls: controls, request: player.request())
        let effects = try XCTUnwrap(mix.effects)
        XCTAssertEqual(effects.stages, [stages[1]])
        XCTAssertEqual(mix.settings.auto_gain, 0)
        XCTAssertEqual(mix.settings.input_gain_db, track.autoGain, accuracy: 0.000_001)
        XCTAssertNotEqual(ebl_auto_gain_db(wet.handle), track.autoGain)
        XCTAssertEqual(mix.settings.match_enabled, 1)
        XCTAssertEqual(mix.settings.match_trim_db, expectedSettings.match_trim_db, accuracy: 0.000_001)
        XCTAssertEqual(mix.settings.match_width, expectedSettings.match_width, accuracy: 0.000_001)
        let expected = try wet.rendered(expectedSettings)
        let measurement = Measurement(expected)
        XCTAssertTrue(mix.measurement.mins == measurement.mins && mix.measurement.maxs == measurement.maxs)
        XCTAssertFalse(track.source.maxs == measurement.maxs)

        // Exercise the actual player callback before and after the dry
        // switch. Skip the first block of each crossfade.
        let frames = 1024
        var left = [Float](repeating: 0, count: frames), right = left
        player.play(true)
        for index in 0..<4 {
            if index == 2 { player.original(true) }
            ebl_player_render(player.handle, &left, &right, Int32(frames))
            guard index == 1 || index == 3 else { continue }
            let target = index == 1 ? expected : track.audio
            for (side, actual) in [left, right].enumerated() {
                let samples = try XCTUnwrap(ebl_audio_channel(target.handle, Int32(side)))
                let worst = actual.indices.reduce(Float(0)) { max($0, abs(actual[$1] - samples[index * frames + $1])) }
                XCTAssertLessThan(worst, 0.000_001)
            }
        }
        player.play(false)
        player.original(false)
        for rate in [track.rate, 44_100] {
            let staged = try await worker.stage(track, mix: mix, format: .wav32, rate: rate) { _ in }
            let output = try StereoPCM.read(staged.url).audio
            let wanted = try wet.rendered(expectedSettings, rate: rate)
            XCTAssertEqual(output.rate, rate)
            XCTAssertEqual(output.frames, wanted.frames)
            for side: Int32 in [0, 1] {
                let a = try XCTUnwrap(ebl_audio_channel(output.handle, side))
                let b = try XCTUnwrap(ebl_audio_channel(wanted.handle, side))
                let worst = (0..<min(output.frames, wanted.frames)).reduce(Float(0)) { max($0, abs(a[$1] - b[$1])) }
                XCTAssertLessThan(worst, 0.000_001)
            }
        }
        controls.high = 3
        let same = try await worker.master(track, reference: nil, controls: controls, request: player.request())
        XCTAssertTrue(same.effects === effects)
        controls.fx?[1].bypass = true
        let bypass = try await worker.master(track, reference: nil, controls: controls, request: player.request())
        XCTAssertNil(bypass.effects)
        let dry = try track.audio.rendered(controls.resolved(for: track))
        XCTAssertTrue(bypass.measurement.maxs == Measurement(dry).maxs)
        XCTAssertTrue(try track.audio.applyingFX(XCTUnwrap(controls.fx)) === track.audio)
    }

    func testV2RoundTripAndMixedArchive() throws {
        let defaults = MemoryDefaults()
        let library = PresetLibrary(defaults: defaults)
        let plain = try library.create(name: "Original settings", controls: Controls())
        func version(_ data: Data?) throws -> Int {
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(data)) as? [String: Any])
            return try XCTUnwrap(object["version"] as? Int)
        }
        XCTAssertEqual(try version(defaults.stored), 1)
        let settings = Controls(profile: 3, intensity: 31.729, matchAmount: 47.5, fx: stages)
        let saved = try library.create(name: "Converted", controls: settings)
        XCTAssertEqual(try version(defaults.stored), 2)
        XCTAssertEqual(PresetLibrary(defaults: defaults).entries, [saved, plain])
        XCTAssertEqual(try version(PresetTransfer(plain).data), 1)
        let file = try PresetTransfer(saved)
        XCTAssertEqual(try version(file.data), 2)
        guard case let .native(result) = try PresetTransfer.imported(file.data) else {
            return XCTFail("Converted preset must not require a second conversion.")
        }
        XCTAssertEqual(result.controls, settings)
        XCTAssertEqual(result.name, saved.name)
        let studio = Studio(presets: library)
        try studio.recallPreset(saved)
        studio.controls.intensity = 79
        XCTAssertEqual(studio.controls.fx, stages)
        studio.setFXEnabled(false)
        XCTAssertTrue(studio.controls.activeFX.isEmpty)
        XCTAssertEqual(studio.controls.fx?.count, 2)
        XCTAssertTrue(studio.presetModified)
        XCTAssertEqual(library.entries[0], saved)
        studio.setFXEnabled(true, at: 0)
        XCTAssertEqual(studio.controls.activeFX.map(\.slug), ["gain"])
        try studio.updatePreset(saved)
        let current = try XCTUnwrap(studio.selectedPreset)
        XCTAssertEqual(PresetLibrary(defaults: defaults).entries.first?.controls, studio.controls)
        XCTAssertThrowsError(try library.remove(saved))
        try library.remove(current)
        XCTAssertEqual(try version(defaults.stored), 1)
        XCTAssertEqual(PresetLibrary(defaults: defaults).entries, [plain])
        XCTAssertNotNil(studio.controls.fx)
        studio.reset()
        XCTAssertNil(studio.controls.fx)
        XCTAssertEqual(studio.controls, .init())
    }

    func testRejectInvalidChainsAndUnknownFieldsWithoutLosingStorage() throws {
        let controls = Controls(fx: stages)
        let item = NamedPreset(id: UUID(), name: "FX", controls: controls)
        let raw = String(decoding: try PresetTransfer(item).data, as: UTF8.self)
        for (from, to) in [
            (#""version":2"#, #""version":1"#),
            (#""bypass":true"#, #""bypass":false,"bypass":true"#),
            (#""bypass":true"#, #""bypass":1"#),
            (#""slug":"gain""#, #""slug":"gain","gain":3"#),
            (#""slug":"gain""#, #""slug":"1bad""#),
            (#""values":["#, #""values":[0,"#)
        ] {
            let malformed = raw.replacingOccurrences(of: from, with: to)
            XCTAssertNotEqual(malformed, raw)
            XCTAssertThrowsError(try PresetTransfer(data: Data(malformed.utf8)))
        }
        let v1 = try PresetTransfer(NamedPreset(id: UUID(), name: "Plain", controls: .init()))
        let text = String(decoding: v1.data, as: UTF8.self)
        for extra in ["null", "[]", "[{}]"] {
            let malformed = text.replacingOccurrences(of: #""controls":{"#, with: "\"controls\":{\"fx\":\(extra),")
            XCTAssertThrowsError(try PresetTransfer(data: Data(malformed.utf8)))
        }
        for (slot, bad) in [(0, 0.0), (0, 17), (0, 1.01), (1, -97), (1, Double.nan), (1, .infinity),
                            (9, 1), (10, 2.1), (11, -0.001)] {
            var row = stages[0].values
            row[slot] = bad
            XCTAssertFalse(Controls(fx: [.init(slug: "gain", bypass: true, values: row)]).validForPreset)
        }
        XCTAssertFalse(Controls(fx: []).validForPreset)
        XCTAssertFalse(Controls(fx: Array(repeating: stages[0], count: 21)).validForPreset)
        for slug in ["", "🔊", "_EQ", "gain\n", "gain()", "ab-c", String(repeating: "z", count: 49)] {
            XCTAssertFalse(FXStage(slug: slug, bypass: false, values: stages[0].values).valid)
        }
        let long = "xx" + String(repeating: "\u{301}", count: 3839)
        XCTAssertEqual(long.utf8.count, PresetTransfer.fxNameLimit)
        let maximal = Controls(fx: Array(repeating: stages[1], count: 20))
        let large = try PresetTransfer(NamedPreset(id: UUID(), name: long, controls: maximal))
        XCTAssertEqual(try PresetTransfer(data: large.data).controls, maximal)
        XCTAssertThrowsError(try PresetTransfer(NamedPreset(id: UUID(), name: long + "x", controls: maximal)))
        let defaults = MemoryDefaults()
        try PresetLibrary(defaults: defaults).create(name: "Keep", controls: controls)
        let archive = String(decoding: try XCTUnwrap(defaults.stored), as: UTF8.self)
        for old in [archive.replacingOccurrences(of: #""version":2"#, with: #""version":1"#),
                    archive.replacingOccurrences(of: #""bypass":true"#, with: #""bypass":true,"new":1"#)] {
            defaults.stored = Data(old.utf8)
            let failed = PresetLibrary(defaults: defaults)
            XCTAssertNotNil(failed.issue)
            XCTAssertThrowsError(try failed.create(name: "Should fail", controls: Controls()))
            XCTAssertEqual(defaults.stored, Data(old.utf8))
        }
    }
}
