import AVFoundation
import EffBandLabCore
import XCTest
@testable import EffBandLabStudio

/// Feeds the real AVAudioSinkNode receiver using allocated PCM blocks. These
/// tests never request system permission, open the mic or start an I/O graph.
@MainActor
final class SyntheticInput: RecordingDevice {
    let buffer: RecordingBuffer
    var permissionError = false
    var startupError = false
    var waitForPermission = false
    var prompt: CheckedContinuation<Void, Never>?
    var authorizations = 0
    var starts = 0
    var running = false
    var guide: RecordingGuide?
    var needsDiscoveryAccess = false
    var available = MicrophoneList(inputs: [.init(id: "builtin", name: "Built-in microphone", connection: "")],
                                    defaultID: "builtin")
    var currentMicrophone: Microphone?
    var forcedRoute: Microphone?
    var requested: String?
    var searches = 0
    func microphones(find: Bool) throws -> MicrophoneList? {
        if find { searches += 1 }
        return !find && needsDiscoveryAccess ? nil : available
    }

    init(rate: Double = 24_000, channels: Int = 1, frames: Int = 48_000, latency: Double = 0) throws {
        buffer = try RecordingBuffer(rate: rate, channels: channels, maxFrames: frames, routeDelay: latency)
    }
    func authorize() async throws {
        authorizations += 1
        if waitForPermission { await withCheckedContinuation { prompt = $0 } }
        if permissionError { throw StudioError("Access denied") }
    }
    var tempo = TempoGrid()
    var startTime = 0.0
    func configure(tempo: TempoGrid, start: Double, availableFrames: Int) {
        self.tempo = tempo
        startTime = start
    }
    func start(guide: RecordingGuide?, microphone: String?) async throws -> RecordingBuffer {
        buffer.configure(tempo: tempo, start: startTime, outputRate: guide?.player.rate ?? buffer.rate)
        self.guide = guide
        guide?.begin()
        starts += 1
        requested = microphone
        currentMicrophone = forcedRoute ?? available.input(microphone ?? available.defaultID)
        running = true
        if startupError { throw StudioError("Input unavailable") }
        return buffer
    }
    func stop() {
        guide?.restore()
        guide = nil
        currentMicrophone = nil
        running = false
    }
    func send(_ samples: [Float], interleaved: Bool = false, hostTime: Double = 0) throws {
        let format = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: buffer.rate,
                                                 channels: UInt32(buffer.channels), interleaved: interleaved))
        let frames = UInt32(samples.count)
        let block = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames))
        block.frameLength = frames
        let pointers = try XCTUnwrap(block.floatChannelData)
        for channel in 0..<buffer.channels {
            for i in samples.indices {
                pointers[channel][i * block.stride] = channel == 0 ? samples[i] : -samples[i]
            }
        }
        var time = AudioTimeStamp()
        time.mHostTime = AVAudioTime.hostTime(forSeconds: hostTime)
        time.mFlags = .hostTimeValid
        XCTAssertEqual(buffer.receiver()(&time, frames, block.audioBufferList), noErr)
    }
}

@MainActor
final class RecordingTests: XCTestCase {
    private func open(_ input: SyntheticInput, _ studio: Studio) throws -> Recording {
        studio.presentRecording(device: input)
        let recording = try XCTUnwrap(studio.recording)
        XCTAssertEqual(recording.phase, .ready)
        XCTAssertTrue(studio.locked)
        XCTAssertFalse(input.running)
        XCTAssertEqual(input.authorizations, 0)
        XCTAssertEqual(input.starts, 0)
        return recording
    }

    func testDeniedUnavailableAndLateGrantNeverStartOrReplace() async throws {
        let studio = Studio()
        studio.load(nil)
        await studio.waitForIdle()
        let previous = try XCTUnwrap(studio.track)
        let input = try SyntheticInput()
        let recording = try open(input, studio)
        recording.playAlong = true
        input.permissionError = true
        recording.start()
        recording.start()
        await recording.waitForIdle()
        XCTAssertEqual(input.authorizations, 1)
        XCTAssertEqual(input.starts, 0)
        XCTAssertEqual(recording.error, "Access denied")
        XCTAssertEqual(recording.phase, .ready)
        input.permissionError = false
        input.startupError = true
        recording.start()
        await recording.waitForIdle()
        XCTAssertEqual(input.starts, 1)
        XCTAssertFalse(input.running)
        XCTAssertEqual(recording.error, "Input unavailable")
        XCTAssertEqual(previous.player.meters.playing, 0)
        input.startupError = false
        input.waitForPermission = true
        recording.start()
        for _ in 0..<100 where input.prompt == nil { await Task.yield() }
        let permission = try XCTUnwrap(input.prompt)
        recording.interrupt()
        permission.resume()
        input.prompt = nil
        await recording.waitForIdle()
        XCTAssertEqual(recording.phase, .ready)
        XCTAssertEqual(input.starts, 1)
        XCTAssertFalse(input.running)
        XCTAssertTrue(studio.track?.audio === previous.audio)
        recording.discard()
        studio.recording = nil
        XCTAssertTrue(studio.ready)
    }

