import Foundation
import XCTest
@testable import EffBandLabStudio

@MainActor final class CompTests: XCTestCase {
    private func signal(_ title: String, level: Float, count: Int = 1000, rate: Double = 8000,
                        offset: Double = 0) throws -> TimelineInput {
        let pcm = try StereoPCM(left: .init(repeating: level, count: count),
                                right: .init(repeating: -level / 2, count: count), rate: rate)
        return TimelineInput(title: title, audio: pcm, startTime: offset)
    }

    func testTimeAlignedPunchAndComplementaryCrossfades() async throws {
        let renderer = TimelineRenderer()
        let inputs = try [signal("A", level: 0.25), signal("B", level: -0.75, count: 750, offset: 0.01)]
        var edit = try await renderer.load(inputs, rate: 8000, selected: 0)
        try edit.use(100..<300, source: 1)
        XCTAssertEqual(edit.clips.map(\.range), [0..<100, 100..<300, 300..<1000])
        XCTAssertEqual(edit.clips.map(\.from), [0, 20, 300])
        try edit.setFade(8)
        XCTAssertEqual(edit.sequence.joins.map(\.range), [96..<104, 296..<304])
        let result = try await renderer.render(edit.sequence)
        XCTAssertEqual(result.audio.frames, 1000)
        XCTAssertEqual(result.offset, 0)
        let p = try SamplePlanes(result.audio)
        for i in 0..<1000 {
            let level: Double
            if (96..<104).contains(i) {
                level = 0.25 - (1 - cos(.pi * Double(i - 96) / 7)) / 2
            } else if (296..<304).contains(i) {
                level = -0.75 + (1 - cos(.pi * Double(i - 296) / 7)) / 2
            } else {
                level = (100..<300).contains(i) ? -0.75 : 0.25
            }
            XCTAssertEqual(p.left[i], Float(level), accuracy: 0.0000001)
            XCTAssertEqual(p.right[i], Float(-level / 2), accuracy: 0.0000001)
        }
        let preview = try await renderer.render(edit.sequence, from: 101)
        let tail = try SamplePlanes(preview.audio)
        XCTAssertEqual(preview.offset, 101)
        for i in 0..<preview.audio.frames { XCTAssertEqual(tail.left[i], p.left[i + 101]) }
        try edit.setFade(0)
        let sharpCut = try await renderer.render(edit.sequence)
        let q = try SamplePlanes(sharpCut.audio)
        XCTAssertEqual(q.left[99], 0.25)
        XCTAssertEqual(q.left[100], -0.75)
        XCTAssertEqual(q.left[299], -0.75)
        XCTAssertEqual(q.left[300], 0.25)
        let solo = try await renderer.render(edit.sequence.solo(1, range: 100..<127))
        XCTAssertEqual(solo.audio.frames, 27)
        XCTAssertEqual(solo.offset, 100)
        XCTAssertThrowsError(try edit.sequence.solo(1, range: 0..<127))
    }

