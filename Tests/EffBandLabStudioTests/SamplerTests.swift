import AVFoundation
import EffBandLabCore
import XCTest
@testable import EffBandLabStudio

@MainActor
final class SamplerTests: XCTestCase {
    private func stereo(_ samples: [Float], rate: Double = 8_000) throws -> StereoPCM {
        try StereoPCM(left: samples, right: samples.map { -0.5 * $0 }, rate: rate)
    }

    private var flat: SampleKeys {
        SampleKeys(attack: 0, decay: 0, sustain: 1, release: 0, loop: false, crossfade: 0, volume: 0)
    }

    func testExactFrameEdgesAndPlaybackAreIdenticalWithStereoFadesAndReverse() throws {
        let samples: [Float] = [0.99, 0.97, 0.15, -0.24, 0.41, -0.4, 0.1, 0.33, 0.8, 0.99]
        let audio = try stereo(samples)
        let planes = try SamplePlanes(audio)
        var edit = SampleEdit(frames: samples.count)
        XCTAssertTrue(try edit.rendered(from: audio) === audio)
        edit.move(.start, to: 2)
        edit.move(.end, to: 8)
        edit.fadeIn = 3
        edit.fadeOut = 2
        edit.reversed = true
        let rendered = try edit.rendered(from: audio)
        let slice = try SamplePlanes(rendered)
        let expected: [Float] = [0, samples[6] * 0.5, samples[5], samples[4], samples[3], 0]
        XCTAssertEqual(rendered.frames, expected.count)
        XCTAssertEqual(Array(UnsafeBufferPointer(start: slice.left, count: rendered.frames)), expected)
        XCTAssertEqual(Array(UnsafeBufferPointer(start: slice.right, count: rendered.frames)), expected.map { -0.5 * $0 })
        let synth = try SamplerDSP(source: audio)
        let output = SilentOutput()
        try output.start(rate: audio.rate, render: synth.makeRenderBlock())
        synth.audition(edit)
        let first = try output.read(2)
        XCTAssertEqual(synth.status.cursor, 5)
        let second = try output.read(7)
        XCTAssertEqual(first[0] + second[0], expected + [0, 0, 0])
        XCTAssertEqual(synth.status.voices, 0)
        XCTAssertEqual(Array(UnsafeBufferPointer(start: planes.left, count: samples.count)), samples)
        edit.move(.end, to: Int.min)
        XCTAssertEqual(edit.count, 1)
        XCTAssertEqual(edit.fadeIn, 1)
        edit.move(.start, to: Int.max)
        XCTAssertEqual(edit.count, 1)
        edit.gainDB = .nan
        XCTAssertThrowsError(try edit.rendered(from: audio))
    }

    func testWaveformZoomExactSamplesAndZeroCrossings() throws {
        var samples = [Float](repeating: -0.25, count: 400)
        for i in 200..<400 { samples[i] = 0.375 }
        samples[199] = -0.001
        samples[200] = 0.001
        let audio = try stereo(samples)
        var edit = SampleEdit(frames: 400)
        edit.start = 178
        XCTAssertEqual(try edit.zeroCrossing(.start, in: audio), 200)
        edit.end = 217
        XCTAssertEqual(try edit.zeroCrossing(.end, in: audio), 200)
        var window = SampleWindow(frames: 400)
        let all = try SampleDisplay.read(audio, range: window, columns: 2)
        XCTAssertEqual(all.points[0], .init(-0.25, -0.001, 0.0005, 0.125))
        XCTAssertEqual(all.points[1], .init(0.001, 0.375, -0.1875, -0.0005))
        window.focus(200, width: 1)
        XCTAssertEqual(window.start, 192)
        XCTAssertEqual(window.count, 16)
        let zoomed = try SampleDisplay.read(audio, range: window)
        for i in 0..<16 {
            XCTAssertEqual(zoomed.points[i].x, samples[i + 192])
            XCTAssertEqual(zoomed.points[i].y, samples[i + 192])
            XCTAssertEqual(window.frame(window.x(i + 192, width: 387), width: 387), i + 192)
        }
        window.focus(400)
        XCTAssertEqual(window.end, 400)
        window.focus(0)
        XCTAssertEqual(window.start, 0)
        XCTAssertEqual(window.frame(-1, width: 200), 0)
        XCTAssertEqual(window.frame(300, width: 200), 16)
    }

