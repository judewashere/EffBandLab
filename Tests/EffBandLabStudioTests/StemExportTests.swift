import Foundation
import XCTest
@testable import EffBandLabStudio

/// Parse the stored ZIP records separately, then let AudioToolbox decode the
/// exported WAVs. This exercises the real file contract, not just the mixer.
@MainActor final class StemExportTests: XCTestCase {
    struct Entry {
        let name: String
        let samples: SamplePlanes
    }
    private func read(_ url: URL) throws -> [Entry] {
        let zip = try Data(contentsOf: url)
        func u16(_ i: Int) -> Int {
            Int(zip[i]) | Int(zip[i+1]) << 8
        }
        func u32(_ i: Int) -> Int { u16(i) | (u16(i+2) << 16) }
        var result: [Entry] = []
        var offsets: [Int] = []
        var cursor = 0
        while cursor < zip.count - 30 && u32(cursor) == 0x04034b50 {
            offsets.append(cursor)
            XCTAssertEqual(u16(cursor + 6), 0x0800)
            XCTAssertEqual(u16(cursor + 8), 0)
            let length = u32(cursor + 18)
            XCTAssertEqual(length, u32(cursor + 22))
            let nameStart = cursor + 30
            let nameEnd = nameStart + u16(cursor + 26)
            let start = nameEnd + u16(cursor + 28)
            let end = start + length
            guard end <= zip.count else { throw StudioError("Truncated WAV") }
            let name = String(decoding: zip[nameStart..<nameEnd], as: UTF8.self)
            XCTAssertFalse(name.contains("/"))
            XCTAssertFalse(name.contains("\\"))
            XCTAssertFalse(name.contains(":"))
            XCTAssertFalse(name.contains("private"))
            let wav = zip.subdata(in: start..<end)
            XCTAssertEqual(UInt32(u32(cursor + 14)), ProjectArchive.crc(wav))
            XCTAssertEqual(u16(start + 20), 3)
            XCTAssertEqual(u16(start + 22), 2)
            XCTAssertEqual(u16(start + 34), 32)
            XCTAssertEqual(u32(start + 4), length - 8)
            XCTAssertEqual(u32(start + 54), length - 58)
            let file = try StagedFile(format: .wav32)
            try wav.write(to: file.url)
            let (pcm, channels) = try StereoPCM.read(file.url)
            XCTAssertEqual(channels, 2)
            result.append(Entry(name: name, samples: try SamplePlanes(pcm)))
            cursor = end
        }
        let directory = cursor
        for (index, offset) in offsets.enumerated() {
            guard cursor + 46 < zip.count else { throw StudioError("Missing central directory") }
            XCTAssertEqual(u32(cursor), 0x02014b50)
            XCTAssertEqual(u32(cursor + 42), offset)
            XCTAssertEqual(u32(cursor + 16), u32(offset + 14))
            let size = u16(cursor + 28)
            let at = cursor + 46
            XCTAssertEqual(String(decoding: zip[at..<(at+size)], as: UTF8.self), result[index].name)
            cursor += 46 + size + u16(cursor + 30) + u16(cursor + 32)
        }
        XCTAssertEqual(cursor + 22, zip.count)
        XCTAssertEqual(u32(cursor), 0x06054b50)
        XCTAssertEqual(u16(cursor + 10), result.count)
        XCTAssertEqual(u32(cursor + 12), cursor - directory)
        XCTAssertEqual(u32(cursor + 16), directory)
        return result
    }

    private func arrangement() throws -> Arrangement {
        var boost = FXKind.all[0].defaults
        boost.values[1] = 6
        var ignored = FXKind.all[0].defaults
        ignored.values[1] = -30
        ignored.bypass = true
        let base = try Track(SilentOutput.source(72_100), title: "Bed / Synth", channels: 2)
        let one = [Float](repeating: 0.75, count: 3000)
        let two = [Float](repeating: -0.5, count: 3000)
        let clip = try Track(StereoPCM(left: one, right: two, rate: 24_000),
                             title: "/private/session/Lead 🎤.wav", channels: 2)
        var backing = StudioLayer(base)
        backing.solo = true
        backing.level = -9
        var lead = StudioLayer(clip, inserts: [boost, ignored])
        lead.offset = 32_237
        lead.pan = -0.25
        lead.level = 3
        var alternate = StudioLayer(clip)
        alternate.offset = 32_238
        alternate.muted = true
        return try Arrangement(restoring: [backing, lead, alternate], selected: 0, dryGain: -1)
    }