    func testSignedOffsetsMixedRatesAndTinyTakes() async throws {
        let renderer = TimelineRenderer()
        let sample = try SilentOutput.source(441, rate: 44100)
        let inputs = try [TimelineInput(title: "Early", audio: sample, startTime: -0.0025),
                          signal("Tiny", level: 0.3, count: 1, rate: 96000, offset: 0.02),
                          signal("Too early", level: -0.9, count: 100, rate: 48000, offset: -0.1)]
        var edit = try await renderer.load(inputs, rate: 48000, selected: 0)
        XCTAssertEqual(edit.sources.count, 2)
        XCTAssertEqual(edit.sources[0].trim, 120)
        XCTAssertEqual(edit.sources[0].range, 0..<360)
        XCTAssertEqual(edit.sources[1].audio.frames, 1)
        XCTAssertEqual(edit.sources[1].range, 960..<961)
        let rendered = try await renderer.render(edit.sequence)
        let raw = try SamplePlanes(edit.sources[0].audio)
        let out = try SamplePlanes(rendered.audio)
        for i in 0..<360 {
            XCTAssertEqual(raw.left[i + 120], out.left[i])
            XCTAssertEqual(raw.right[i + 120], out.right[i])
        }
        try edit.use(960..<961, source: 1)
        let withGap = try await renderer.render(edit.sequence)
        XCTAssertEqual(withGap.audio.frames, 961)
        let gap = try SamplePlanes(withGap.audio)
        XCTAssertEqual(gap.left[960], try SamplePlanes(edit.sources[1].audio).left[0])
        for i in 360..<960 { XCTAssertEqual(gap.left[i], 0) }
        XCTAssertEqual(sample.frames, 441)
        XCTAssertEqual(sample.rate, 44100)
        for invalid in [Double.infinity, -.infinity, .nan, -1, Double.greatestFiniteMagnitude] {
            let request = TimelineInput(title: "Bad timing", audio: sample, startTime: invalid)
            do {
                _ = try await renderer.load([request], rate: 48000, selected: 0)
                XCTFail("Accepted an invalid or wholly pre-roll take")
            } catch is StudioError {}
        }
    }

    func testOneSidedJoinsAndIndependentShortPunches() async throws {
        let worker = TimelineRenderer()
        let inputs = try [signal("A", level: 0.5, count: 62),
                          signal("B", level: 0.5, count: 30, offset: 0.002),
                          signal("C", level: 0.25, count: 38, offset: 62.0 / 8000)]
        var edit = try await worker.load(inputs, rate: 8000, selected: 0)
        try edit.setFade(40)
        try edit.use(16..<46, source: 1)
        let joins = edit.sequence.joins
        XCTAssertEqual(joins[0].range, 16..<31)
        XCTAssertEqual(joins[1].range, 31..<46)
        let aligned = try await worker.render(edit.sequence)
        let p = try SamplePlanes(aligned.audio)
        for i in 0..<62 { XCTAssertEqual(p.left[i], 0.5, accuracy: 0.0000001) }
        try edit.use(62..<100, source: 2)
        let ending = try XCTUnwrap(edit.sequence.joins.last)
        XCTAssertTrue(ending.throughZero)
        XCTAssertEqual(ending.range, 54..<81)
        let end = try await worker.render(edit.sequence)
        let output = try SamplePlanes(end.audio)
        XCTAssertEqual(end.audio.frames, 100)
        XCTAssertEqual(output.left[61], 0)
        XCTAssertEqual(output.left[62], 0)
        XCTAssertEqual(output.left[99], 0.25)
        try edit.use(21..<22, source: 0)
        for pair in zip(edit.sequence.joins, edit.sequence.joins.dropFirst()) {
            XCTAssertLessThanOrEqual(pair.0.range.upperBound, pair.1.range.lowerBound)
        }
        _ = try await worker.render(edit.sequence)
    }

