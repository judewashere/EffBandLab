import AVFoundation
import EffBandLabCore
import XCTest
@testable import EffBandLabStudio

final class EngineTests: XCTestCase {
    /// Exercise the actual AVAudioSourceNode in a muted, device-independent graph.
    func testSourceNodeWithOfflineEngine() throws {
        try XCTSkipUnless(Preview.hasMixer, "Core Audio has no registered system mixer in this environment.")
        try runPlayback(useEngine: true)
    }

    /// Always exercise the exact production callback, including in environments
    /// with no audio component service. No output device is accessed.
    func testSourceBlockWithIrregularBuffers() throws {
        try runPlayback(useEngine: false)
    }

    private func runPlayback(useEngine: Bool) throws {
        let audio = try StereoPCM.testSignal()
        let adapter = try Preview(audio)
        let controls = Controls(profile: 4, intensity: 66)
        let rendered = try audio.rendered(controls.settings)
        _ = try adapter.master(controls.settings, request: adapter.request())
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: audio.rate, channels: 2))
        let block = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024))
        let callback = adapter.makeRenderBlock()
        let engine = useEngine ? AVAudioEngine() : nil
        if let engine {
            try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 1024)
            let source = adapter.makeSourceNode(format: format)
            engine.attach(source)
            engine.connect(source, to: engine.mainMixerNode, format: format)
            engine.prepare()
            try engine.start()
        }
        defer { engine?.stop() }
        func pull(_ frames: AVAudioFrameCount) throws {
            if let engine {
                let status = try engine.renderOffline(frames, to: block)
                XCTAssertEqual(status, .success)
            } else {
                block.frameLength = frames
                var silent: ObjCBool = true
                var timestamp = AudioTimeStamp()
                let result = callback(&silent, &timestamp, frames, block.mutableAudioBufferList)
                XCTAssertEqual(result, noErr)
                XCTAssertFalse(silent.boolValue)
            }
        }
        adapter.play(true)
        let sizes = [512, 127, 1024, 640, 512, 384, 1024, 512]
        var start = 0
        for (i, size) in sizes.enumerated() {
            if i == 4 { adapter.original(true) }
            try pull(AVAudioFrameCount(size))
            XCTAssertEqual(Int(block.frameLength), size)
            if i != 0 && i != 4 { // Allow ten milliseconds for each crossfade.
                let expected = i < 4 ? rendered : audio
                for side in 0..<2 {
                    let samples = try XCTUnwrap(block.floatChannelData?[side])
                    let input = try XCTUnwrap(ebl_audio_channel(expected.handle, Int32(side)))
                    var worst: Float = 0
                    for j in 0..<min(size, Int(block.frameLength)) {
                        worst = max(worst, abs(input[start + j] - samples[j]))
                    }
                    XCTAssertLessThan(worst, 0.000001, "Block \(i), side \(side)")
                }
            }
            start += size
        }
        if let engine { XCTAssertEqual(engine.manualRenderingSampleTime, AVAudioFramePosition(start)) }
        adapter.play(false)
        try pull(1024)
        for side in 0..<2 {
            let samples = try XCTUnwrap(block.floatChannelData?[side])
            for j in 512..<Int(block.frameLength) { XCTAssertEqual(samples[j], 0, accuracy: 0.000001) }
        }
    }
}
