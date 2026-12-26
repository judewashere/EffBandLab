import EffBandLabCore
import Foundation
import XCTest
@testable import EffBandLabStudio

/// See Tests/codecs/generate-fixtures.py for the external codec checks.
/// A configured run must cover every codec, including on PCM-only hosts.
final class CompressedAudioTests: XCTestCase {
    private struct Clip {
        let rate: Int
        let channels: Int
        var name: String { "\(rate)-\(channels)" }
        var frames: Int { rate * 2 + 137 + 11 * channels }
    }
    private let clips = [44_100, 48_000].flatMap { rate in
        [1, 2].map { Clip(rate: rate, channels: $0) }
    }
    private let codecs: [(name: String, ext: String, format: ExportFormat)] = [
        ("mp3", "mp3", .mp3), ("aac", "m4a", .aac), ("alac", "m4a", .alac)
    ]

    private func fixtureRoot() throws -> URL {
        guard let path = ProcessInfo.processInfo.environment["EBL_CODEC_FIXTURES"] else {
            throw XCTSkip("Set EBL_CODEC_FIXTURES as described in Tests/codecs/generate-fixtures.py")
        }
        let root = URL(fileURLWithPath: path, isDirectory: true)
        XCTAssertFalse(path.isEmpty)
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("44100-1.wav").path))
        return root
    }

    func testExternalImports() throws {
        let root = try fixtureRoot()
        for clip in clips {
            for codec in codecs {
                let base = "\(clip.name)-\(codec.name)"
                let input = root.appendingPathComponent("\(base).\(codec.ext)")
                do {
                    let (audio, channels) = try StereoPCM.read(input)
                    XCTAssertEqual(channels, clip.channels, base)
                    try check(audio, clip: clip, reference: root.appendingPathComponent("\(base).f32"),
                              lossless: codec.format == .alac, imported: true, label: "import \(base)",
                              aacNoiseSubstitution: codec.format == .aac ? true : nil)
                    if codec.format == .aac {
                        let direct = root.appendingPathComponent("direct")
                        let control = try StereoPCM.read(direct.appendingPathComponent(input.lastPathComponent))
                        XCTAssertEqual(control.channels, clip.channels, base)
                        try check(control.audio, clip: clip, reference: direct.appendingPathComponent("\(base).f32"),
                                  lossless: false, imported: true, label: "import \(base) without PNS",
                                  aacNoiseSubstitution: false)
                    }
                } catch {
                    XCTFail("Import \(base) failed with \(error)")
                }
            }
        }
    }

    func testSingleM4AEdits() throws {
        let root = try fixtureRoot()
        let edited = try FileManager.default.contentsOfDirectory(at: root.appendingPathComponent("edits"),
            includingPropertiesForKeys: nil).filter { $0.pathExtension == "m4a" }
        XCTAssertEqual(edited.count, 8)
        for file in edited {
            let fields = file.deletingPathExtension().lastPathComponent.split(separator: "-")
            let lead = try XCTUnwrap(Int(fields[1])), tail = try XCTUnwrap(Int(fields[2]))
            let original = try StereoPCM.read(root.appendingPathComponent("48000-2-\(fields[0]).m4a")).audio
            let output = try StereoPCM.read(file).audio
            let frames = original.frames - lead - tail
            XCTAssertEqual(output.frames, frames, file.lastPathComponent)
            XCTAssertEqual(output.rate, original.rate)
            defer { withExtendedLifetime((original, output)) {} }
            for channel: Int32 in [0, 1] {
                let source = try XCTUnwrap(ebl_audio_channel(original.handle, channel))
                let samples = try XCTUnwrap(ebl_audio_channel(output.handle, channel))
                XCTAssertEqual(memcmp(source + lead, samples, min(frames, output.frames) * MemoryLayout<Float>.size),
                               0, file.lastPathComponent)
            }
        }
    }

    func testMalformedInputs() throws {
        let root = try fixtureRoot()
        for name in ["junk.mp3", "empty.m4a", "truncated-mp3.mp3", "truncated-aac.m4a", "truncated-alac.m4a"] {
            let url = root.appendingPathComponent(name)
            XCTAssertTrue(FileManager.default.fileExists(atPath: url.path), name)
            XCTAssertThrowsError(try StereoPCM.read(url), name)
        }
    }

    private func checkM4ATail(_ bytes: Data, label: String) throws {
        let temp = try StagedFile(format: .aac)
        try bytes.write(to: temp.url, options: .atomic)
        XCTAssertEqual(ebl_m4a_is_truncated(temp.url.path), 0, label)
        try bytes.dropLast().write(to: temp.url, options: .atomic)
        XCTAssertEqual(ebl_m4a_is_truncated(temp.url.path), 1, label)
        XCTAssertThrowsError(try StereoPCM.read(temp.url), label)
    }

    func testM4ATruncation() throws {
        let root = try fixtureRoot()
        for clip in clips {
            for codec in ["aac", "alac"] {
                let name = "\(clip.name)-\(codec).m4a"
                let data = try Data(contentsOf: root.appendingPathComponent(name))
                try checkM4ATail(data, label: "import \(name)")
            }
        }
    }

    func testMP3TimingAndTruncation() throws {
        let root = try fixtureRoot()
        let temp = try StagedFile(format: .mp3)
        for clip in clips {
            let name = clip.name
            let input = root.appendingPathComponent("\(name)-mp3.mp3")
            let bytes = try Data(contentsOf: input)
            guard bytes.starts(with: "ID3".utf8), bytes.count > 2048 else {
                return XCTFail("Missing ID3 prefix on \(name)")
            }
            let tagSize = bytes[6..<10].reduce(0) { $0 * 128 + Int($1) }
            let body = Data(bytes.dropFirst(10 + tagSize))
            func inspect(_ file: Data, expected: Int32 = 1) throws -> ebl_mp3_metadata {
                try file.write(to: temp.url, options: .atomic)
                var m = ebl_mp3_metadata()
                XCTAssertEqual(ebl_mp3_inspect(temp.url.path, &m), expected, name)
                return m
            }

            // A different leading ID3 size and an optional trailing ID3v1
            // tag must leave the MPEG stream size and timing unchanged.
            let prefix = Data([73, 68, 51, 4, 0, 0, 0, 0, 2, 1]) + Data(count: 257)
            let suffix = Data("TAG".utf8) + Data(count: 125)
            for variation in [bytes, body, prefix + body + suffix] {
                let m = try inspect(variation)
                XCTAssertEqual(m.sample_rate, Int32(clip.rate), name)
                XCTAssertEqual(m.samples_per_packet, 1152, name)
                XCTAssertEqual(m.pcm_frames, Int64(clip.frames), name)
                XCTAssertEqual(m.pcm_frames, m.packet_count * 1152 - Int64(m.delay + m.padding), name)
                XCTAssertEqual(m.truncated, 0, name)
            }
            for missing in [1, 1024] {
                let m = try inspect(Data(bytes.dropLast(missing)))
                XCTAssertEqual(m.truncated, 1, name)
                XCTAssertEqual(m.pcm_frames, 0, name)
                XCTAssertThrowsError(try StereoPCM.read(temp.url), name)
            }
            // Inconclusive tags should neither reject a file nor trim its end.
            var noTag = body, corrupt = body
            let marker = clip.channels == 1 ? 21 : 36
            noTag[marker] = 0
            corrupt[marker + 11] ^= 1
            for variation in [noTag, corrupt, body + body, Data()] {
                let m = try inspect(variation, expected: 0)
                XCTAssertEqual(m.truncated, 0, name)
                XCTAssertEqual(m.pcm_frames, 0, name)
            }
        }
    }

    func testExternalExports() throws {
        let root = try fixtureRoot()
        let exports = root.appendingPathComponent("exports", isDirectory: true)
        for clip in clips {
            let source = root.appendingPathComponent("\(clip.name).wav")
            let (audio, channels) = try StereoPCM.read(source)
            XCTAssertEqual(channels, clip.channels, clip.name)
            let reference = root.appendingPathComponent("\(clip.name)-alac.f32")
            try check(audio, clip: clip, reference: reference, lossless: true,
                      imported: true, label: "source \(clip.name)")
            for codec in codecs {
                let base = "\(clip.name)-\(codec.name)"
                XCTAssertTrue(ExportFormat.available.contains(codec.format), base)
                XCTAssertEqual(codec.format.ext, codec.ext, base)
                do {
                    let file = try StagedFile(format: codec.format)
                    try audio.write(to: file.url, format: codec.format)
                    let bytes = try Data(contentsOf: file.url)
                    XCTAssertGreaterThan(bytes.count, 512, base)
                    // Keep the original file bytes available for external inspection
                    // even if the app's own decoder fails the following round trip.
                    let url = exports.appendingPathComponent("\(base).\(codec.ext)")
                    try bytes.write(to: url, options: .atomic)
                    let (decoded, count) = try StereoPCM.read(url)
                    XCTAssertEqual(count, 2, base)
                    try check(decoded, clip: clip, reference: reference,
                              lossless: codec.format == .alac, imported: false, label: "export \(base)")
                    if codec.ext == "m4a" {
                        try checkM4ATail(bytes, label: "export \(base)")
                    }
                } catch {
                    XCTFail("Export \(base) failed with \(error)")
                }
            }
        }
    }

    /// Imports compare against independently decoded samples of the same bytes.
    /// For exports the reference is the source before any lossy compression.
    private func check(_ audio: StereoPCM, clip: Clip, reference: URL,
                       lossless: Bool, imported: Bool, label: String, aacNoiseSubstitution: Bool? = nil) throws {
        XCTAssertEqual(audio.rate, Double(clip.rate), label)
        XCTAssertEqual(audio.frames, clip.frames, label)
        guard audio.frames == clip.frames else { return }
        var x = [Float](repeating: 0, count: clip.frames * clip.channels)
        let data = try Data(contentsOf: reference)
        guard data.count == x.count * MemoryLayout<Float>.size else {
            return XCTFail("Wrong reference byte count for \(label)")
        }
        // The supported Apple targets and the raw float reference are little endian.
        _ = x.withUnsafeMutableBytes { data.copyBytes(to: $0) }
        let left = try XCTUnwrap(ebl_audio_channel(audio.handle, 0))
        let right = try XCTUnwrap(ebl_audio_channel(audio.handle, 1))
        defer { withExtendedLifetime(audio) {} }
        if imported && clip.channels == 1 {
            XCTAssertEqual(memcmp(left, right, audio.frames * MemoryLayout<Float>.size), 0, label)
        }

        var maxError = 0.0, snr = 300.0, edges = 300.0, shift = 0
        let windows = [0, 32_768 - 512, 65_536 - 512, clip.frames - 1024]
        for (side, samples) in [left, right].enumerated() {
            let channel = side % clip.channels
            func ratio(_ range: Range<Int>, measurePeak: Bool) -> Double {
                var power = 0.0, error = 0.0, peakX = 0.0, peakY = 0.0
                var indexX = 0, indexY = 0
                for i in range {
                    let a = Double(x[i * clip.channels + channel]), b = Double(samples[i])
                    guard a.isFinite && b.isFinite else {
                        XCTFail("Nonfinite sample in \(label) at \(i)")
                        return -.infinity
                    }
                    power += a * a
                    error += (a - b) * (a - b)
                    maxError = max(maxError, abs(a - b))
                    if measurePeak {
                        if abs(a) > peakX { peakX = abs(a); indexX = i }
                        if abs(b) > peakY { peakY = abs(b); indexY = i }
                    }
                }
                if measurePeak { shift = max(shift, abs(indexX - indexY)) }
                return 10 * log10(power / max(error, 1e-30))
            }
            snr = min(snr, ratio(0..<clip.frames, measurePeak: false))
            if aacNoiseSubstitution == true {
                // PNS transmits band energy. Different decoders synthesize
                // different samples, but should preserve that energy.
                var referencePower = 0.0, decodedPower = 0.0
                for i in 0..<clip.frames {
                    let a = Double(x[i * clip.channels + channel]), b = Double(samples[i])
                    referencePower += a * a
                    decodedPower += b * b
                }
                XCTAssertLessThan(abs(10 * log10(decodedPower / referencePower)), 0.005, label)
            }
            for start in windows {
                edges = min(edges, ratio(start..<(start + 1024), measurePeak: true))
            }
        }
        print("\(label) \(audio.frames) frames " + String(format: "worst %.3g SNR %.1f dB edges %.1f dB peak shift %d",
                                                          maxError, snr, edges, shift))
        if lossless {
            // Import preserves an exact 24-bit grid. Export applies the same
            // single pass of TPDF dither as the app's WAV and FLAC writers.
            XCTAssertLessThanOrEqual(maxError, imported ? 0 : 1.0 / 8_388_608, label)
        } else if let pns = aacNoiseSubstitution {
            // The same source with PNS disabled must agree sample by sample
            // across Core Audio and FFmpeg, including edges and buffer seams.
            XCTAssertGreaterThanOrEqual(snr, pns ? 22 : 90, label)
            XCTAssertGreaterThanOrEqual(edges, pns ? 19 : 80, label)
            XCTAssertLessThanOrEqual(maxError, pns ? 0.06 : 0.0001, label)
            XCTAssertLessThanOrEqual(shift, pns ? 4 : 1, label)
        } else {
            XCTAssertGreaterThanOrEqual(snr, imported ? 30 : 17, label)
            XCTAssertGreaterThanOrEqual(edges, imported ? 23 : 13, label)
            XCTAssertLessThanOrEqual(shift, 4, label)
        }
    }
}