    func testBoundedMonoCaptureStopsThenAppliesToMasterAndExport() async throws {
        let studio = Studio()
        studio.controls.profile = 3
        let input = try SyntheticInput(frames: 24_000)
        let recording = try open(input, studio)
        recording.start()
        await recording.waitForIdle()
        XCTAssertEqual(recording.phase, .recording)
        XCTAssertFalse(recording.overdub)
        XCTAssertNil(input.guide)
        try input.send([0.25, -0.5, 0.125])
        recording.poll()
        XCTAssertEqual(recording.limit, 1)
        XCTAssertEqual(recording.peak, 0.5)
        XCTAssertEqual(recording.history, [0.5])
        let samples = (0..<24_000).map { Float(sin(Double($0) * 0.04)) * 0.03 }
        try input.send(samples)
        recording.poll()
        await recording.waitForIdle()
        XCTAssertFalse(input.running)
        XCTAssertEqual(recording.phase, .review)
        XCTAssertNotNil(recording.note)
        XCTAssertEqual(recording.elapsed, 1)
        XCTAssertNil(studio.track)
        let take = try XCTUnwrap(recording.take)
        XCTAssertEqual(take.channels, 1)
        XCTAssertEqual(take.audio.frames, 24_000)
        for channel in 0...1 {
            let pcm = try XCTUnwrap(ebl_audio_channel(take.audio.handle, Int32(channel)))
            XCTAssertEqual(pcm[1], -0.5)
            XCTAssertEqual(pcm[23999], samples[23996])
        }
        recording.use(in: studio)
        await recording.waitForIdle()
        XCTAssertNil(studio.recording)
        XCTAssertTrue(studio.track?.audio === take.audio)
        XCTAssertNil(studio.previousRecording)
        XCTAssertEqual(studio.mix?.settings.profile, 3)
        XCTAssertTrue(studio.ready)
        studio.format = .wav32
        studio.export()
        await studio.waitForIdle()
        let file = try XCTUnwrap(studio.document?.file)
        let decoded = try StereoPCM.read(file.url)
        XCTAssertEqual(decoded.audio.duration, 1, accuracy: 0.001)
        studio.saved(.failure(CancellationError()))
    }

    func testEmptyAndInterruptedStereoInputCanBeDiscarded() async throws {
        let studio = Studio()
        let input = try SyntheticInput(channels: 2)
        let recording = try open(input, studio)
        recording.start()
        await recording.waitForIdle()
        recording.stop()
        await recording.waitForIdle()
        XCTAssertNotNil(recording.error)
        XCTAssertEqual(recording.phase, .ready)
        recording.start()
        await recording.waitForIdle()
        try input.send([0.4, 0.25, -0.25])
        try input.send([-0.875, 0.125], interleaved: true)
        input.running = false
        recording.poll()
        await recording.waitForIdle()
        XCTAssertEqual(recording.phase, .review)
        XCTAssertTrue(recording.note?.contains("interrupted") == true)
        let take = try XCTUnwrap(recording.take)
        XCTAssertEqual(take.audio.frames, 5)
        XCTAssertEqual(take.channels, 2)
        let left = try XCTUnwrap(ebl_audio_channel(take.audio.handle, 0))
        let right = try XCTUnwrap(ebl_audio_channel(take.audio.handle, 1))
        XCTAssertEqual(left[1], 0.25)
        XCTAssertEqual(right[1], -0.25)
        XCTAssertEqual(left[3], -0.875)
        XCTAssertEqual(right[3], 0.875)
        recording.discard()
        XCTAssertNil(recording.take)
        XCTAssertFalse(input.running)
        XCTAssertNil(studio.track)
    }

    func testRepeatedTakesApplyEffectsOnceAndUndoOnlyLatestReplacement() async throws {
        let studio = Studio()
        studio.controls.fx = [FXStage(slug: "gain", bypass: false,
                                      values: [1, -6, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0])]
        func record(_ amplitude: Float, overdub: Bool) async throws {
            let input = try SyntheticInput()
            let session = try open(input, studio)
            session.overdub = overdub
            session.start()
            await session.waitForIdle()
            try input.send((0..<12_000).map { $0.isMultiple(of: 2) ? amplitude : -amplitude })
            session.stop()
            await session.waitForIdle()
            session.use(in: studio)
            await session.waitForIdle()
            XCTAssertTrue(studio.ready)
            XCTAssertNil(session.error)
        }
        try await record(0.125, overdub: false)
        let first = try XCTUnwrap(studio.track)
        try await record(0.25, overdub: true)
        let second = try XCTUnwrap(studio.track)
        let effects = try XCTUnwrap(studio.mix?.effects)
        XCTAssertEqual(studio.arrangement.layers.count, 2)
        XCTAssertTrue(studio.arrangement.layers[0].audio === first.audio)
        XCTAssertEqual(ebl_audio_channel(studio.arrangement.layers[1].audio.handle, 0)[700], 0.25)
        XCTAssertEqual(ebl_audio_channel(first.audio.handle, 0)[700], 0.125)
        XCTAssertEqual(ebl_audio_channel(second.audio.handle, 0)[700], 0.375)
        XCTAssertEqual(ebl_audio_channel(effects.audio.handle, 0)[700],
                       Float(0.375 * pow(10.0, -6.0 / 20)), accuracy: 0.00001)
        try await record(0.5, overdub: false)
        let replacement = try XCTUnwrap(studio.track)
        XCTAssertEqual(ebl_audio_channel(replacement.audio.handle, 0)[700], 0.5)
        XCTAssertTrue(studio.previousRecording?.audio === second.audio)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertTrue(studio.track?.audio === second.audio)
        XCTAssertEqual(studio.arrangement.layers.count, 2)
        XCTAssertTrue(studio.arrangement.layers[0].audio === first.audio)
        XCTAssertNil(studio.previousRecording)
        XCTAssertEqual(studio.mix?.effects?.stages.count, 1)
    }

