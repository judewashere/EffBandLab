import Foundation
import XCTest
@testable import EffBandLabStudio

@MainActor
final class BandLabImportTests: XCTestCase {
    private let example = #"""
    {"displayName":"Late shift","effects":[
      {"slug":"threeBandEq","bypass":false,"params":{"lowGain":2.75,"midGain":-6.5,"highGain":4,"midFreq":720}},
      {"slug":"unavailableUnit","params":{}},
      {"slug":"ddelayPlus2","bypass":true,"params":{"delayUnitSelection":"delayTimeBeats",
          "delayTimeBeats":"quarterNote","feedback":0.3,"wet":0.2,"dry":0.9}}
    ]}
    """#

    func testOnlyPublicLinksProduceFixedGetRequests() throws {
        let part = String(repeating: "a1", count: 16)
        let id = [part, part, part].joined(separator: "-")
        for token in [id, id + "-user"] {
            for site in ["https://bandlab.com", "https://www.bandlab.com"] {
                let request = try BandLabImport.linkRequest("\(site)/effect-presets/\(token)?source=share#url")
                XCTAssertEqual(request.url?.absoluteString, "https://www.bandlab.com/api/v1.3/effect-presets/" + token)
                XCTAssertEqual(request.httpMethod, "GET")
                XCTAssertNil(request.httpBody)
                XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
                XCTAssertFalse(request.httpShouldHandleCookies)
                XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), "application/json")
                XCTAssertLessThanOrEqual(request.timeoutInterval, 20)
            }
        }
        for host in ["http://www.bandlab.com", "https://www.bandlab.com.example.org",
                     "https://www.bandlab.com@other.invalid", "file:///tmp", "https://bandlab.com:8080"] {
            XCTAssertThrowsError(try BandLabImport.linkRequest(host + "/effect-presets/" + id))
        }
        for invalid in ["", part, id + "-private", id + "\n", id + "/extra", id + "?next=elsewhere", "../" + id] {
            XCTAssertThrowsError(try BandLabImport.request(token: invalid))
        }
        let config = BandLabImport.configuration()
        XCTAssertNil(config.httpCookieStorage)
        XCTAssertNil(config.urlCredentialStorage)
        XCTAssertNil(config.urlCache)
        XCTAssertFalse(config.httpShouldSetCookies)
        XCTAssertLessThanOrEqual(config.timeoutIntervalForResource, 20)

        let request = try BandLabImport.request(token: id)
        let url = try XCTUnwrap(request.url)
        func response(_ status: Int, _ mime: String = "application/json; charset=utf-8",
                      length: Int = 1024, at location: URL? = nil) throws -> HTTPURLResponse {
            try XCTUnwrap(HTTPURLResponse(url: location ?? url, statusCode: status, httpVersion: "HTTP/2",
                                         headerFields: ["Content-Type": mime, "Content-Length": "\(length)"]))
        }
        try BandLabImport.checkResponse(response(200), for: request)
        for status in [204, 301, 302, 307, 401, 403, 404, 410, 429, 500] {
            XCTAssertThrowsError(try BandLabImport.checkResponse(response(status), for: request))
        }
        XCTAssertThrowsError(try BandLabImport.checkResponse(response(200, "text/html"), for: request))
        XCTAssertThrowsError(try BandLabImport.checkResponse(response(200, at: url.appendingPathComponent("else")), for: request))
        XCTAssertThrowsError(try BandLabImport.checkResponse(response(200, length: 262_145), for: request))
    }

    func testBundledConverterOrderTempoAndReview() async throws {
        let converted = try await BandLabImport.review(input: example, localJSON: nil, tempo: 120)
        let value = converted.conversion
        XCTAssertEqual(value.name, "Late shift")
        let stages = try XCTUnwrap(value.controls.fx)
        XCTAssertEqual(stages.map(\.slug), ["threeBandEq", "ddelayPlus2"])
        XCTAssertEqual(stages.map(\.bypass), [false, true])
        XCTAssertEqual(stages[0].title, "EQ3-M")
        XCTAssertEqual(Array(stages[0].values.prefix(5)), [2, 2.75, -6.5, 4, 720])
        XCTAssertEqual(Array(stages[1].values.prefix(2)), [9, 500])
        XCTAssertEqual(Array(stages[1].values.suffix(2)), [0.2, 0.9])
        XCTAssertTrue(value.notes.contains { $0.contains("120 BPM") })
        XCTAssertTrue(value.notes.contains { $0.contains("Skipped") })
        let revision = try await BandLabImport.review(input: "", localJSON: converted.json, tempo: 90)
        let updated = try XCTUnwrap(revision.conversion.controls.fx)
        XCTAssertEqual(updated[1].values[1], 60_000 / 90, accuracy: 0.000_001)
        XCTAssertEqual(stages[0], updated[0])
        XCTAssertThrowsError(try BandLabImport.convert(example, tempo: 19.9))
        XCTAssertThrowsError(try BandLabImport.convert(example, tempo: 300.1))
        XCTAssertThrowsError(try BandLabImport.convert(example, tempo: .nan))
        let mastering = try BandLabImport.convert(#"{"mastering":{"preset":"Tape","intensity":"heavy","inputGain":-2.25}}"#, tempo: 120)
        XCTAssertEqual(mastering.controls.profile, 3)
        XCTAssertEqual(mastering.controls.intensity, 100)
        XCTAssertEqual(mastering.controls.inputGain, -2.25)
        XCTAssertFalse(mastering.controls.autoGain)
        XCTAssertNil(mastering.controls.fx)
    }

    func testJSONFileLimitsAndNativeIsolation() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: url) }
        let file = Data(example.utf8)
        var data = file + Data(repeating: 32, count: BandLabImport.byteLimit - file.count)
        try data.write(to: url)
        guard case let .bandLab(text) = try await PresetTransfer.load(url) else {
            return XCTFail("Expected the BandLab file review path.")
        }
        XCTAssertEqual(try BandLabImport.convert(text, tempo: 120).controls.fx?.count, 2)
        XCTAssertThrowsError(try PresetTransfer.read(url))
        data.append(32)
        XCTAssertThrowsError(try PresetTransfer.imported(data))
        try data.write(to: url)
        XCTAssertThrowsError(try PresetTransfer.readData(url, limit: BandLabImport.byteLimit))
        let native = try PresetTransfer(.init(id: UUID(), name: "Native", controls: Controls()))
        guard case let .native(decoded) = try PresetTransfer.imported(native.data) else {
            return XCTFail("Native preset was sent to the converter.")
        }
        XCTAssertEqual(decoded.name, "Native")
        let oversizedNative = native.data + Data(repeating: 32, count: 16_385 - native.data.count)
        XCTAssertThrowsError(try PresetTransfer.imported(oversizedNative))
        for marker in [#""format":"effbandlab.preset""#, #""controls":{}"#, #""version":2"#] {
            let spoofed = "{" + marker + "," + example.dropFirst()
            XCTAssertThrowsError(try PresetTransfer.imported(Data(spoofed.utf8)))
        }
        for malformed in [
            #"{"effects":[]}"#, #"{"effects":[{"slug":"unknown","params":{}}]}"#,
            #"{"effects":[{"slug":"gain","params":{"gain":3,"gain":7}}]}"#,
            #"{"format":"effbandlab.preset","effects":[{"slug":"gain","params":{"gain":1}}]}"#,
            #"{"effects":[{"slug":"gain","params":{"gain":"3; throw 1"}}]}"#,
            String(decoding: native.data, as: UTF8.self)
        ] {
            XCTAssertThrowsError(try BandLabImport.convert(malformed, tempo: 120))
        }
        XCTAssertThrowsError(try BandLabImport.text(Data([255, 0, 1])))
        XCTAssertThrowsError(try BandLabImport.text(XCTUnwrap(example.data(using: .utf16LittleEndian))))
    }
}
