import Foundation
import SwiftUI
import XCTest
@testable import EffBandLabStudio

@MainActor
final class StudioTests: XCTestCase {
    func testDelayAndReferenceRollback() async throws {
        XCTAssertEqual(AudioOutput.drainDelay(latency: 0), 0.09)
        XCTAssertEqual(AudioOutput.drainDelay(latency: .nan), 0.09)
        XCTAssertEqual(AudioOutput.drainDelay(latency: 0.21), 0.26, accuracy: 0.0001)
        let studio = Studio()
        studio.load(nil)
        await studio.waitForIdle()
        let track = try XCTUnwrap(studio.track)
        let valid = try StagedFile(format: .wav32)
        try track.audio.rendered(Controls(profile: 2).settings).write(to: valid.url, format: .wav32)
        studio.loadReference(valid.url)
        await studio.waitForIdle()
        let oldReference = try XCTUnwrap(studio.reference)
        let previous = try XCTUnwrap(studio.mix)
        let invalid = try StagedFile(format: .wav16)
        try StereoPCM(left: [0, 0], right: [0, 0], rate: 44_100).write(to: invalid.url, format: .wav16)
        studio.loadReference(invalid.url)
        await studio.waitForIdle()
        XCTAssertNotNil(studio.error)
        XCTAssertTrue(studio.ready)
        XCTAssertTrue(studio.reference?.audio === oldReference.audio)
        XCTAssertEqual(studio.mix?.measurement.maxs, previous.measurement.maxs)
        XCTAssertEqual(studio.mix?.settings.match_enabled, 1)
        studio.presentExportOptions()
        XCTAssertTrue(studio.showOptions)
    }

    func testLastRevisionWinsAndFailedImportKeepsTrack() async throws {
        let studio = Studio()
        XCTAssertFalse(studio.ready)
        studio.load(nil)
        await studio.waitForIdle()
        let track = try XCTUnwrap(studio.track)
        XCTAssertTrue(studio.ready)
        XCTAssertNil(studio.error)
        studio.controls.profile = 4
        studio.controls.intensity = 20
        studio.controls.profile = 1
        try await Task.sleep(for: .milliseconds(142))
        studio.controls.profile = 5
        studio.controls.intensity = 83
        studio.controls.low = -2.1
        XCTAssertFalse(studio.ready)
        await studio.waitForIdle()
        let mix = try XCTUnwrap(studio.mix)
        XCTAssertEqual(mix.settings.profile, 5)
        XCTAssertEqual(mix.settings.intensity, 83)
        XCTAssertEqual(mix.settings.low_db, -2.1)
        XCTAssertTrue(studio.ready)
        studio.seek(0.75)
        XCTAssertEqual(studio.position, 9, accuracy: 0.00002)
        studio.original = true
        XCTAssertEqual(studio.analysis?.maxs, track.source.maxs)
        let nonexistent = try StagedFile(format: .wav16)
        studio.load(nonexistent.url)
        await studio.waitForIdle()
        XCTAssertNotNil(studio.error)
        XCTAssertTrue(studio.track?.audio === track.audio)
        XCTAssertTrue(studio.ready)
        studio.reset()
        await studio.waitForIdle()
        XCTAssertEqual(studio.controls, Controls())
        XCTAssertTrue(studio.ready)
    }

    func testReferenceAndStaging() async throws {
        let worker = StudioWorker()
        let studio = Studio()
        studio.load(nil)
        await studio.waitForIdle()
        let track = try XCTUnwrap(studio.track)
        let start = try XCTUnwrap(studio.mix)
        let file = try await worker.stage(track, mix: start, format: .wav32, rate: 44_100) { _ in }
        studio.loadReference(file.url)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertEqual(studio.mix?.settings.match_enabled, 1)
        XCTAssertTrue(studio.ready)
        studio.clearReference()
        await studio.waitForIdle()
        XCTAssertEqual(studio.mix?.settings.match_enabled, 0)
        studio.original = true
        studio.levelMatch = true
        studio.format = .wav32
        studio.export()
        await studio.waitForIdle()
        XCTAssertTrue(studio.showingSave)
        let tempURL = try XCTUnwrap(studio.document?.file.url)
        let reread = try StereoPCM.read(tempURL)
        XCTAssertEqual(Measurement(reread.audio).mins, start.measurement.mins)
        studio.saved(.success(tempURL))
        XCTAssertFalse(studio.locked)
        XCTAssertTrue(studio.filename.hasSuffix(".wav"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: tempURL.path))
        XCTAssertNotNil(studio.notice)
    }

    func testCancelAndResume() async throws {
        let studio = Studio()
        studio.load(nil)
        studio.cancelOperation()
        await studio.waitForIdle()
        XCTAssertNil(studio.track)
        XCTAssertFalse(studio.locked)
        studio.load(nil)
        await studio.waitForIdle()
        XCTAssertTrue(studio.ready)
        studio.export()
        studio.cancelOperation()
        await studio.waitForIdle()
        XCTAssertFalse(studio.locked)
        XCTAssertFalse(studio.showingSave)
        XCTAssertNil(studio.document)
        XCTAssertTrue(studio.ready)
    }

    #if os(macOS)
    func testRenderSnapshots() async throws {
        guard let destination = ProcessInfo.processInfo.environment["EBL_SNAPSHOT_DIR"] else {
            throw XCTSkip("Set EBL_SNAPSHOT_DIR to save optional SwiftUI layout proofs.")
        }
        let directory = URL(fileURLWithPath: destination, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let studio = Studio()
        for state in ["empty", "loaded", "vocal"] {
            if state != "empty" {
                studio.load(state == "loaded" ? .testSignal : .vocalDemo)
                await studio.waitForIdle()
                studio.seek(0.38)
            }
            for (width,height) in [(1180,804), (880,786), (390,1600), (320,1650)] {
                let view = StudioView(studio: studio).frame(width: CGFloat(width), height: CGFloat(height))
                let renderer = ImageRenderer(content: view)
                renderer.scale = 1
                let cg = try XCTUnwrap(renderer.cgImage)
                let data = try XCTUnwrap(NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:]))
                try data.write(to: directory.appendingPathComponent("\(state)-\(width).png"))
                XCTAssertEqual(cg.width, width)
                XCTAssertEqual(cg.height, height)
                let pixels = NSBitmapImageRep(cgImage: cg)
                var bright = 0
                for y in stride(from: 100, to: height, by: 8) {
                    for x in stride(from: 0, to: width, by: 8) {
                        if let sample = pixels.colorAt(x: x, y: y)?.usingColorSpace(.sRGB),
                           sample.redComponent > 0.55 { bright += 1 }
                    }
                }
                XCTAssertGreaterThan(bright, 45, "The workspace must show controls below the header.")
            }
        }
        for kind in [ExportFormat.mp3, .aac, .alac] {
            studio.format = kind
            let view = ExportSheet(studio: studio).background(Ink.panel)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            let cg = try XCTUnwrap(renderer.cgImage)
            XCTAssertEqual(cg.width, 1032)
            XCTAssertGreaterThan(cg.height, 400)
            let data = try XCTUnwrap(NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:]))
            try data.write(to: directory.appendingPathComponent("export-\(try XCTUnwrap(kind.codec)).png"))
        }
    }
    #endif
}