    func testADSRVelocityEarlyReleaseAndVoiceLimit() throws {
        let audio = try stereo([Float](repeating: 0.5, count: 1_000))
        let synth = try SamplerDSP(source: audio)
        let output = SilentOutput()
        try output.start(rate: audio.rate, render: synth.makeRenderBlock())
        let edit = SampleEdit(frames: audio.frames)
        var keys = flat
        keys.attack = 4 / audio.rate
        keys.decay = 4 / audio.rate
        keys.sustain = 0.5
        keys.release = 4 / audio.rate
        synth.play(60, edit: edit, keys: keys, velocity: 0.5)
        let on = try output.read(10)
        XCTAssertEqual(on[0], [0, 0.0625, 0.125, 0.1875, 0.25, 0.21875, 0.1875, 0.15625, 0.125, 0.125])
        synth.release(60)
        XCTAssertEqual(try output.read(5)[0], [0.125, 0.09375, 0.0625, 0.03125, 0])
        XCTAssertEqual(synth.status.voices, 0)
        synth.play(60, edit: edit, keys: keys)
        _ = try output.read(1)
        synth.release(60)
        XCTAssertEqual(try output.read(5)[0], [0.125, 0.09375, 0.0625, 0.03125, 0])
        for note in 48..<76 { synth.play(note, edit: edit, keys: keys) }
        _ = try output.read(8)
        XCTAssertEqual(synth.status.voices, SamplerDSP.polyphony)
        synth.silence()
        XCTAssertTrue(try output.read(8).flatMap { $0 }.allSatisfy { $0 == 0 })
        XCTAssertEqual(synth.status.voices, 0)
        // A bounded mailbox overflow cannot strand held voices.
        for _ in 0..<100 { synth.play(60, edit: edit, keys: keys) }
        synth.release(60)
        _ = try output.read(32)
        XCTAssertEqual(synth.status.voices, 0)
    }