    func testBothIncludesOnlyExplicitSourcesAndNoMasterOrNormalization() async throws {
        let mix = try arrangement()
        var request = StemRequest(mix, mode: .both)
        XCTAssertEqual(request.selected, [mix.layers[0].id])
        let audible = try StemFile(mix, title: "Project", request: request) { _ in }
        XCTAssertEqual(try read(audible.url).count, 2)
        request.selected = Set(mix.layers.map(\.id))
        let file = try StemFile(mix, title: "/private/session/Mix", request: request) { _ in }
        XCTAssertEqual(file.url.lastPathComponent, "Mix - Stems.zip")
        let entries = try read(file.url)
        XCTAssertEqual(entries.count, 6)
        guard entries.count == 6 else { return }
        XCTAssertEqual(Set(entries.map(\.name)).count, 6)
        for entry in entries {
            XCTAssertEqual(entry.samples.source.rate, 24_000)
            XCTAssertEqual(entry.samples.source.frames, 72_100)
        }
        XCTAssertTrue(entries[1].name.hasSuffix("Lead 🎤.wav - Dry.wav"))
        XCTAssertTrue(entries[4].name.hasSuffix("Processed.wav"))
        let gain = pow(10.0, 9.0 / 20.0)
        let dry = entries[1].samples
        let processed = entries[4].samples
        for frame in [0, 32_236, 35_237, 71_999] {
            XCTAssertEqual(dry.left[frame], 0)
            XCTAssertEqual(processed.right[frame], 0)
        }
        for frame in [32_237, 32_767, 32_768, 35_236] {
            XCTAssertEqual(dry.left[frame], 0.75)
            XCTAssertEqual(dry.right[frame], -0.5)
            XCTAssertEqual(processed.left[frame], Float(0.75 * gain), accuracy: 1e-6)
            XCTAssertEqual(processed.right[frame], Float(-0.5 * 0.75 * gain), accuracy: 1e-6)
        }
        XCTAssertGreaterThan(processed.left[32_237], 1)
        XCTAssertEqual(entries[5].samples.left[32_238], 0.75)
        XCTAssertEqual(entries[2].samples.left[32_237], 0)
        let reference = try SamplePlanes(mix.layers.summed(rate: mix.rate, frames: mix.frames, inserts: true))
        for frame in stride(from: 0, to: mix.frames, by: 29) {
            XCTAssertEqual(entries[3].samples.left[frame], reference.left[frame])
            XCTAssertEqual(entries[3].samples.right[frame], reference.right[frame])
        }
        XCTAssertTrue(mix.layers[0].solo)
        XCTAssertTrue(mix.layers[2].muted)
        if let path = ProcessInfo.processInfo.environment["EBL_STEM_FIXTURES"] {
            let output = URL(fileURLWithPath: path, isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            try Data(contentsOf: file.url).write(to: output.appendingPathComponent("apple-stems.zip"), options: .atomic)
        }
    }

    func testSelectedProcessedStemsRecombineToMatchTheLiveBusIncludingEffectBoundaries() throws {
        var mix = try arrangement()
        var echo = FXKind.all[8].defaults
        echo.values[1] = 51
        echo.values[2] = 99
        echo.values[3] = 0.3
        echo.values[10] = 0.5
        echo.values[11] = 1
        let first = mix.layers[0].id, second = mix.layers[1].id
        try mix.edit(first) { $0.solo = false }
        try mix.edit(second) { $0.inserts = [echo] }
        let request = StemRequest(mix, mode: .processed)
        let file = try StemFile(mix, title: "Project", request: request) { _ in }
        let entries = try read(file.url)
        guard entries.count == 2 else { return XCTFail("Expected two audible layers") }
        let mixed = try SamplePlanes(mix.layers.summed(rate: mix.rate, frames: mix.frames, inserts: true))
        let a = entries[0].samples, b = entries[1].samples
        var peakError: Float = 0
        for i in 0..<mix.frames {
            peakError = max(peakError, abs(a.left[i] + b.left[i] - mixed.left[i]),
                            abs(a.right[i] + b.right[i] - mixed.right[i]))
        }
        XCTAssertLessThan(peakError, 1e-6)
        // The current mixer processes only the finite clip. Its delay appears
        // inside the clip, and no tail can leak into the following padding.
        XCTAssertGreaterThan(abs(b.right[34_615] + 0.5), 0.01)
        XCTAssertEqual(b.right[35_400], 0)
    }

    func testExportCancellationBadSelectionAndTemporaryFileCleanup() async throws {
        let studio = try await SilentOutput().load(SilentOutput.source(36_100))
        let prior = studio.arrangement
        var request = StemRequest(prior)
        request.selected.removeAll()
        studio.exportStems(request)
        await studio.waitForIdle()
        XCTAssertNotNil(studio.error)
        XCTAssertNil(studio.stemFile)
        XCTAssertFalse(studio.locked)
        studio.error = nil
        request = StemRequest(prior, mode: .both)
        studio.exportStems(request)
        studio.cancelOperation()
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertNil(studio.stemFile)
        XCTAssertFalse(studio.locked)
        studio.tempo.click = true
        try studio.edit(.append([FXKind.all[5].defaults]), on: .master)
        await studio.waitForIdle()
        studio.exportStems(request)
        await studio.waitForIdle()
        let url = try XCTUnwrap(studio.stemFile?.url)
        XCTAssertTrue(studio.savingStems)
        XCTAssertTrue(studio.locked)
        let result = try read(url)
        XCTAssertEqual(result.count, 2)
        XCTAssertEqual(result[0].samples.left[200], result[1].samples.left[200])
        XCTAssertEqual(result[0].samples.left[200], try SamplePlanes(XCTUnwrap(prior.layers.first).audio).left[200])
        studio.stemsSaved(nil)
        XCTAssertFalse(studio.locked)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
        XCTAssertEqual(studio.arrangement, prior)
    }
}