    func testPlayAlongTimingMixedRatesRetryAndUndo() async throws {
        let studio = Studio()
        studio.load(nil)
        await studio.waitForIdle()
        let previous = try XCTUnwrap(studio.track)
        let file = try StagedFile(format: .wav32)
        try previous.audio.rendered(Controls(profile: 2).settings).write(to: file.url, format: .wav32)
        studio.loadReference(file.url)
        await studio.waitForIdle()
        let ref = try XCTUnwrap(studio.reference)
        studio.seek(0.25)
        studio.looping = true
        studio.original = true
        let input = try SyntheticInput(rate: 24_000, latency: 0.04)
        let recording = try open(input, studio)
        recording.playAlong = true
        recording.start()
        await recording.waitForIdle()
        XCTAssertEqual(input.guide?.start, 3)
        XCTAssertEqual(previous.player.meters.playing, 1)
        try input.send([Float](repeating: 0.25, count: 24_000), hostTime: 0.25)
        var time = AudioTimeStamp()
        time.mHostTime = AVAudioTime.hostTime(forSeconds: 0.27)
        time.mFlags = .hostTimeValid
        var silent: ObjCBool = true
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: previous.rate, channels: 2))
        let output = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 512))
        output.frameLength = 512
        XCTAssertEqual(input.buffer.playbackBlock(previous.player)(&silent, &time, 512, output.mutableAudioBufferList), noErr)
        XCTAssertFalse(silent.boolValue)
        recording.stop()
        await recording.waitForIdle()
        XCTAssertEqual(previous.player.meters.playing, 0)
        XCTAssertEqual(previous.player.meters.position_seconds, 3, accuracy: 0.0001)
        XCTAssertEqual(recording.latency, 0.02, accuracy: 0.0001)
        recording.levelDB = .nan
        recording.use(in: studio)
        await recording.waitForIdle()
        XCTAssertNotNil(recording.error)
        XCTAssertTrue(studio.track?.audio === previous.audio)
        XCTAssertTrue(studio.reference?.audio === ref.audio)
        XCTAssertEqual(recording.phase, .review)
        recording.levelDB = -6
        recording.use(in: studio)
        await recording.waitForIdle()
        let result = try XCTUnwrap(studio.track)
        XCTAssertEqual(result.codec, "Overdub")
        XCTAssertEqual(result.rate, previous.rate)
        XCTAssertEqual(result.duration, previous.duration)
        XCTAssertEqual(studio.arrangement.layers.count, 2)
        XCTAssertEqual(studio.arrangement.selected?.offset, Int((2.98 * previous.rate).rounded()))
        XCTAssertEqual(studio.arrangement.selected?.level, -6)
        XCTAssertTrue(studio.arrangement.layers[0].audio === previous.audio)
        XCTAssertTrue(studio.reference?.audio === ref.audio)
        XCTAssertEqual(studio.mix?.settings.match_enabled, 1)
        XCTAssertTrue(studio.previousRecording?.audio === previous.audio)
        let old = try XCTUnwrap(ebl_audio_channel(previous.audio.handle, 0))
        let new = try XCTUnwrap(ebl_audio_channel(result.audio.handle, 0))
        let before = Int(previous.rate * 2.95), after = Int(previous.rate * 2.99)
        XCTAssertEqual(new[before], old[before])
        XCTAssertEqual(new[after] - old[after], Float(0.25 * pow(10.0, -6.0 / 20)), accuracy: 0.00005)
        XCTAssertFalse(studio.original)
        studio.undoRecording()
        await studio.waitForIdle()
        XCTAssertTrue(studio.track?.audio === previous.audio)
        XCTAssertNil(studio.previousRecording)
        XCTAssertTrue(studio.reference?.audio === ref.audio)
        XCTAssertEqual(studio.position, 3)
        XCTAssertTrue(studio.original)
        XCTAssertTrue(studio.ready)
    }
}