    func testPolyphonicPitchAndLoopCrossfade() throws {
        let samples: [Float] = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]
        let audio = try stereo(samples)
        let synth = try SamplerDSP(source: audio)
        let output = SilentOutput()
        try output.start(rate: audio.rate, render: synth.makeRenderBlock())
        let edit = SampleEdit(frames: audio.frames)
        var loop = flat
        loop.loop = true
        loop.crossfade = 2 / audio.rate
        synth.play(60, edit: edit, keys: loop)
        let first = try output.read(8)
        XCTAssertEqual(first[0][6], 0.6, accuracy: 0.000001)
        XCTAssertEqual(first[0][7], 0.4, accuracy: 0.000001)
        XCTAssertEqual(try output.read(4)[0], [0.2, 0.3, 0.4, 0.5])
        synth.release(60)
        synth.play(60, edit: edit, keys: flat)
        synth.play(72, edit: edit, keys: flat)
        let pair = try output.read(3)
        XCTAssertEqual(synth.status.voices, 2)
        let single = try SamplerDSP(source: audio)
        let second = SilentOutput()
        try second.start(rate: audio.rate, render: single.makeRenderBlock())
        single.play(72, edit: edit, keys: flat)
        let shifted = try second.read(3)
        for i in 0..<3 {
            XCTAssertEqual(pair[0][i], samples[i] + shifted[0][i], accuracy: 0.000001)
            XCTAssertEqual(pair[1][i], -pair[0][i] * 0.5, accuracy: 0.000001)
        }
        _ = try output.read(1)
        XCTAssertEqual(synth.status.voices, 1)
        _ = try output.read(4)
        XCTAssertEqual(synth.status.voices, 0)
        synth.play(48, edit: edit, keys: flat)
        _ = try output.read(15)
        XCTAssertEqual(synth.status.voices, 1)
        _ = try output.read(1)
        XCTAssertEqual(synth.status.voices, 0)
    }

    func testKeyboardHitTargetsAndFinePitchNeverReadOutsideCrop() throws {
        let layout = KeyLayout(size: .init(width: 320, height: 100))
        for note in 0...12 {
            let rect = layout.rect(note)
            let y = KeyLayout.white.contains(note) ? rect.maxY - 2 : rect.midY
            XCTAssertEqual(layout.key(at: CGPoint(x: rect.midX, y: y)), note)
        }
        XCTAssertNil(layout.key(at: .init(x: -10, y: 0)))
        XCTAssertEqual(KeyLayout.typing.count, 13)
        XCTAssertEqual(SampleKeys.name(60), "C4")
        let input = try stereo([1] + Array(repeating: 0, count: 33) + [1])
        var edit = SampleEdit(frames: input.frames)
        edit.start = 1
        edit.end = input.frames - 1
        var keys = flat
        keys.cents = 37
        keys.loop = true
        let synth = try SamplerDSP(source: input)
        let output = SilentOutput()
        try output.start(rate: input.rate, render: synth.makeRenderBlock())
        for n in [36, 58, 64, 73, 96] { synth.play(n, edit: edit, keys: keys) }
        XCTAssertTrue(try output.read(1024).flatMap { $0 }.allSatisfy { $0 == 0 })
    }

    func testReopeningSlicePreservesOriginalAndUndoRestoresSource() async throws {
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source(9000))
        let original = try XCTUnwrap(studio.track)
        var gain = FXKind.all[0].defaults
        gain.values[1] = -6
        try studio.replace([gain], on: .track)
        await studio.waitForIdle()
        studio.presentSampler(output: output)
        let sampler = try XCTUnwrap(studio.sampler)
        XCTAssertFalse(output.running)
        sampler.edit { $0.move(.start, to: 1900); $0.move(.end, to: 3100) }
        sampler.edit { $0.reversed = true }
        sampler.undo()
        XCTAssertFalse(sampler.edit.reversed)
        sampler.redo()
        XCTAssertTrue(sampler.edit.reversed)
        sampler.keys.root = 62
        sampler.apply(in: studio)
        await sampler.waitForIdle()
        XCTAssertNil(sampler.error)
        XCTAssertTrue(studio.ready)
        XCTAssertNil(studio.sampler)
        XCTAssertEqual(studio.track?.audio.frames, 1200)
        XCTAssertTrue(studio.track?.sampleSeed?.source === original.audio)
        XCTAssertTrue(studio.previousRecording?.audio === original.audio)
        let first = try SamplePlanes(XCTUnwrap(studio.track).audio)
        let source = try SamplePlanes(original.audio)
        XCTAssertEqual(first.left[0], source.left[3099])
        XCTAssertEqual(first.right[1199], source.right[1900])
        studio.presentSampler(output: output)
        let reopened = try XCTUnwrap(studio.sampler)
        XCTAssertEqual(reopened.edit.start, 1900)
        XCTAssertEqual(reopened.keys.root, 62)
        reopened.edit { $0.move(.start, to: 1000); $0.reversed = false }
        reopened.apply(in: studio)
        await reopened.waitForIdle()
        XCTAssertNil(reopened.error)
        XCTAssertEqual(studio.track?.audio.frames, 2100)
        let final = try SamplePlanes(XCTUnwrap(studio.track).audio)
        XCTAssertEqual(final.left[0], source.left[1000])
        let feed = try SamplePlanes(XCTUnwrap(studio.mix?.effects).audio)
        XCTAssertEqual(feed.left[0], source.left[1000] * Float(pow(10.0, -6.0 / 20)), accuracy: 0.000001)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertTrue(studio.track?.audio === original.audio)
        XCTAssertNil(studio.previousRecording)
        XCTAssertEqual(studio.inserts, [gain])
    }

    func testKeyboardPerformanceCapturesDryStereoAndCanBeReedited() async throws {
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source(16_000))
        let original = try XCTUnwrap(studio.track)
        let source = try SamplePlanes(original.audio)
        studio.presentSampler(output: output)
        let session = try XCTUnwrap(studio.sampler)
        session.keys = flat
        session.recordKeys()
        XCTAssertTrue(session.recording)
        XCTAssertFalse(output.running, "Arming the sampler must not start hardware")
        session.down(60)
        let a = try output.read(1001)
        session.down(67)
        let b = try output.read(511)
        session.up(60)
        let c = try output.read(776)
        session.up(67)
        let tail = try output.read(128)
        session.interrupt()
        await session.waitForIdle()
        XCTAssertFalse(output.running)
        XCTAssertNil(session.error)
        let take = try XCTUnwrap(session.performance)
        XCTAssertEqual(take.audio.frames, 2416)
        let recorded = try SamplePlanes(take.audio)
        XCTAssertEqual(Array(UnsafeBufferPointer(start: recorded.left, count: 2416)), a[0] + b[0] + c[0] + tail[0])
        XCTAssertEqual(Array(UnsafeBufferPointer(start: recorded.right, count: 2416)), a[1] + b[1] + c[1] + tail[1])
        XCTAssertEqual(recorded.left[150], source.left[150])
        XCTAssertEqual(tail[0].max(), 0)
        session.apply(in: studio)
        await session.waitForIdle()
        XCTAssertNil(session.error)
        XCTAssertTrue(studio.track?.audio === take.audio)
        XCTAssertTrue(studio.previousRecording?.audio === original.audio)
        studio.presentSampler(output: output)
        XCTAssertTrue(studio.sampler?.source === take.audio)
        studio.sampler = nil
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertTrue(studio.track?.audio === original.audio)
    }
}
