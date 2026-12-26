import Foundation
import XCTest
@testable import EffBandLabStudio

final class PresetTransferTests: XCTestCase {
    private let example = Data(#"{"format":"effbandlab.preset","version":1,"name":"Late Night","controls":{"profile":0,"intensity":50,"autoGain":true,"inputGain":-4.5,"low":0,"mid":0,"high":0,"eqEnabled":true,"ceiling":-1,"matchAmount":70}}"#.utf8)

    func testPortableSchemaAndFullPrecision() throws {
        let file = try PresetTransfer(data: example)
        XCTAssertEqual(file.name, "Late Night")
        XCTAssertEqual(file.suggestedName, "Late Night.effbandlab.json")
        XCTAssertEqual(file.controls, Controls())
        let custom = Controls(profile: 7, intensity: 89.987654321, autoGain: false, inputGain: -6.123456789012345,
                              low: 0.3333333333333333, mid: -2.5, high: 1.125, eqEnabled: false, ceiling: -0.5,
                              matchAmount: 0.00123456789)
        let entry = NamedPreset(id: UUID(), name: "My.mix:v2 / 🌊", controls: custom)
        let portable = try PresetTransfer(entry)
        let roundTrip = try PresetTransfer(data: portable.data)
        XCTAssertEqual(roundTrip.controls, custom)
        XCTAssertEqual(roundTrip.name, entry.name)
        XCTAssertEqual(roundTrip.suggestedName, "My.mix_v2 _ 🌊.effbandlab.json")
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: portable.data) as? [String: Any])
        XCTAssertEqual(Set(root.keys), ["format", "version", "name", "controls"])
        XCTAssertEqual(root["format"] as? String, "effbandlab.preset")
        XCTAssertEqual(root["version"] as? Int, 1)
        let controls = try XCTUnwrap(root["controls"] as? [String: Any])
        XCTAssertEqual(Set(controls.keys), ["profile", "intensity", "autoGain", "inputGain", "low", "mid",
                                            "high", "eqEnabled", "ceiling", "matchAmount"])
    }

    func testRejectInvalidPresetDocuments() throws {
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: example) as? [String: Any])
        let settings = try XCTUnwrap(root["controls"] as? [String: Any])
        func reject(_ value: [String: Any], reason: String) throws {
            let data = try JSONSerialization.data(withJSONObject: value)
            XCTAssertThrowsError(try PresetTransfer(data: data), reason)
        }
        for key in root.keys {
            var partial = root
            partial.removeValue(forKey: key)
            try reject(partial, reason: "Missing \(key)")
        }
        for key in settings.keys {
            var partial = settings, object = root
            partial.removeValue(forKey: key)
            object["controls"] = partial
            try reject(object, reason: "Missing \(key)")
        }
        let wrong: [(String, Any)] = [
            ("format", "other.preset"), ("version", 2), ("version", true), ("version", "1"),
            ("name", " \n"), ("name", false), ("name", String(repeating: "a", count: 41)),
            ("id", UUID().uuidString), ("audio", "file.wav"), ("controls", [1, 2])
        ]
        for (key, value) in wrong {
            var object = root
            object[key] = value
            try reject(object, reason: "Invalid \(key): \(value)")
        }
        let invalid: [(String, Any)] = [
            ("profile", 7.5), ("profile", 8), ("profile", -1), ("autoGain", 1), ("autoGain", "true"),
            ("eqEnabled", 0), ("eqEnabled", NSNull()), ("ceiling", 0.1), ("ceiling", -6.1),
            ("low", -6.5), ("mid", 7), ("high", true), ("intensity", "50"), ("intensity", 101),
            ("inputGain", 20.1), ("matchAmount", -1), ("matchAmount", 101), ("unknown", 12)
        ]
        for (key, value) in invalid {
            var controls = settings, object = root
            controls[key] = value
            object["controls"] = controls
            try reject(object, reason: "Invalid \(key): \(value)")
        }
        let text = try XCTUnwrap(String(data: example, encoding: .utf8))
        for number in ["NaN", "Infinity", "-Infinity", "1e999"] {
            XCTAssertThrowsError(try PresetTransfer(data: Data(text.replacingOccurrences(of: "-4.5", with: number).utf8)))
        }
        for invalid in [Data(), Data([255]), example.dropLast(), Data("null".utf8)] {
            XCTAssertThrowsError(try PresetTransfer(data: invalid))
        }
    }

    func testUnambiguousUTF8AndEscapes() throws {
        let text = try XCTUnwrap(String(data: example, encoding: .utf8))
        for encoding: String.Encoding in [.utf16BigEndian, .utf16LittleEndian, .utf32LittleEndian, .utf32BigEndian] {
            let data = try XCTUnwrap(text.data(using: encoding))
            XCTAssertThrowsError(try PresetTransfer(data: data))
        }
        for (before, replacement) in [
            ("}}", ", }}"), ("}}", "},\n}"),
            (#""version":1"#, #""version":1,"version":2"#),
            (#""low":0"#, #""low":0,"low":5"#),
            (#""low":0"#, #""low":0,"\u006cow":5"#)
        ] {
            XCTAssertThrowsError(try PresetTransfer(data: Data(text.replacingOccurrences(
                of: before, with: replacement).utf8)))
        }
        let portable = NamedPreset(id: UUID(), name: #"\: "A:B""#, controls: Controls())
        let data = try PresetTransfer(portable).data
        XCTAssertEqual(try PresetTransfer(data: data).name, portable.name)
        XCTAssertEqual(try NamedPreset.cleanName("\u{FEFF}Song\u{FEFF}"), "Song")
        XCTAssertEqual(try NamedPreset.cleanName("a\u{200B}"), "a\u{200B}")
        XCTAssertThrowsError(try NamedPreset.cleanName("\u{200B} \u{200D}"))
        // A single grapheme can contain many combining marks. Check actual
        // bytes at the name boundary, reserving 512 bytes for either writer.
        let long = "xx" + String(repeating: "\u{301}", count: 7935)
        XCTAssertEqual(long.utf8.count, PresetTransfer.byteLimit - 512)
        let large = NamedPreset(id: UUID(), name: long, controls: Controls())
        XCTAssertEqual(try PresetTransfer(data: PresetTransfer(large).data).name, long)
        var tooLarge = large
        tooLarge.name += "x"
        XCTAssertThrowsError(try PresetTransfer(tooLarge))
    }

    func testBoundedFileReads() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("web.effbandlab.json")
        var data = example + Data(repeating: 32, count: 16_384 - example.count)
        try data.write(to: url)
        XCTAssertEqual(try PresetTransfer.read(url).controls, Controls())
        data.append(32)
        try data.write(to: url)
        XCTAssertThrowsError(try PresetTransfer.read(url))
        XCTAssertThrowsError(try PresetTransfer(data: data))
        XCTAssertThrowsError(try PresetTransfer.read(folder))
    }
}
