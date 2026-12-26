import Foundation
import SwiftUI
import XCTest
@testable import EffBandLabStudio
#if os(macOS)
import AppKit
#endif

@MainActor final class TimelineTests: XCTestCase {
    private let rate = 24_000.0

    private func source(_ n: Int, start: Int = 0) throws -> TimelineInput {
        let values = (0..<n).map { Float(($0 % 121) + 1) / 256 }
        return try TimelineInput(title: "Mic", audio: StereoPCM(left: values, right: values.map { -$0 }, rate: rate),
                                 startTime: Double(start) / rate)
    }

    func testExactFramesMovesOverlapUndoAndOriginal() async throws {
        let input = try source(20, start: 5)
        let worker = TimelineRenderer()
        var edit = try await worker.load([input], rate: rate, selected: 0)
        let raw = try SamplePlanes(input.audio)
        let initial = try await worker.render(edit.sequence)
        XCTAssertTrue(initial.audio === input.audio)
        XCTAssertEqual(initial.offset, 5)
        try edit.split(at: 13)
        XCTAssertTrue(edit.sequence.joins.isEmpty)
        XCTAssertEqual(edit.clips.map(\.count), [8, 12])
        let split = try await worker.render(edit.sequence)
        let full = try SamplePlanes(split.audio)
        for i in 0..<20 { XCTAssertEqual(full.left[i], raw.left[i]); XCTAssertEqual(full.right[i], raw.right[i]) }
        try edit.move(to: 18)
        let moved = try await worker.render(edit.sequence)
        let gap = try SamplePlanes(moved.audio)
        XCTAssertEqual(moved.offset, 5)
        XCTAssertEqual(moved.audio.frames, 25)
        for i in 0..<25 {
            let expected = i < 8 ? raw.left[i] : (i < 13 ? 0 : raw.left[i - 5])
            XCTAssertEqual(gap.left[i], expected)
            XCTAssertEqual(gap.right[i], -expected)
        }
        try edit.setFade(0)
        try edit.move(to: 8)
        XCTAssertEqual(edit.clips.map(\.range), [5..<8, 8..<20])
        let overlap = try await worker.render(edit.sequence)
        let left = try SamplePlanes(overlap.audio)
        for i in 0..<15 { XCTAssertEqual(left.left[i], raw.left[i < 3 ? i : i + 5]) }
        try edit.duplicate()
        XCTAssertEqual(edit.selected.range, 20..<32)
        try edit.remove()
        let saved = edit.revision
        edit.undo()
        XCTAssertEqual(edit.clips.count, 3)
        edit.redo()
        XCTAssertEqual(edit.revision, saved)
        let untouched = try SamplePlanes(input.audio)
        for i in 0..<20 { XCTAssertEqual(untouched.left[i], Float(i + 1) / 256) }
        while edit.canUndo { edit.undo() }
        XCTAssertFalse(edit.changed)
        try edit.move(to: 117)
        XCTAssertFalse(edit.canRedo)
        let shifted = try await worker.render(edit.sequence)
        XCTAssertTrue(shifted.audio === input.audio)
        XCTAssertEqual(shifted.offset, 117)
    }

