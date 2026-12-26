import Foundation
import SwiftUI
import XCTest
#if os(macOS)
import AppKit
#endif
@testable import EffBandLabStudio

@MainActor
final class PresetTests: XCTestCase {
    private struct Storage {
        let suite: String
        let defaults: UserDefaults
        init() throws {
            suite = "EffBandLab.PresetTests." + UUID().uuidString
            defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        }
        func clear() { defaults.removePersistentDomain(forName: suite) }
    }

    private let custom = Controls(profile: 3, intensity: 73.125, autoGain: false, inputGain: -3.4444444444444446,
                                  low: 1.75, mid: -0.5, high: 0.125, eqEnabled: false, ceiling: -1.2,
                                  matchAmount: 47.375)

    func testSharedWindowsFullRecallAndExplicitUpdates() throws {
        let storage = try Storage()
        defer { storage.clear() }
        let library = PresetLibrary(defaults: storage.defaults)
        let first = Studio(presets: library), second = Studio(presets: library)
        XCTAssertEqual(SoundProfile.all.count, 8)
        XCTAssertTrue(library.entries.isEmpty)
        first.controls = custom
        try first.savePreset(name: "  Late Night  ")
        let original = try XCTUnwrap(second.presets.entries.first)
        XCTAssertEqual(original.name, "Late Night")
        XCTAssertNil(first.track)
        XCTAssertFalse(first.presetModified)
        XCTAssertNil(second.selectedPreset)
        try second.recallPreset(original)
        XCTAssertEqual(second.controls, custom)
        first.controls.low = 3
        XCTAssertTrue(first.presetModified)
        XCTAssertFalse(second.presetModified)
        XCTAssertEqual(PresetLibrary(defaults: storage.defaults).entries, [original])
        try first.updatePreset(original)
        XCTAssertFalse(first.presetModified)
        XCTAssertTrue(second.presetModified)
        XCTAssertEqual(second.controls, custom)
        XCTAssertThrowsError(try second.updatePreset(original))
        XCTAssertThrowsError(try library.remove(original))
        XCTAssertThrowsError(try library.rename(original, to: "Stale"))
        let updated = try XCTUnwrap(second.selectedPreset)
        XCTAssertEqual(updated.controls, first.controls)
        try library.rename(updated, to: "New name")
        let renamed = try XCTUnwrap(first.selectedPreset)
        XCTAssertEqual(renamed.id, original.id)
        XCTAssertEqual(renamed.name, "New name")
        XCTAssertEqual(PresetLibrary(defaults: storage.defaults).entries, [renamed])
        try library.remove(renamed)
        XCTAssertNil(first.selectedPreset)
        XCTAssertNil(second.selectedPreset)
        XCTAssertNil(first.selectedPresetID)
        XCTAssertNil(second.selectedPresetID)
        XCTAssertFalse(second.presetModified)
        XCTAssertEqual(second.controls, custom)
        XCTAssertEqual(first.controls.low, 3)
        XCTAssertTrue(PresetLibrary(defaults: storage.defaults).entries.isEmpty)
    }

    func testNamesAndControlLimits() throws {
        let storage = try Storage()
        defer { storage.clear() }
        let library = PresetLibrary(defaults: storage.defaults)
        let first = try library.create(name: "Café", controls: custom)
        let name = String(repeating: "👩🏾‍🔬", count: 40)
        let second = try library.create(name: name, controls: .init())
        XCTAssertEqual(second.name.count, 40)
        XCTAssertEqual(NamedPreset.nameKey("ΟΣ"), NamedPreset.nameKey("ος"))
        for text in ["", " \t\n", "\u{fe0f}", "\u{34f}", " cafe\u{301} ", "CAFÉ", "line\nbreak", "a\u{0}b",
                     "x\u{2028}y", "x\u{2029}y", name + "x", "x" + String(repeating: "\u{301}", count: 8075)] {
            XCTAssertThrowsError(try library.create(name: text, controls: custom))
        }
        XCTAssertThrowsError(try library.rename(second, to: first.name))
        XCTAssertThrowsError(try library.rename(first, to: "  "))
        try library.rename(first, to: "CAFÉ")
        for invalid in [Controls(profile: 8), Controls(profile: -1), Controls(intensity: .nan),
                        Controls(intensity: 100.001), Controls(inputGain: -.infinity), Controls(inputGain: 21),
                        Controls(low: -6.001), Controls(mid: 6.01), Controls(high: .infinity),
                        Controls(ceiling: -7), Controls(ceiling: 0.1), Controls(matchAmount: 101)] {
            XCTAssertThrowsError(try library.create(name: "Invalid", controls: invalid))
            XCTAssertThrowsError(try library.update(second, controls: invalid))
        }
        XCTAssertTrue(Controls(profile: 7, intensity: 0, inputGain: 20, low: -6, mid: 6,
                               high: -6, ceiling: 0, matchAmount: 100).validForPreset)
        XCTAssertEqual(library.entries.count, 2)
        XCTAssertEqual(SoundProfile.all.count, 8)
    }

