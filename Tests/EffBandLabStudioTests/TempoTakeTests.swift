import AVFoundation
import Foundation
import XCTest
@testable import EffBandLabStudio

/// Every callback is driven into an owned PCM buffer. No microphone, output
/// hardware, system permission, or audio session participates in this suite.
@MainActor final class TempoTakeTests: XCTestCase {
    func testAbsoluteTempoSnapAndMillionBeatRounding() {
        var tempo = TempoGrid(bpm: 137, beatsPerBar: 7, subdivision: 4)
        XCTAssertEqual(tempo.beatFrame(1_000_000, rate: 44_100), Int((2_646_000_000_000.0 / 137).rounded()))
        XCTAssertEqual(tempo.beatFrame(-7, rate: 44_100), -tempo.beatFrame(7, rate: 44_100))
        XCTAssertEqual(tempo.position(7 * 60 / 137), "2.1")
        for i in -20...99 {
            let frame = Int((Double(i) * 44_100 * 60 / (137 * 4)).rounded())
            XCTAssertEqual(tempo.snapped(frame + 50, rate: 44_100), frame)
        }
        tempo.snap = false
        XCTAssertEqual(tempo.snapped(5_123, rate: 44_100), 5_123)
    }

    func testClickFollowsPlaybackSeekingLoopAndPauseWithoutTouchingSource() throws {
        let zeros = [Float](repeating: 0, count: 8_197)
        let pcm = try StereoPCM(left: zeros, right: zeros, rate: 8_000)
        let player = try EffBandLabStudio.Preview(pcm)
        let output = SilentOutput()
        let grid = TempoGrid(bpm: 120, beatsPerBar: 2, click: true)
        player.beats.set(grid)
        player.original(true)
        player.loop(true)
        player.play(true)
        try output.start(player)
        let blocks = try [17, 201, 2_031, 179, 1950, 2_527, 809, 1_257].map { try output.read($0) }
        let samples = blocks.flatMap { $0[0] }
        XCTAssertEqual(samples, blocks.flatMap { $0[1] })
        XCTAssertGreaterThan(abs(samples[1]), 0.2)
        XCTAssertGreaterThan(abs(samples[4_001]), 0.1)
        XCTAssertGreaterThan(abs(samples[8_001]), abs(samples[4_001]))
        XCTAssertEqual(samples[1], samples[8_198])
        XCTAssertEqual(samples[300..<4000].filter { $0 != 0 }.count, 0)
        player.seek(0.5)
        XCTAssertEqual(try output.read(128)[0], Array(samples[4_000..<4_128]))
        player.play(false)
        XCTAssertTrue(try output.read(6_000)[0].allSatisfy { $0 == 0 })
        player.beats.set(grid, offset: 4_000)
        player.seek(0)
        player.play(true)
        XCTAssertEqual(try output.read(32)[0], Array(samples[4_000..<4_032]))
        player.beats.set(TempoGrid())
        player.seek(0)
        XCTAssertTrue(try output.read(500)[0].allSatisfy { $0 == 0 })
        XCTAssertEqual(try SamplePlanes(pcm).left[1], 0)
    }

    func testCountInCrossesInterleavedAndPlanarSinkBlockWithoutRecordingThePrefix() async throws {
        for interleaved in [false, true] {
            let input = try SyntheticInput(rate: 8_000, channels: 2, frames: 720)
            let tempo = TempoGrid(bpm: 137, beatsPerBar: 3, countInBars: 1)
            let total = tempo.beatFrame(3, rate: input.buffer.rate)
            let session = Recording(backing: nil, position: 0, looping: false, device: input, tempo: tempo)
            session.start()
            await session.waitForIdle()
            XCTAssertEqual(session.countRemaining, 3)
            let sink = SilentOutput()
            try sink.start(rate: input.buffer.rate, render: input.buffer.playbackBlock(nil))
            let monitored = try sink.read(total + 300)
            XCTAssertGreaterThan(abs(monitored[0][1]), 0.2)
            XCTAssertTrue(monitored[0][total...].allSatisfy { $0 == 0 })
            try input.send([Float](repeating: 1, count: total - 59), interleaved: interleaved)
            session.poll()
            XCTAssertEqual(session.countRemaining, 1)
            XCTAssertEqual(input.buffer.frames, 0)
            let samples = [Float](repeating: 0.125, count: 660)
            try input.send([Float](repeating: 1, count: 59) + samples, interleaved: interleaved)
            session.poll()
            XCTAssertEqual(session.countRemaining, 0)
            XCTAssertEqual(input.buffer.frames, 660)
            session.stop()
            await session.waitForIdle()
            let pcm = try SamplePlanes(XCTUnwrap(session.take).audio)
            XCTAssertEqual(pcm.left[0], 0.125)
            XCTAssertEqual(pcm.right[659], -0.125)
            XCTAssertEqual(session.peak, 0.125)
            XCTAssertEqual(session.phase, .review)
        }
    }

