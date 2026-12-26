import Foundation
import XCTest
@testable import EffBandLabStudio

@MainActor final class StemImportTests: XCTestCase {
    private func directory() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return root
    }

    private func item(_ url: URL, rate: Double, frames: Int, offset: Int, value: Float, format: ExportFormat) throws -> URL {
        var left = [Float](repeating: 0, count: frames), right = left
        left[offset] = value
        right[offset] = -value
        let pcm = try StereoPCM(left: left, right: right, rate: rate)
        try pcm.write(to: url, format: format)
        return url
    }

    private func index(_ studio: Studio, _ urls: [URL]) async throws -> StemImport {
        studio.presentStemImport(urls)
        let session = try XCTUnwrap(studio.stemImport)
        await session.waitForIdle()
        XCTAssertNil(session.error)
        return session
    }

    func testLooseWAVAndM4AStayAlignedAtZeroAndUndoTogether() async throws {
        let dir = try directory()
        let wav = try item(dir.appendingPathComponent("Kick 01.wav"), rate: 24_000, frames: 4_800,
                           offset: 800, value: 0.125, format: .wav32)
        let m4a = try item(dir.appendingPathComponent("Vocal 02.m4a"), rate: 48_000, frames: 12_000,
                           offset: 1_600, value: 0.25, format: .alac)
        let bytes = try Data(contentsOf: wav)
        let studio = try await SilentOutput().load(SilentOutput.source(7_200))
        let base = try XCTUnwrap(studio.arrangement.active)
        try studio.changeLayer(base, .level(-5))
        try studio.changeLayer(base, .inserts([FXKind.all[0].defaults], group: nil))
        await studio.waitForIdle()
        studio.seek(0.41)
        let previous = studio.arrangement
        let session = try await index(studio, [wav, m4a])
        XCTAssertEqual(session.capacity, 7)
        XCTAssertEqual(session.selected, [0, 1])
        XCTAssertEqual(previous, studio.arrangement)
        session.commit(in: studio)
        await session.waitForIdle()
        XCTAssertNil(studio.stemImport)
        XCTAssertNil(session.error)
        let layers = studio.arrangement.layers
        guard layers.count == 3 else { return XCTFail("Expected new layers") }
        XCTAssertEqual(layers[0], previous.selected)
        XCTAssertEqual(layers[1].title, "Kick 01")
        XCTAssertEqual(layers[2].title, "Vocal 02")
        XCTAssertEqual(layers[2].audio.frames, 6000)
        for layer in layers.dropFirst() {
            XCTAssertTrue(layer.unity)
            XCTAssertTrue(layer.inserts.isEmpty)
            let source = try SamplePlanes(layer.audio)
            let peak = try XCTUnwrap((0..<layer.audio.frames).max { abs(source.left[$0]) < abs(source.left[$1]) })
            XCTAssertEqual(peak, 800)
            XCTAssertEqual(source.right[peak], -source.left[peak], accuracy: 1e-6)
        }
        XCTAssertEqual(studio.arrangement.active, layers[1].id)
        XCTAssertEqual(try Data(contentsOf: wav), bytes)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, previous)
        XCTAssertEqual(studio.progress, 0.41, accuracy: 0.001)
    }

    func testCancelledAndFailedBatchNeverInstallFirstSuccessfulFile() async throws {
        let dir = try directory()
        let wav = try item(dir.appendingPathComponent("Drums.wav"), rate: 24_000, frames: 3_200,
                           offset: 456, value: 0.5, format: .wav32)
        let other = dir.appendingPathComponent("Broken.wav")
        try Data("not a recording".utf8).write(to: other)
        let studio = try await SilentOutput().load(SilentOutput.source(8500))
        let prior = studio.arrangement
        let session = try await index(studio, [wav, other])
        session.commit(in: studio)
        session.cancel()
        await session.waitForIdle()
        XCTAssertEqual(studio.arrangement, prior)
        XCTAssertFalse(session.busy)
        XCTAssertNil(session.error)
        session.commit(in: studio)
        await session.waitForIdle()
        XCTAssertTrue(studio.stemImport === session)
        XCTAssertEqual(studio.arrangement, prior)
        XCTAssertNil(studio.previousRecording)
        XCTAssertTrue(session.error?.contains("Broken") == true)
        session.toggle(1)
        session.commit(in: studio)
        await session.waitForIdle()
        XCTAssertEqual(studio.arrangement.layers.count, 2)
        XCTAssertNil(session.error)
    }

    func testSelectSubsetWithinAvailableSpaceAndRejectOtherFormats() async throws {
        let dir = try directory()
        let wav = try item(dir.appendingPathComponent("First.wav"), rate: 24_000, frames: 1200,
                           offset: 301, value: 0.125, format: .wav32)
        let urls = try (0..<11).map { n in
            let url = dir.appendingPathComponent("Part \(n).wav")
            try FileManager.default.copyItem(at: wav, to: url)
            return url
        }
        let studio = Studio(output: SilentOutput())
        let session = try await index(studio, urls)
        XCTAssertEqual(session.selected, Set(0..<8))
        session.toggle(10)
        XCTAssertFalse(session.selected.contains(10))
        session.toggle(2)
        session.toggle(10)
        XCTAssertTrue(session.selected.contains(10))
        session.deselectAll()
        XCTAssertFalse(session.canCommit)
        session.toggle(7)
        session.toggle(10)
        session.commit(in: studio)
        await session.waitForIdle()
        XCTAssertEqual(studio.arrangement.layers.map(\.title), ["Part 7", "Part 10"])
        XCTAssertEqual(studio.arrangement.rate, 24_000)
        XCTAssertNil(studio.error)
        for ext in ["eblproj", "mid", "midi", "zip"] {
            let invalid = dir.appendingPathComponent("Wrong." + ext)
            XCTAssertThrowsError(try StemCatalog(urls: [wav, invalid]))
        }
        XCTAssertThrowsError(try StemCatalog(urls: []))
        XCTAssertThrowsError(try StemCatalog(urls: Array(repeating: wav, count: 513)))
    }

    func testExportedPairsPreferDryAndImportTheChosenVersionOnce() async throws {
        var first = StudioLayer(try Track(SilentOutput.source(1_600), title: "Piano", channels: 2))
        var second = StudioLayer(try Track(SilentOutput.source(900), title: "Piano", channels: 2))
        first.level = -6
        second.level = -12
        second.offset = 550
        let base = try Arrangement(restoring: [first, second], selected: 0, dryGain: 0)
        let file = try StemFile(base, title: "Studio", request: .init(base, mode: .both)) { _ in }
        let studio = Studio(output: SilentOutput())
        let session = try await index(studio, [file.url])
        XCTAssertEqual(session.catalog?.parts.count, 2)
        XCTAssertEqual(session.catalog?.reader?.entries.count, 4)
        XCTAssertTrue(session.processed.isEmpty)
        session.useProcessed(true, for: 1)
        session.commit(in: studio)
        await session.waitForIdle()
        XCTAssertNil(session.error)
        let layers = studio.arrangement.layers
        guard layers.count == 2 else { return XCTFail("Expected one choice per version pair") }
        let dry = try SamplePlanes(layers[0].audio)
        let processed = try SamplePlanes(layers[1].audio)
        XCTAssertEqual(dry.right[0], try SamplePlanes(first.audio).right[0])
        XCTAssertEqual(processed.right[549], 0)
        XCTAssertEqual(processed.right[550], Float(0.24 * pow(10.0, -12.0 / 20.0)), accuracy: 1e-6)
        XCTAssertEqual(processed.right[1450], 0)
        XCTAssertTrue(layers.allSatisfy { $0.inserts.isEmpty && $0.unity })
    }

    func testOptionalWebStemsInterchange() async throws {
        guard let path = ProcessInfo.processInfo.environment["EBL_STEM_FIXTURES"] else { return }
        let url = URL(fileURLWithPath: path, isDirectory: true).appendingPathComponent("web-stems.zip")
        let studio = Studio(output: SilentOutput())
        let session = try await index(studio, [url])
        let catalog = try XCTUnwrap(session.catalog)
        let archive = try XCTUnwrap(catalog.reader)
        XCTAssertEqual(catalog.parts.count, 4)
        XCTAssertEqual(archive.entries.count, 8)
        session.useProcessed(true, for: 1)
        session.commit(in: studio)
        await session.waitForIdle()
        XCTAssertNil(session.error)
        XCTAssertNil(studio.stemImport)
        XCTAssertEqual(studio.arrangement.rate, 48_000)
        XCTAssertEqual(studio.arrangement.layers.count, 4)
        for (i, layer) in studio.arrangement.layers.enumerated() {
            let file = try archive.extract(archive.entries[i == 1 ? 5 : i])
            let bytes = try Data(contentsOf: file.url)
            XCTAssertEqual(bytes.count, 44 + layer.audio.frames * 8)
            let samples = try SamplePlanes(layer.audio)
            let equal = bytes.withUnsafeBytes { p in
                for n in 0..<layer.audio.frames {
                    let at = 44 + n * 8
                    if samples.left[n] != p.loadUnaligned(fromByteOffset: at, as: Float.self) ||
                        samples.right[n] != p.loadUnaligned(fromByteOffset: at + 4, as: Float.self) { return false }
                }
                return true
            }
            XCTAssertTrue(equal, "Layer \(i) differs from the web WAV")
        }
    }
}