    func testCorruptOrNewerLibraryIsNeverOverwritten() throws {
        let storage = try Storage()
        defer { storage.clear() }
        let key = PresetLibrary.storageKey
        let library = PresetLibrary(defaults: storage.defaults)
        try library.create(name: "Current", controls: custom)
        let raw = try XCTUnwrap(storage.defaults.data(forKey: key))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: raw) as? [String: Any])
        let rows = try XCTUnwrap(object["presets"] as? [[String: Any]])
        var bad = rows[0]
        var settings = try XCTUnwrap(bad["controls"] as? [String: Any])
        settings["profile"] = 99
        bad["controls"] = settings
        let archives: [Data] = [
            Data("unreadable".utf8),
            Data(#"{"version":1,"version":2,"presets":[]}"#.utf8),
            try JSONSerialization.data(withJSONObject: ["version": 2, "presets": rows]),
            try JSONSerialization.data(withJSONObject: ["version": 1, "presets": rows, "newField": true]),
            try JSONSerialization.data(withJSONObject: ["version": 1, "presets": rows + rows]),
            try JSONSerialization.data(withJSONObject: ["version": 1, "presets": [bad]])
        ]
        for bytes in archives {
            storage.defaults.set(bytes, forKey: key)
            let store = PresetLibrary(defaults: storage.defaults)
            XCTAssertNotNil(store.issue)
            XCTAssertTrue(store.entries.isEmpty)
            XCTAssertThrowsError(try store.create(name: "New", controls: custom))
            XCTAssertEqual(storage.defaults.data(forKey: key), bytes)
        }
        XCTAssertThrowsError(try library.create(name: "Stale", controls: custom))
        XCTAssertEqual(storage.defaults.data(forKey: key), archives.last)
    }

    func testRecallKeepsReferenceAndPreviewInCurrentWindow() async throws {
        let storage = try Storage()
        defer { storage.clear() }
        let studio = Studio(presets: PresetLibrary(defaults: storage.defaults))
        let preset = try studio.presets.create(name: "Tape", controls: custom)
        try studio.recallPreset(preset)
        studio.load(nil)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertEqual(studio.controls, custom)
        XCTAssertEqual(studio.mix?.settings.match_enabled, 0)
        let track = try XCTUnwrap(studio.track)
        let file = try StagedFile(format: .wav32)
        try track.audio.rendered(Controls(profile: 5).settings).write(to: file.url, format: .wav32)
        studio.controls = Controls(matchAmount: 0)
        studio.loadReference(file.url)
        await studio.waitForIdle()
        XCTAssertEqual(studio.mix?.settings.match_enabled, 0)
        let reference = try XCTUnwrap(studio.reference)
        studio.original = true
        studio.looping = true
        studio.levelMatch = true
        studio.format = .alac
        studio.exportRate = 44_100
        try studio.recallPreset(preset)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertTrue(studio.track?.audio === track.audio)
        XCTAssertTrue(studio.reference?.audio === reference.audio)
        XCTAssertEqual(studio.mix?.settings.match_enabled, 1)
        XCTAssertEqual(studio.mix?.settings.profile, custom.profile)
        XCTAssertEqual(studio.mix?.settings.eq_bypass, 1)
        XCTAssertEqual(studio.mix?.settings.input_gain_db, custom.inputGain)
        XCTAssertTrue(studio.original && studio.looping && studio.levelMatch)
        XCTAssertEqual(studio.format, .alac)
        XCTAssertEqual(studio.exportRate, 44_100)
        studio.reset()
        await studio.waitForIdle()
        XCTAssertNil(studio.selectedPreset)
        XCTAssertEqual(studio.presets.entries, [preset])
    }

    #if os(macOS)
    func testPresetSnapshots() throws {
        guard let path = ProcessInfo.processInfo.environment["EBL_SNAPSHOT_DIR"] else {
            throw XCTSkip("Set EBL_SNAPSHOT_DIR to render preset layouts.")
        }
        let directory = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let storage = try Storage()
        defer { storage.clear() }
        let studio = Studio(presets: PresetLibrary(defaults: storage.defaults))
        func snapshot<V: View>(_ content: V, _ file: String, _ w: Int, _ h: Int) throws {
            let view = content.frame(width: CGFloat(w), height: CGFloat(h))
                .background(Ink.background).foregroundStyle(Ink.text).environment(\.colorScheme, .dark)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 1
            let image = try XCTUnwrap(renderer.cgImage)
            let bitmap = NSBitmapImageRep(cgImage: image)
            let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
            // ImageRenderer skips platform-backed scrolling views. Ensure
            // the orange action button rendered along with the sheet header.
            if file.hasPrefix("presets-") {
                var accents = 0
                for y in stride(from: 80, to: h, by: 5) {
                    for x in stride(from: 0, to: w, by: 5) {
                        if let color = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB),
                           color.redComponent > 0.90, color.greenComponent > 0.30,
                           color.greenComponent < 0.65, color.blueComponent < 0.4 { accents += 1 }
                    }
                }
                XCTAssertGreaterThan(accents, 40, file)
            }
            try png.write(to: directory.appendingPathComponent(file + ".png"), options: .atomic)
            XCTAssertEqual(image.width, w)
            XCTAssertEqual(image.height, h)
        }
        for state in ["empty", "saved"] {
            if state == "saved" {
                studio.controls = Controls(profile: 2, intensity: 65, low: -0.8, mid: 0.3, high: 1.2)
                try studio.savePreset(name: "Clear dialogue")
                studio.controls = Controls(profile: 5, intensity: 42, autoGain: false, inputGain: -3.2, ceiling: -1.4)
                try studio.savePreset(name: "Wide stereo")
                studio.controls = Controls(profile: 3, intensity: 60, low: 1.7, mid: -0.5, high: 0.6, ceiling: -1.2)
                try studio.savePreset(name: "Late Night")
                studio.controls.intensity = 72
            }
            try snapshot(PresetBrowser(studio: studio), "presets-\(state)", 534, 554)
            try snapshot(PresetBrowser(studio: studio), "presets-compact-\(state)", 320, 660)
            try snapshot(ProfileBank(studio: studio), "profiles-\(state)", 210, 665)
            try snapshot(ProfileBank(studio: studio, compact: true), "profiles-compact-\(state)", 292, 260)
        }
    }
    #endif
}