    func testGuideWaitsForCountInAndRetainsSubBufferLatencyAcrossRates() async throws {
        let track = try Track(SilentOutput.source(24_000), title: "Backing", channels: 2)
        let tempo = TempoGrid(bpm: 120, beatsPerBar: 1, countInBars: 1)
        let input = try SyntheticInput(rate: 8_000, channels: 1)
        let session = Recording(backing: track, position: 0.25, looping: true, device: input, tempo: tempo)
        session.playAlong = true
        session.start()
        await session.waitForIdle()
        let output = input.buffer.playbackBlock(track.player)
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: track.rate, channels: 2))
        let data = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 12_000))
        func send(_ n: UInt32, at seconds: Double) {
            data.frameLength = n
            var silent: ObjCBool = true, time = AudioTimeStamp()
            time.mFlags = .hostTimeValid
            time.mHostTime = AVAudioTime.hostTime(forSeconds: seconds)
            XCTAssertEqual(output(&silent, &time, n, data.mutableAudioBufferList), noErr)
        }
        send(11_520, at: 1.01)
        XCTAssertEqual(track.player.meters.position_seconds, 0.25, accuracy: 0.0001)
        send(960, at: 1.49)
        XCTAssertEqual(track.player.meters.position_seconds, 0.27, accuracy: 0.0001)
        try input.send(.init(repeating: 0, count: 3_920), hostTime: 1)
        try input.send(.init(repeating: 0.25, count: 1_040), hostTime: 1.49)
        session.stop()
        await session.waitForIdle()
        XCTAssertEqual(session.latency, 0.01, accuracy: 1e-6)
        XCTAssertEqual(try XCTUnwrap(session.selection).offset, 0.24, accuracy: 1e-6)
        XCTAssertEqual(session.take?.audio.frames, 960)
        XCTAssertEqual(track.player.meters.position_seconds, 0.25, accuracy: 0.0001)
    }

    func testLongRackPrerollNeverAdvancesTheClickOrAlignmentClock() async throws {
        let blank = [Float](repeating: 0, count: 30_000)
        let audio = try StereoPCM(left: blank, right: blank, rate: 24_000)
        let track = try Track(audio, title: "Long rack", channels: 2)
        let rows = [FXStage](repeating: FXKind.all[12].defaults, count: 20)
        let controls = Controls()
        let route = try FXRoute(inserts: rows, controls: controls)
        try await LiveMixer().publish(track, route: route, settings: controls.resolved(for: track))
        XCTAssertGreaterThan(track.player.liveLatency, 16_384)
        // Installing a graph prepares the entire rack at frame zero.
        // A subsequent seek to beat two is subject to the transport budget.
        let start = 0.5
        track.player.seek(start)
        track.player.play(true)
        let recorder = try RecordingBuffer(rate: 24_000, channels: 1, maxFrames: 4000, routeDelay: 0.007)
        recorder.configure(tempo: TempoGrid(click: true), start: start, outputRate: track.rate)
        let sink = SilentOutput()
        try sink.start(rate: track.rate, render: recorder.playbackBlock(track.player))
        var preroll = 0
        for _ in 0...110 {
            let block = try sink.read(257)[0]
            if track.player.meters.position_seconds > start {
                XCTAssertGreaterThan(abs(block[1]), 0.05)
                break
            }
            XCTAssertTrue(block.allSatisfy { $0 == 0 })
            preroll += block.count
        }
        XCTAssertGreaterThan(preroll, 0)
        XCTAssertGreaterThan(track.player.meters.position_seconds, start)
        XCTAssertEqual(recorder.alignmentDelay, Double(preroll) / track.rate + 0.007, accuracy: 1e-8)
        track.player.play(false)
    }

    func testCancelRetryInterruptionAndKeepAllAsReversibleLayers() async throws {
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source(8_000, rate: 8_000))
        studio.seek(0.125)
        let original = studio.arrangement
        let input = try SyntheticInput(rate: 8_000)
        studio.presentRecording(device: input)
        let session = try XCTUnwrap(studio.recording)
        session.tempo.bpm = 135
        func pass(_ sample: Float) async throws {
            session.start()
            await session.waitForIdle()
            try input.send(.init(repeating: sample, count: 3_000))
            session.stop()
            await session.waitForIdle()
            XCTAssertEqual(session.phase, .review)
        }
        try await pass(0.125)
        session.levelDB = -5
        let first = try XCTUnwrap(session.selectedTake)
        session.another()
        session.tempo.countInBars = 1
        session.start()
        await session.waitForIdle()
        try input.send(.init(repeating: 1, count: 512))
        session.interrupt()
        XCTAssertEqual(session.phase, .ready)
        XCTAssertEqual(session.takes.count, 1)
        input.permissionError = true
        session.start()
        await session.waitForIdle()
        XCTAssertNotNil(session.error)
        XCTAssertEqual(session.takes.count, 1)
        session.select(first)
        XCTAssertEqual(session.levelDB, -5)
        session.another()
        session.tempo.countInBars = 0
        input.permissionError = false
        session.fromPlayhead = false
        try await pass(-0.25)
        let second = try XCTUnwrap(session.selectedTake)
        session.select(first)
        XCTAssertEqual(session.startTime, 0.125)
        session.select(second)
        XCTAssertEqual(session.startTime, 0)
        session.another()
        try await pass(0.4)
        session.removeSelected()
        XCTAssertEqual(session.selectedTake, second)
        session.use(in: studio, keepAll: true)
        await session.waitForIdle()
        XCTAssertNil(session.error)
        XCTAssertNil(studio.recording)
        XCTAssertEqual(studio.tempo.bpm, 135)
        let layers = studio.arrangement.layers
        XCTAssertEqual(layers.count, 3)
        guard layers.count == 3 else { return }
        XCTAssertEqual(layers[0], original.selected)
        XCTAssertTrue(layers[1].muted)
        XCTAssertEqual(layers[1].offset, 1_000)
        XCTAssertEqual(layers[1].level, -5)
        XCTAssertEqual(layers[2], studio.arrangement.selected)
        XCTAssertFalse(layers[2].muted)
        XCTAssertEqual(layers[2].offset, 0)
        XCTAssertEqual(try SamplePlanes(layers[1].audio).left[0], 0.125)
        XCTAssertEqual(try SamplePlanes(layers[2].audio).right[0], -0.25)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, original)
    }

    func testUnbackedRecordingCannotBeLostByOpeningAnotherSource() async throws {
        let studio = Studio(output: SilentOutput())
        let input = try SyntheticInput(rate: 8_000)
        studio.presentRecording(device: input)
        let session = try XCTUnwrap(studio.recording)
        session.start()
        await session.waitForIdle()
        try input.send(.init(repeating: 0.1, count: 3_200))
        session.stop()
        await session.waitForIdle()
        session.use(in: studio)
        await session.waitForIdle()
        let saved = try XCTUnwrap(studio.track)
        studio.load(.testSignal)
        XCTAssertNotNil(studio.pendingReplacement)
        XCTAssertTrue(studio.track?.audio === saved.audio)
        XCTAssertNil(studio.loading)
    }

    func testTimelineReplacesAtExactOffsetWithUndoAndNoSourceMutation() async throws {
        let studio = try await SilentOutput().load(SilentOutput.source(8_192))
        let id = try XCTUnwrap(studio.arrangement.active)
        try studio.changeLayer(id, .level(-4))
        try studio.changeLayer(id, .pan(-0.5))
        try studio.changeLayer(id, .inserts([FXKind.all[1].defaults], group: nil))
        await studio.waitForIdle()
        let original = studio.arrangement
        let clip = try SilentOutput.source(3_200)
        studio.presentTimeline()
        do {
            try await studio.commitTimeline(clip, title: "Invalid", replacing: id, offset: -1)
            XCTFail("Negative position accepted")
        } catch { XCTAssertEqual(studio.arrangement, original) }
        try await studio.commitTimeline(clip, title: "Slice", replacing: id, offset: 891)
        studio.showTimeline = false
        let layer = try XCTUnwrap(studio.arrangement.selected)
        XCTAssertEqual(layer.offset, 891)
        XCTAssertTrue(layer.audio === clip)
        XCTAssertEqual(layer.level, -4)
        XCTAssertEqual(layer.pan, -0.5)
        XCTAssertEqual(layer.inserts, original.selected?.inserts)
        XCTAssertEqual(layer.id, id)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertEqual(studio.arrangement, original)
    }
}
