import AudioToolbox
import EffBandLabCore
import Foundation
import UniformTypeIdentifiers
import XCTest
@testable import EffBandLabStudio

@MainActor
final class CompressedWorkflowTests: XCTestCase {
    func testMP3DecoderDelayAndGaplessRanges() throws {
        // Measured Xing/Info stream lengths for mono and stereo clips,
        // including MPEG-2's 576-sample packets and MPEG-1's 1152.
        let cases = [(44_173, 755, 576), (88_348, 932, 1152), (96_159, 1185, 1152)]
        for (frames, padding, packet) in cases {
            let timing = try XCTUnwrap(PacketTiming(frames: Int64(frames), delay: 576,
                                                     padding: padding, packet: packet, mp3: true))
            let raw = frames + 576 + padding
            let native = kAudioFormatMPEGLayer3
            XCTAssertEqual(timing.range(decoded: raw, sourceFormat: native), 576..<(576 + frames))
            XCTAssertEqual(timing.range(decoded: frames, sourceFormat: native), 0..<frames)
            XCTAssertEqual(timing.range(decoded: raw - 576, sourceFormat: native), 0..<frames)
            XCTAssertEqual(timing.range(decoded: frames + 576, sourceFormat: native), 576..<(576 + frames))
            XCTAssertEqual(timing.range(decoded: raw + packet, sourceFormat: native),
                           (packet + 576)..<(packet + 576 + frames))
            XCTAssertEqual(timing.range(decoded: frames + 17, sourceFormat: native), 0..<(frames + 17))
            XCTAssertEqual(timing.range(decoded: raw, sourceFormat: kAudioFormatLinearPCM), 1105..<(1105 + frames))
            XCTAssertEqual(timing.range(decoded: frames, sourceFormat: kAudioFormatLinearPCM), 0..<frames)
        }
    }

    func testPacketRangesAndRateChoices() throws {
        // No second trim for a decoder that already discarded priming and padding.
        let mp3 = try XCTUnwrap(PacketTiming(frames: 88359, delay: 576, padding: 921, packet: 1152, mp3: true))
        XCTAssertEqual(mp3.range(decoded: 88359), 0..<88359)
        XCTAssertEqual(mp3.range(decoded: 89856), 1105..<89464)
        XCTAssertEqual(mp3.range(decoded: 89856 + 1152), 2257..<90616)
        XCTAssertEqual(mp3.range(decoded: 89856 - 1105), 0..<88359)
        XCTAssertEqual(mp3.range(decoded: 88359 + 1105), 1105..<89464)
        XCTAssertEqual(mp3.range(decoded: 88400), 0..<88400)
        let aac = try XCTUnwrap(PacketTiming(frames: 88359, delay: 1024, padding: 729, packet: 1024, mp3: false))
        XCTAssertEqual(aac.range(decoded: 90112), 1024..<89383)
        XCTAssertEqual(aac.range(decoded: 89088), 0..<88359)
        XCTAssertEqual(aac.range(decoded: 88359), 0..<88359)
        XCTAssertNil(PacketTiming(frames: Int64.max, delay: 576, padding: 921, packet: 1152, mp3: true))
        XCTAssertNil(PacketTiming(frames: 200, delay: -6, padding: 100, packet: 1152, mp3: true))
        XCTAssertEqual(ExportFormat.mp3.selectableRates(source: 96_000), [32_000, 44_100, 48_000])
        XCTAssertEqual(ExportFormat.aac.selectableRates(source: 64_000), [32_000, 44_100, 48_000, 64_000, 88_200, 96_000])
        XCTAssertEqual(ExportFormat.alac.selectableRates(source: 192_000), [44_100, 48_000, 88_200, 96_000, 192_000])
        for codec in [ExportFormat.mp3, .aac] {
            XCTAssertEqual(codec.recommendedRate(source: 8000, frames: 16_000_000, limit: 100_000_000), 48_000)
            XCTAssertEqual(codec.recommendedRate(source: 8000, frames: 18_000_000, limit: 100_000_000), 44_100)
            XCTAssertEqual(codec.recommendedRate(source: 8000, frames: 20_000_000, limit: 100_000_000), 32_000)
            XCTAssertFalse(codec.fits(32_000, source: 8000, frames: 25_000_001, limit: 100_000_000))
            XCTAssertTrue(codec.fits(32_000, source: 8000, frames: 25_000_000, limit: 100_000_000))
        }
        XCTAssertEqual(ExportFormat.alac.recommendedRate(source: 8000, frames: 20_000_000, limit: 100_000_000), 8000)
        for kind in ExportFormat.available {
            XCTAssertTrue(kind.type.conforms(to: .audio))
            XCTAssertEqual(kind.type.preferredFilenameExtension, kind.ext)
        }
        let names: [(ExportFormat, String)] = [(.mp3, ".mp3"), (.aac, " (AAC).m4a"), (.alac, " (ALAC).m4a")]
        for (kind, suffix) in names {
            XCTAssertEqual(kind.suggestedName(title: "My.mix", profile: "Tape"), "My.mix - Tape Master" + suffix)
            let name = kind.suggestedName(title: String(repeating: "楽🎚️", count: 90), profile: "Tape")
            XCTAssertLessThanOrEqual(name.utf8.count, 240)
            XCTAssertTrue(name.hasSuffix(" - Tape Master" + suffix))
            XCTAssertTrue(kind.supports(rate: 44_100))
            XCTAssertTrue(kind.supports(rate: 48_000))
            XCTAssertEqual(kind.outputRate(96_000), kind == .mp3 ? 48_000 : 96_000)
            XCTAssertEqual(kind.outputRate(192_000), kind == .alac ? 192_000 : 48_000)
            XCTAssertEqual(kind.outputRate(44_100.25), 48_000)
        }
    }

