import AVFoundation
import EffBandLabCore
import Foundation
import XCTest
@testable import EffBandLabStudio

/// Drives the production source-node callback into owned PCM. No device,
/// audio engine, recording session or microphone is activated by these tests.
@MainActor
final class SilentOutput: SamplerOutput {
    var callback: AVAudioSourceNodeRenderBlock?
    var rate = 0.0
    var running: Bool { callback != nil }

    func start(_ player: EffBandLabStudio.Preview) throws {
        try start(rate: player.rate, render: player.makeRenderBlock())
    }
    func start(rate: Double, render: @escaping AVAudioSourceNodeRenderBlock) throws {
        self.rate = rate
        callback = render
    }
    func fadeThenStop() { stop() }
    func stop() { callback = nil }

    func read(_ n: Int) throws -> [[Float]] {
        let callback = try XCTUnwrap(callback)
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2))
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: UInt32(n)))
        buffer.frameLength = UInt32(n)
        var silence: ObjCBool = true
        var timestamp = AudioTimeStamp()
        XCTAssertEqual(callback(&silence, &timestamp, UInt32(n), buffer.mutableAudioBufferList), noErr)
        XCTAssertFalse(silence.boolValue)
        let channels = try XCTUnwrap(buffer.floatChannelData)
        return (0...1).map { Array(UnsafeBufferPointer(start: channels[$0], count: n)) }
    }

    func load(_ pcm: StereoPCM) async throws -> Studio {
        let file = try StagedFile(format: .wav32)
        try pcm.write(to: file.url, format: .wav32)
        let studio = Studio(output: self)
        studio.load(file.url)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertTrue(studio.ready)
        return studio
    }

    static func source(_ n: Int = 36_000, rate: Double = 24_000) throws -> StereoPCM {
        let left = (0..<n).map { Float(sin(Double($0) * 0.115) * 0.4) }
        let right = (0..<n).map { Float(cos(Double($0) * 0.17) * 0.24) }
        return try StereoPCM(left: left, right: right, rate: rate)
    }
}

@MainActor
final class LiveRackTests: XCTestCase {
    private func gain(_ dB: Double) -> FXStage {
        var gain = FXKind.all[0].defaults
        gain.values[1] = dB
        return gain
    }

    func testCatalogAndEveryParameterPositionPassSharedValidation() throws {
        XCTAssertEqual(FXKind.all.map(\.id), Array(1...16))
        for kind in FXKind.all {
            XCTAssertTrue(kind.defaults.valid, kind.name)
            XCTAssertEqual(kind.defaults.kind?.id, kind.id)
            for (i, spec) in (kind.parameters + FXKind.blend).enumerated() {
                let slot = i < kind.parameters.count ? i + 1 : i - kind.parameters.count + 10
                for increment in 0...32 {
                    let raw = spec.value(at: Double(increment) / 32)
                    var row = kind.defaults
                    row.values[slot] = raw
                    XCTAssertTrue(row.valid, "\(kind.name) slot \(slot), \(raw)")
                    XCTAssertTrue((0...1).contains(spec.position(raw)))
                    XCTAssertFalse(spec.display(raw).isEmpty)
                }
            }
        }
    }

    func testRackEditsAreAtomicAndIndependentlyBypassable() throws {
        let studio = Studio()
        let a = gain(-4), b = FXKind.all[4].defaults
        try studio.edit(.append([a, b]), on: .track)
        try studio.edit(.append([gain(7)]), on: .master)
        try studio.edit(.move(1, to: 0), on: .track)
        try studio.edit(.duplicate(1), on: .track)
        try studio.edit(.set(2, slot: 1, value: 3.125), on: .track)
        XCTAssertEqual(studio.inserts, [b, a, gain(3.125)])
        try studio.edit(.bypass(2, true), on: .track)
        let route = try FXRoute(inserts: studio.inserts, controls: studio.controls)
        XCTAssertEqual(route.stages, [b, a, gain(7)])
        try studio.edit(.remove(0), on: .track)
        let previous = studio.inserts
        XCTAssertThrowsError(try studio.edit(.set(0, slot: 1, value: 888), on: .track))
        XCTAssertThrowsError(try studio.edit(.set(0, slot: 0, value: 6), on: .track))
        XCTAssertThrowsError(try studio.edit(.append(Array(repeating: a, count: 20)), on: .track))
        XCTAssertThrowsError(try studio.edit(.move(1, to: 2), on: .track))
        XCTAssertThrowsError(try studio.edit(.append([]), on: .track))
        XCTAssertEqual(studio.inserts, previous)
        XCTAssertEqual(studio.controls.activeFX, [gain(7)])
        try studio.edit(.allBypassed(true), on: .master)
        XCTAssertTrue(studio.controls.activeFX.isEmpty)
        XCTAssertEqual(studio.inserts, previous)
        try studio.edit(.remove(0), on: .master)
        XCTAssertNil(studio.controls.fx)
        XCTAssertEqual(studio.controls.presetVersion, 1)
        studio.reset()
        XCTAssertTrue(studio.inserts.isEmpty)
    }