    func testValidationHistoryZoomAndFrameFields() async throws {
        let worker = TimelineRenderer()
        var edit = try await worker.load([source(500)], rate: rate, selected: 0)
        let before = edit.revision
        XCTAssertThrowsError(try edit.split(at: 0))
        XCTAssertThrowsError(try edit.split(at: 500))
        XCTAssertThrowsError(try edit.move(to: Int.max))
        XCTAssertThrowsError(try edit.move(to: -1))
        XCTAssertThrowsError(try edit.use(0..<501, source: 0))
        XCTAssertThrowsError(try edit.use(0..<1, source: -1))
        XCTAssertThrowsError(try edit.use(12..<12, source: 0))
        XCTAssertThrowsError(try edit.setFade(24001))
        XCTAssertThrowsError(try edit.remove())
        XCTAssertEqual(edit.revision, before)
        XCTAssertFalse(edit.canUndo)
        for i in 1...80 { try edit.move(to: i) }
        while edit.canUndo { edit.undo() }
        XCTAssertEqual(edit.start, 80 - TimelineEdits.historyLimit)
        while edit.canRedo { edit.redo() }
        XCTAssertEqual(edit.start, 80)
        let model = TimelineSession(edit, cursor: 0, output: SilentOutput())
        model.setCursor(343)
        model.split()
        XCTAssertEqual(model.edits.selected.range, 343..<580)
        model.move(to: 348)
        XCTAssertEqual(model.edits.selected.start, 348)
        model.undo()
        XCTAssertEqual(model.edits.selected.start, 343)
        model.redo()
        XCTAssertEqual(model.edits.selected.start, 348)
        model.setEdge(.start, to: 10)
        model.setEdge(.end, to: 40)
        XCTAssertEqual(model.selection, 10..<40)
        model.setEdge(.end, to: 7)
        XCTAssertNotNil(model.error)
        XCTAssertEqual(model.selection, 10..<40)
        model.keepSelection()
        XCTAssertEqual(model.edits.clips.map(\.range), [10..<40])
        XCTAssertEqual(model.edits.selected.from, 10)
        model.undo()
        XCTAssertEqual(model.edits.clips.count, 2)
        var view = TimelineWindow(extent: StereoPCM.frameLimit)
        var tempo = TempoGrid()
        tempo.subdivision = 2
        XCTAssertEqual(view.snapped(5801, tempo: tempo, rate: rate), 6000)
        tempo.snap = false
        XCTAssertEqual(view.snapped(5801, tempo: tempo, rate: rate), 5801)
        tempo.snap = true
        view.zoom(to: 16, around: 5000)
        XCTAssertEqual(view.snapped(5002, tempo: tempo, rate: rate), 5002)
        XCTAssertEqual(view.count, 32)
        for i in view.range {
            XCTAssertEqual(view.frame(view.position(i, width: 317), width: 317), i)
        }
        view.pan(Int.max)
        XCTAssertEqual(view.upper, view.total)
        view.resize(10)
        XCTAssertEqual(view.lower, 0)
        XCTAssertEqual(view.count, 10)
    }

    func testDryAuditionAndMonitorOffsetWithSilentOutput() async throws {
        let silence = [Float](repeating: 0, count: 12000)
        let audio = try StereoPCM(left: silence, right: silence, rate: rate)
        let input = TimelineInput(title: "Aligned", audio: audio, startTime: 11500 / rate)
        let renderer = TimelineRenderer()
        let edit = try await renderer.load([input], rate: rate, selected: 0)
        let sink = SilentOutput()
        let model = TimelineSession(edit, cursor: 11500, renderer: renderer, output: sink)
        var grid = TempoGrid()
        grid.click = true
        model.preview(tempo: grid)
        await model.waitForIdle()
        XCTAssertNil(model.error)
        XCTAssertTrue(model.playing)
        let block = try sink.read(2000)
        XCTAssertTrue(block[0].prefix(500).allSatisfy { $0 == 0 })
        XCTAssertGreaterThan(block[0][501..<650].map(abs).max() ?? 0, 0.01)
        model.poll()
        XCTAssertEqual(model.listening, 13500)
        model.stop()
        XCTAssertFalse(sink.running)
        model.preview()
        model.interrupt()
        await Task.yield()
        XCTAssertFalse(model.busy)
        XCTAssertFalse(sink.running)
        model.setSelection(12011, 12037, source: 0)
        model.preview(sourceOnly: true)
        await model.waitForIdle()
        XCTAssertEqual(model.listening, 12011)
        XCTAssertTrue(try sink.read(40).flatMap { $0 }.allSatisfy { $0 == 0 })
        model.poll()
        XCTAssertFalse(model.playing)
        var completed: TimelineRender?
        model.commit { completed = $0 }
        await model.waitForIdle()
        let result = try XCTUnwrap(completed)
        XCTAssertTrue(result.audio === audio)
        XCTAssertEqual(result.offset, 11500)
        model.commit { _ in XCTFail("Cancelled save should not commit") }
        model.cancel()
        await Task.yield()
        XCTAssertFalse(model.busy)
        XCTAssertFalse(sink.running)
    }