    func testALACDecoderAndExactPCM() throws {
        let signal = try StereoPCM.testSignal()
        let file = try StagedFile(format: .alac), wavFile = try StagedFile(format: .wav24)
        try signal.write(to: file.url, format: .alac)
        try signal.write(to: wavFile.url, format: .wav24)
        let metadata = try XCTUnwrap(MediaMetadata(file.url))
        XCTAssertEqual(metadata.format.mFormatID, kAudioFormatAppleLossless)
        let (decoded, channels) = try XCTUnwrap(CompressedWriter.readALAC(file.url))
        let wav = try StereoPCM.read(wavFile.url).audio
        XCTAssertEqual(channels, 2)
        XCTAssertEqual(decoded.rate, signal.rate)
        try compare(decoded, wav)
        if let path = ProcessInfo.processInfo.environment["EBL_CODEC_FIXTURES"] {
            for rate in [44100, 48000] {
                for channels in [1, 2] {
                    let root = URL(fileURLWithPath: path), name = "\(rate)-\(channels)"
                    let standard = root.appendingPathComponent("\(name)-alac.m4a")
                    let (test, actual) = try XCTUnwrap(CompressedWriter.readALAC(standard))
                    let original = try StereoPCM.read(root.appendingPathComponent("\(name).wav")).audio
                    XCTAssertEqual(actual, channels)
                    try compare(test, original)
                }
            }
        }
    }

    private func compare(_ a: StereoPCM, _ b: StereoPCM) throws {
        XCTAssertEqual(a.rate, b.rate)
        XCTAssertEqual(a.frames, b.frames)
        defer { withExtendedLifetime((a, b)) {} }
        for ch: Int32 in [0, 1] {
            let x = try XCTUnwrap(ebl_audio_channel(a.handle, ch))
            let y = try XCTUnwrap(ebl_audio_channel(b.handle, ch))
            XCTAssertEqual(memcmp(x, y, min(a.frames, b.frames) * MemoryLayout<Float>.stride), 0)
        }
    }