    func testTwoRacksLiveSignalAndExportUseUntouchedSourceExactlyOnce() async throws {
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source())
        let track = try XCTUnwrap(studio.track)
        let dry = try SamplePlanes(track.audio)
        let source = dry.left[42]
        let trackRack = [gain(14)]
        let masterRack = [FXKind.all[4].defaults, gain(-10)]
        try studio.replace(trackRack, on: .track)
        try studio.replace(masterRack, on: .master)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertTrue(studio.liveReady)
        XCTAssertGreaterThan(track.player.liveLatency, 0)
        let feed = try track.audio.applyingFX(trackRack)
        XCTAssertGreaterThan(abs(try SamplePlanes(feed).left[42]), 1, "No inter-rack normalization")
        let input = try feed.applyingFX(masterRack)
        let settings = studio.controls.resolved(for: track)
        let expected = try input.rendered(settings)
        let streamed = try liveReference(track, rows: trackRack + masterRack, settings: settings)
        // The file renderer can make one final whole-file true-peak trim.
        // Reconstruct it from the measured stream, independently of export.
        let peak = Measurement(streamed).stats.true_peak_db
        let ceiling = settings.ceiling_db - 0.01
        let trim = peak > ceiling ? pow(10, (ceiling - peak) / 20) * (1 - 4 * Double(Float.ulpOfOne)) : 1
        for side: Int32 in [0, 1] {
            let wet = try XCTUnwrap(ebl_audio_channel(streamed.handle, side))
            let out = try XCTUnwrap(ebl_audio_channel(expected.handle, side))
            var worst: Float = 0
            for i in 0..<(expected.frames - track.player.liveLatency) {
                worst = max(worst, abs(Float(Double(wet[i]) * trim) - out[i]))
            }
            XCTAssertLessThan(worst, 0.000001)
        }
        let measured = try XCTUnwrap(studio.mix)
        XCTAssertEqual(measured.effects?.stages, trackRack + masterRack)
        XCTAssertEqual(measured.measurement.maxs, Measurement(expected).maxs)
        XCTAssertEqual(measured.settings.input_gain_db, track.autoGain)
        studio.togglePlay()
        var pos = 0
        for n in [1024, 2048, 257, 987, 4095, 127, 217] {
            let block = try output.read(n)
            if pos > 0 {
                for side in 0...1 {
                    let target = try XCTUnwrap(ebl_audio_channel(streamed.handle, Int32(side)))
                    let worst = (0..<n).reduce(Float(0)) { max($0, abs(block[side][$1] - target[pos + $1])) }
                    XCTAssertLessThan(worst, 0.000001, "Live side \(side), frame \(pos)")
                }
            }
            pos += n
        }
        studio.original = true
        _ = try output.read(1024)
        let original = try output.read(400)
        XCTAssertEqual(original[0], Array(UnsafeBufferPointer(start: dry.left + pos + 1024, count: 400)))
        studio.original = false
        let initial = try output.read(800)[0].map(abs).max() ?? 0
        for i in 0..<16 { try studio.edit(.set(1, slot: 1, value: -20 - Double(i)), on: .master) }
        await studio.waitForIdle()
        XCTAssertTrue(studio.playing)
        XCTAssertTrue(studio.ready)
        XCTAssertNil(studio.analysis)
        let pending = try XCTUnwrap(studio.mix)
        XCTAssertNil(pending.effects)
        XCTAssertEqual(pending.unmeasured?.stages, trackRack + [masterRack[0], gain(-35)])
        _ = try output.read(4096)
        let quieter = try output.read(1000)[0].map(abs).max() ?? 0
        XCTAssertLessThan(quieter, initial * 0.3)
        XCTAssertEqual(dry.left[42], source)
        let wanted = try feed.applyingFX([masterRack[0], gain(-35)])
        let worker = StudioWorker()
        for rate in [track.rate, 44_100] {
            let file = try await worker.stage(track, mix: pending, format: .wav32, rate: rate) { _ in }
            let out = try StereoPCM.read(file.url).audio
            let reference = try wanted.rendered(settings, rate: rate)
            XCTAssertEqual(out.frames, reference.frames)
            for side: Int32 in [0, 1] {
                let a = try XCTUnwrap(ebl_audio_channel(out.handle, side))
                let b = try XCTUnwrap(ebl_audio_channel(reference.handle, side))
                XCTAssertEqual(memcmp(a, b, min(out.frames, reference.frames) * 4), 0)
            }
        }
        studio.togglePlay()
        await studio.waitForIdle()
        XCTAssertNil(studio.mix?.unmeasured)
        XCTAssertEqual(studio.mix?.effects?.stages, pending.unmeasured?.stages)
        XCTAssertEqual(studio.analysis?.mins, Measurement(try wanted.rendered(settings)).mins)
        XCTAssertTrue(studio.track?.audio === track.audio)
    }

    private func liveReference(_ track: Track, rows: [FXStage], settings: ebl_settings) throws -> StereoPCM {
        var s = settings
        let stream = try XCTUnwrap(ebl_live_create(track.rate, rows.flatMap(\.values), Int32(rows.count),
                                                   &s, settings.input_gain_db))
        defer { ebl_live_free(stream) }
        let delay = Int(ebl_live_latency(stream))
        let end = track.audio.frames + delay
        let dry = try SamplePlanes(track.audio)
        var l = Array(UnsafeBufferPointer(start: dry.left, count: track.audio.frames)) + Array(repeating: 0, count: delay)
        var r = Array(UnsafeBufferPointer(start: dry.right, count: track.audio.frames)) + Array(repeating: 0, count: delay)
        l.withUnsafeMutableBufferPointer { lp in
            r.withUnsafeMutableBufferPointer { rp in
                for i in stride(from: 0, to: end, by: 512) {
                    XCTAssertEqual(ebl_live_process(stream, lp.baseAddress! + i, rp.baseAddress! + i, Int32(min(512, end - i))), 1)
                }
            }
        }
        return try StereoPCM(left: Array(l.dropFirst(delay)), right: Array(r.dropFirst(delay)), rate: track.rate)
    }

    func testFortyActiveRowsAndReferenceReanalysis() async throws {
        let output = SilentOutput()
        let audio = try SilentOutput.source(78_000)
        let studio = try await output.load(audio)
        let rows = Array(repeating: gain(-0.1), count: 20)
        try studio.replace(rows, on: .track)
        try studio.replace(rows, on: .master)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertEqual(studio.mix?.effects?.stages.count, 40)
        let source = try XCTUnwrap(studio.track)
        let input = try XCTUnwrap(studio.mix?.effects?.audio)
        let expected = try SamplePlanes(source.audio).left[200] * Float(pow(10.0, -4.0 / 20))
        XCTAssertEqual(try SamplePlanes(input).left[200], expected, accuracy: 0.00001)
        let file = try StagedFile(format: .wav32)
        try audio.write(to: file.url, format: .wav32)
        studio.loadReference(file.url)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertEqual(studio.mix?.settings.match_enabled, 1)
        studio.togglePlay()
        try studio.edit(.set(1, slot: 1, value: -3.5), on: .track)
        await studio.waitForIdle()
        XCTAssertEqual(studio.mix?.settings.match_enabled, 1)
        XCTAssertNil(studio.mix?.unmeasured)
        XCTAssertFalse(studio.mix?.effects?.audio === input)
        XCTAssertTrue(studio.playing)
        _ = try output.read(512)
        studio.stop()
    }
}