    func testCompSaveRetainsIndependentSyntheticTakes() async throws {
        let input = try SyntheticInput(rate: 24000, channels: 2, frames: 24000)
        let recording = Recording(backing: nil, position: 0, looping: false, device: input)
        for value: Float in [0.35, -0.24] {
            if recording.phase == .review { recording.another() }
            recording.start()
            await recording.waitForIdle()
            XCTAssertEqual(recording.phase, .recording)
            try input.send(.init(repeating: value, count: 12000))
            recording.stop()
            await recording.waitForIdle()
            XCTAssertEqual(recording.phase, .review)
            XCTAssertFalse(input.running)
        }
        XCTAssertTrue(recording.canComp)
        recording.prepareComp()
        let originals = recording.takes
        let renderer = TimelineRenderer()
        let sources = originals.map { TimelineInput(title: $0.name, audio: $0.track.audio, startTime: $0.offset) }
        let edit = try await renderer.load(sources, rate: recording.rate, selected: 1)
        let session = TimelineSession(edit, cursor: 0, renderer: renderer, output: SilentOutput())
        session.setSelection(1500, 6500, source: 0)
        session.useSelection()
        session.commit { bounce in try await recording.addComp(bounce.audio, offset: bounce.offset) }
        await session.waitForIdle()
        XCTAssertNil(session.error)
        XCTAssertEqual(recording.takes.count, 3)
        XCTAssertTrue(recording.selection?.comp == true)
        XCTAssertTrue(recording.takes[0].track.audio === originals[0].track.audio)
        XCTAssertTrue(recording.takes[1].track.audio === originals[1].track.audio)
        let clip = try SamplePlanes(XCTUnwrap(recording.selection?.track.audio))
        XCTAssertEqual(clip.left[700], -0.24)
        XCTAssertEqual(clip.left[2400], 0.35)
        XCTAssertEqual(clip.right[7600], 0.24)
        XCTAssertEqual(try SamplePlanes(originals[1].track.audio).left[2400], -0.24)
        XCTAssertEqual(recording.selection?.offset, 0)
        XCTAssertEqual(input.starts, 2)
    }

    func testMixedEditsAgainstAnIndependentFrameArray() async throws {
        let renderer = TimelineRenderer()
        let a = try signal("A", level: 0.25, count: 220)
        let b = try signal("B", level: -0.5, count: 380, offset: 0.005)
        var edit = try await renderer.load([a, b], rate: 8000, selected: 0)
        try edit.setFade(0)
        var state: UInt64 = 2109
        func random(_ count: Int) -> Int {
            state = state &* 6364136223846793005 &+ 1442695040888963407
            return Int((state >> 32) % UInt64(count))
        }
        var expected = [Float](repeating: 0, count: 1500)
        for i in 0..<220 { expected[i] = 0.25 }
        for iteration in 0..<240 {
            let chosen = edit.clips[random(edit.clips.count)]
            edit.select(chosen.id)
            let previous = edit.revision
            switch random(5) {
            case 0 where chosen.count > 1:
                try edit.split(at: chosen.start + 1 + random(chosen.count - 1))
            case 1 where edit.clips.count > 1:
                try edit.remove()
                for i in chosen.range { expected[i] = 0 }
            case 2:
                let target = random(700)
                let content = Array(expected[chosen.range])
                try edit.move(to: target)
                for i in chosen.range { expected[i] = 0 }
                for i in content.indices { expected[target + i] = content[i] }
            case 3 where edit.end + chosen.count < expected.count:
                let target = edit.end
                let content = Array(expected[chosen.range])
                try edit.duplicate()
                for i in content.indices { expected[target + i] = content[i] }
            default:
                let source = random(2)
                let range = source == 0 ? 0..<220 : 40..<420
                let start = range.lowerBound + random(range.count)
                let end = start + 1 + random(range.upperBound - start)
                try edit.use(start..<end, source: source)
                for i in start..<end { expected[i] = source == 0 ? 0.25 : -0.5 }
            }
            if previous != edit.revision && iteration % 3 == 0 {
                let changed = edit.revision
                edit.undo()
                XCTAssertEqual(edit.revision, previous)
                edit.redo()
                XCTAssertEqual(edit.revision, changed)
            }
            XCTAssertEqual(Set(edit.clips.map(\.id)).count, edit.clips.count)
            let rendered = try await renderer.render(edit.sequence)
            let out = try SamplePlanes(rendered.audio)
            let first = try XCTUnwrap(expected.firstIndex { $0 != 0 })
            let last = try XCTUnwrap(expected.lastIndex { $0 != 0 })
            XCTAssertEqual(rendered.offset, first)
            XCTAssertEqual(rendered.audio.frames, last - first + 1)
            for i in 0..<rendered.audio.frames where out.left[i] != expected[rendered.offset + i] {
                XCTFail("Edit \(iteration) changed an unexpected frame at \(rendered.offset + i)")
                return
            }
        }
    }
}