    func testStudioCommitRetainsFXAndUndoRestoresSource() async throws {
        let sink = SilentOutput()
        let studio = try await sink.load(SilentOutput.source())
        let id = try XCTUnwrap(studio.arrangement.active)
        let rack = [FXKind.all[0].defaults]
        try studio.changeLayer(id, .inserts(rack, group: nil))
        try studio.changeLayer(id, .pan(0.25))
        try studio.changeLayer(id, .level(-3.5))
        await studio.waitForIdle()
        let layer = try XCTUnwrap(studio.arrangement.selected)
        let renderer = TimelineRenderer()
        let edit = try await renderer.load([TimelineInput(title: "Source", audio: layer.audio, startTime: 0)],
                                           rate: layer.audio.rate, selected: 0)
        let model = TimelineSession(edit, cursor: 12345, renderer: renderer, output: sink)
        studio.presentTimeline()
        model.split()
        model.move(to: 13588)
        model.commit { bounce in
            try await studio.commitTimeline(bounce.audio, title: layer.title, replacing: id, offset: bounce.offset)
        }
        await model.waitForIdle()
        XCTAssertNil(model.error)
        let result = try XCTUnwrap(studio.arrangement.selected)
        XCTAssertEqual(result.audio.frames, layer.audio.frames + 1243)
        XCTAssertEqual(result.pan, layer.pan)
        XCTAssertEqual(result.level, layer.level)
        XCTAssertEqual(result.inserts, rack)
        XCTAssertEqual(result.id, id)
        studio.showTimeline = false
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertTrue(studio.arrangement.selected?.audio === layer.audio)
        studio.presentTimeline()
        model.commit { bounce in
            try await studio.commitTimeline(bounce.audio, title: "New edit", replacing: nil, offset: 500)
        }
        await model.waitForIdle()
        XCTAssertNil(model.error)
        XCTAssertEqual(studio.arrangement.layers.count, 2)
        XCTAssertTrue(studio.arrangement.layers[0].audio === layer.audio)
        XCTAssertEqual(studio.arrangement.selected?.offset, 500)
        XCTAssertEqual(studio.arrangement.selected?.inserts, [])
        XCTAssertFalse(sink.running)
    }

    #if os(macOS)
    func testEditorSnapshots() async throws {
        guard let path = ProcessInfo.processInfo.environment["EBL_SNAPSHOT_DIR"] else { return }
        let destination = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
        let renderer = TimelineRenderer()
        var inputs: [TimelineInput] = []
        for i in 0..<3 {
            let n = 115200 - 4500 * i
            var pcm = [Float](repeating: 0, count: n)
            for frame in 0..<n {
                let value = sin(Double(frame) * Double(3 + i) * 0.012)
                let level = abs(sin(Double(frame) * 0.00021 + Double(i)))
                pcm[frame] = Float(value * level * 0.4)
            }
            let audio = try StereoPCM(left: pcm, right: pcm, rate: rate)
            inputs.append(TimelineInput(title: "Take \(i + 1)", audio: audio, startTime: Double(i) * 0.08))
        }
        var edits = try await renderer.load(inputs, rate: rate, selected: 0)
        try edits.use(24000..<61500, source: 1)
        try edits.use(72000..<96000, source: 2)
        let session = TimelineSession(edits, cursor: 61500, output: SilentOutput())
        session.setSelection(72000, 96000, source: 2)
        let screen = TimelineSurface(session: session, title: "Take 1", comp: true, allowAdd: true, omitted: 0,
                                     tempo: .constant(TempoGrid())) { _, _ in }
        for width in [320, 390, 728] {
            let view = screen.contents(compact: width < 520).frame(width: CGFloat(width))
                .fixedSize(horizontal: false, vertical: true)
                .background(Ink.background).foregroundStyle(Ink.text).environment(\.colorScheme, .dark)
            // NSHostingView includes native menus and text fields in this
            // offscreen bitmap. No app window or output device is opened.
            let host = NSHostingView(rootView: view)
            host.frame = NSRect(origin: .zero, size: host.fittingSize)
            host.layoutSubtreeIfNeeded()
            XCTAssertEqual(host.bounds.width, CGFloat(width), accuracy: 0.5)
            let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let full = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            try full.write(to: destination.appendingPathComponent("comp-\(width).png"), options: .atomic)
        }
    }
    #endif
}
