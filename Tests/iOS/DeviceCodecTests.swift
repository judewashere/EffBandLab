import Foundation
import XCTest
@testable import EffBandLab

@MainActor
final class DeviceCodecTests: XCTestCase {
    private func fixture(_ name: String) throws -> URL {
        try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: nil,
                                                  subdirectory: "Fixtures"))
    }

    func testDemoMatchesMacExports() async throws {
        let starter = try PresetTransfer.read(fixture("Shoreline-Voice.effbandlab.json"))
        let studio = Studio()
        studio.controls = starter.controls
        studio.load(.vocalDemo)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        let demo = try XCTUnwrap(studio.track)
        let mix = try XCTUnwrap(studio.mix)
        XCTAssertEqual(demo.audio.frames, 1_058_400)
        let worker = StudioWorker()
        // This runs the actual WKWebView and JavaScriptCore encoders in the app.
        for (format, name) in [(ExportFormat.mp3, "Master-MP3.mp3"), (.aac, "Master-AAC.m4a"),
                               (.alac, "Master-ALAC.m4a"), (.wav24, "Master.wav")] {
            let result = try await worker.stage(demo, mix: mix, format: format, rate: nil) { _ in }
            XCTAssertEqual(try Data(contentsOf: result.url), try Data(contentsOf: fixture(name)), name)
            let read = try StereoPCM.read(result.url)
            XCTAssertEqual(read.channels, 2)
            XCTAssertEqual(read.audio.frames, 1_058_400)
            XCTAssertEqual(read.audio.rate, 44_100)
        }
    }

    func testMonoMP3Alignment() throws {
        let input = try StereoPCM.read(fixture("44100-1-mp3.mp3"))
        let data = try Data(contentsOf: fixture("44100-1-mp3.f32"))
        XCTAssertEqual(input.channels, 1)
        XCTAssertEqual(input.audio.frames, 88_348)
        let frames = input.audio.frames
        guard data.count == frames * MemoryLayout<Float>.stride else {
            XCTFail("Unexpected reference length")
            return
        }
        let samples = try XCTUnwrap(ebl_audio_channel(input.audio.handle, 0))
        var power = 0.0, error = 0.0
        data.withUnsafeBytes { bytes in
            for i in 0 ..< frames {
                let ref = Double(bytes.loadUnaligned(fromByteOffset: i * 4, as: Float.self))
                let delta = ref - Double(samples[i])
                power += ref * ref
                error += delta * delta
            }
        }
        XCTAssertGreaterThan(power, 0)
        XCTAssertLessThan(error, power * 1e-6, "Expected >60 dB SNR at zero offset")
    }
}