    func testCompressedReferenceAndSaveWorkflow() async throws {
        let studio = Studio()
        let diagnostic = try StereoPCM.testSignal()
        let main = try StagedFile(format: .mp3)
        let ref = try StagedFile(format: .aac)
        try diagnostic.write(to: main.url, format: .mp3)
        try diagnostic.rendered(Controls(profile: 2).settings, rate: 44_100).write(to: ref.url, format: .aac)
        studio.load(main.url)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertEqual(studio.track?.audio.frames, diagnostic.frames)
        XCTAssertEqual(studio.track?.codec, "MP3")
        XCTAssertEqual(MediaMetadata.sourceCodec(ref.url), "AAC")
        studio.loadReference(ref.url)
        await studio.waitForIdle()
        XCTAssertNil(studio.error)
        XCTAssertEqual(studio.mix?.settings.match_enabled, 1)
        XCTAssertEqual(studio.reference?.audio.frames, 529_200)
        studio.levelMatch = true
        studio.original = true
        let source = try XCTUnwrap(studio.track?.audio)
        let applied = try XCTUnwrap(studio.mix?.settings)
        let examples = ProcessInfo.processInfo.environment["EBL_CODEC_FIXTURES"].map {
            URL(fileURLWithPath: $0, isDirectory: true).appendingPathComponent("examples", isDirectory: true)
        }
        if let examples {
            try FileManager.default.createDirectory(at: examples, withIntermediateDirectories: true)
            let pcm = try StagedFile(format: .wav24)
            try source.rendered(applied, rate: 44_100).write(to: pcm.url, format: .wav24)
            try Data(contentsOf: pcm.url).write(to: examples.appendingPathComponent("Master.wav"), options: .atomic)
        }
        for kind in [ExportFormat.mp3, .aac, .alac] {
            studio.format = kind
            studio.exportRate = 44_100
            studio.export()
            XCTAssertTrue(studio.locked)
            await studio.waitForIdle()
            XCTAssertNil(studio.error)
            XCTAssertTrue(studio.showingSave)
            XCTAssertTrue(studio.filename.hasSuffix("." + kind.ext))
            let url = try XCTUnwrap(studio.document?.file.url)
            XCTAssertEqual(url.pathExtension, kind.ext)
            XCTAssertEqual(MediaMetadata.sourceCodec(url), kind.codec?.uppercased())
            let (audio, channels) = try StereoPCM.read(url)
            XCTAssertEqual(channels, 2)
            XCTAssertEqual(audio.rate, 44_100)
            XCTAssertEqual(audio.frames, 529_200)
            // File bytes must be from the selected master, independent of A/B
            // selection and the volume adjustment in the playback path.
            let expected = try StagedFile(format: kind)
            try source.rendered(applied, rate: 44_100).write(to: expected.url, format: kind)
            XCTAssertTrue(try Data(contentsOf: url) == Data(contentsOf: expected.url), kind.rawValue)
            if let examples {
                let codec = try XCTUnwrap(kind.codec)
                let copy = examples.appendingPathComponent("Master-\(codec.uppercased()).\(kind.ext)")
                try Data(contentsOf: url).write(to: copy, options: .atomic)
            }
            studio.saved(.success(url))
            XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
            XCTAssertTrue(studio.ready)
        }
    }

    func testInterruptALACReadAndRetry() async throws {
        let signal = try StereoPCM.testSignal()
        let file = try StagedFile(format: .alac)
        try signal.write(to: file.url, format: .alac)
        let cancelled = await Task.detached { () -> Bool in
            do {
                _ = try CompressedWriter.readALAC(file.url) { fraction in
                    if fraction > 0.2 { withUnsafeCurrentTask { $0?.cancel() } }
                }
                return false
            } catch is CancellationError { return true }
            catch { return false }
        }.value
        XCTAssertTrue(cancelled)
        let retry = try StereoPCM.read(file.url)
        XCTAssertEqual(retry.audio.frames, signal.frames)
        XCTAssertEqual(retry.channels, 2)
    }

    func testEncodedCancellationNeverCommits() async throws {
        let signal = try StereoPCM.testSignal()
        for format in [ExportFormat.mp3, .aac, .alac] {
            let file = try StagedFile(format: format)
            let result = await Task.detached { () -> Bool in
                do {
                    try signal.write(to: file.url, format: format) { value in
                        if value > 0.15 { withUnsafeCurrentTask { $0?.cancel() } }
                    }
                    return false
                } catch is CancellationError { return true }
                catch { return false }
            }.value
            XCTAssertTrue(result)
            XCTAssertFalse(FileManager.default.fileExists(atPath: file.url.path))
        }
    }
}
