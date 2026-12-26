import AVFoundation
import EffBandLabCore
import XCTest
@testable import EffBandLabStudio

final class AudioTests: XCTestCase {
    func testExportNamesAndLowRatePlots() {
        XCTAssertEqual(ExportFormat.flac.suggestedName(title: "Mix.v2", profile: "Tape"), "Mix.v2 - Tape Master.flac")
        XCTAssertEqual(ExportFormat.wav16.suggestedName(title: "...", profile: "Fire"), "Track - Fire Master.wav")
        let title = "a/b:c\n" + String(repeating: "音", count: 200)
        let name = ExportFormat.aiff.suggestedName(title: title, profile: "Natural")
        XCTAssertTrue(name.hasPrefix("a_b_c_"))
        XCTAssertTrue(name.hasSuffix(" - Natural Master.aiff"))
        XCTAssertLessThanOrEqual(name.utf8.count, 240)
        XCTAssertEqual(ToneCurve.upperFrequency(8000), 3920)
        XCTAssertEqual(ToneCurve.upperFrequency(44100), 20000)
        XCTAssertTrue(ToneCurve.values(Controls().settings, rate: 8000).allSatisfy(\.isFinite))
    }

    func testAllExportFormatsRoundTrip() throws {
        let source = try StereoPCM.testSignal()
        let output = try source.rendered(Controls().settings)
        XCTAssertEqual(source.frames, output.frames)
        XCTAssertTrue(ExportFormat.available.contains(.aiff))
        for kind in ExportFormat.available where !kind.isLossy {
            let temp = try StagedFile(format: kind)
            try output.write(to: temp.url, format: kind)
            if kind == .flac {
                // Exercise both independent file readers. The 24-bit paths quantize identically.
                let expected = try StagedFile(format: .wav24)
                try output.write(to: expected.url, format: .wav24)
                let wav = try StereoPCM.read(expected.url)
                let flac = try StereoPCM.read(temp.url)
                XCTAssertEqual(flac.audio.rate, output.rate)
                XCTAssertEqual(flac.audio.frames, output.frames)
                XCTAssertEqual(flac.channels, 2)
                for ch: Int32 in [0, 1] {
                    let a = try XCTUnwrap(ebl_audio_channel(wav.audio.handle, ch))
                    let b = try XCTUnwrap(ebl_audio_channel(flac.audio.handle, ch))
                    XCTAssertEqual(memcmp(a, b, min(flac.audio.frames, wav.audio.frames) * MemoryLayout<Float>.size), 0)
                }
                continue
            }
            let file = try AVAudioFile(forReading: temp.url)
            let asbd = file.fileFormat.streamDescription.pointee
            if kind.isWav || kind == .aiff {
                XCTAssertEqual(asbd.mBitsPerChannel, UInt32(kind.bits))
                XCTAssertEqual(asbd.mFormatID, kAudioFormatLinearPCM)
                XCTAssertEqual((asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0, kind == .wav32)
            } else {
                XCTAssertEqual(asbd.mFormatID, kind == .flac ? kAudioFormatFLAC : kAudioFormatAppleLossless)
            }
            let (actual, channels) = try StereoPCM.read(temp.url)
            XCTAssertEqual(channels, 2)
            XCTAssertEqual(actual.frames, output.frames, kind.rawValue)
            XCTAssertEqual(actual.rate, output.rate, kind.rawValue)
            for ch: Int32 in [0, 1] {
                let before = try XCTUnwrap(ebl_audio_channel(output.handle, ch))
                let after = try XCTUnwrap(ebl_audio_channel(actual.handle, ch))
                var worst: Float = 0
                for i in 0..<min(actual.frames, output.frames) {
                    worst = max(worst, abs(before[i] - after[i]))
                }
                let bound: Float = kind == .wav32 ? 0 : 1.55 / pow(2, Float(kind.bits - 1))
                print("\(kind.rawValue) channel \(ch): \(actual.frames) frames, max sample error \(worst)")
                XCTAssertLessThanOrEqual(worst, bound, kind.rawValue)
            }
        }
    }

    func testMonoAndInvalidInputs() throws {
        let temp = try StagedFile(format: .wav32)
        do {
            let f = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1))
            let file = try AVAudioFile(forWriting: temp.url, settings: f.settings)
            let b = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: f, frameCapacity: 32_801))
            b.frameLength = 32_801
            let x = try XCTUnwrap(b.floatChannelData?[0])
            for i in 0..<32_801 { x[i] = Float(i % 17) / 20 }
            try file.write(from: b)
        }
        let (decoded, channels) = try StereoPCM.read(temp.url)
        XCTAssertEqual(channels, 1)
        XCTAssertEqual(decoded.frames, 32_801)
        let l = try XCTUnwrap(ebl_audio_channel(decoded.handle, 0))
        let r = try XCTUnwrap(ebl_audio_channel(decoded.handle, 1))
        for i in [0, 1, 32_767, 32_768, 32_800] {
            XCTAssertEqual(l[i], r[i])
            XCTAssertEqual(l[i], Float(i % 17) / 20)
        }
        try Data([0, 1, 2, 3]).write(to: temp.url)
        XCTAssertThrowsError(try StereoPCM.read(temp.url))
        XCTAssertThrowsError(try StereoPCM(left: [0], right: [], rate: 48_000))
        XCTAssertThrowsError(try decoded.rendered(Controls().settings, rate: .infinity))
        XCTAssertThrowsError(try decoded.matched(to: decoded, amount: 0.7, base: Controls().settings))
    }

    func testPreviewAndExportUseSameSignalPath() throws {
        let audio = try StereoPCM.testSignal()
        let p = try Preview(audio)
        var settings = Controls().settings
        settings.profile = 2
        settings.intensity = 76
        settings.ceiling_db = -1.5
        let id = p.request()
        let mix = try p.master(settings, request: id)
        let rendered = try audio.rendered(settings)
        let results = Measurement(rendered)
        XCTAssertEqual(results.maxs, mix.measurement.maxs)
        XCTAssertEqual(results.mins, mix.measurement.mins)
        XCTAssertEqual(results.stats.lufs_integrated, mix.measurement.stats.lufs_integrated, accuracy: 0.000001)
        XCTAssertLessThanOrEqual(results.stats.true_peak_db, settings.ceiling_db + 0.001)
        let src = try XCTUnwrap(ebl_audio_channel(rendered.handle, 0))
        let block = 1024
        var left = [Float](repeating: 0, count: block), right = left
        p.play(true)
        ebl_player_render(p.handle, &left, &right, Int32(block))
        ebl_player_render(p.handle, &left, &right, Int32(block))
        for i in 0..<block { XCTAssertEqual(left[i], src[block + i], accuracy: 0.000001) }
        p.original(true)
        ebl_player_render(p.handle, &left, &right, Int32(block))
        let original = try XCTUnwrap(ebl_audio_channel(audio.handle, 1))
        for i in 600..<block { XCTAssertEqual(right[i], original[2 * block + i], accuracy: 0.000001) }
        p.play(false)
        XCTAssertEqual(p.meters.playing, 0)
        _ = p.request()
        XCTAssertThrowsError(try p.master(settings, request: id))
    }

    func testRateConversionAndMatching() throws {
        let a = try StereoPCM.testSignal()
        let b = try a.rendered(Controls().settings, rate: 44_100)
        XCTAssertEqual(b.rate, 44_100)
        XCTAssertEqual(b.frames, 529_200)
        let s = try a.matched(to: b, amount: 0.8, base: Controls().settings)
        XCTAssertEqual(s.match_enabled, 1)
        XCTAssertTrue(s.match_trim_db.isFinite)
        XCTAssertTrue((0.7...1.4).contains(s.match_width))
        let silent = [Float](repeating: 0, count: 4 * 8000)
        let ref = try StereoPCM(left: silent, right: silent, rate: 8000)
        XCTAssertThrowsError(try a.matched(to: ref, amount: 0.7, base: Controls().settings))
    }

    func testProfileMetadataAndFormatting() throws {
        XCTAssertEqual(Set(SoundProfile.all.map(\.name)).count, 8)
        for p in SoundProfile.all {
            var c = Controls()
            c.profile = p.id
            XCTAssertTrue(ToneCurve.values(c.settings, rate: 44_100).allSatisfy(\.isFinite))
        }
        XCTAssertEqual(Display.time(60.015, fraction: true), "1:00.0")
        XCTAssertEqual(Display.rate(44_100), "44.1 kHz")
        XCTAssertEqual(Display.rate(48_000), "48 kHz")
        XCTAssertEqual(Display.rate(11_025), "11.025 kHz")
        XCTAssertEqual(Display.number(-120), "−∞")
    }
}
