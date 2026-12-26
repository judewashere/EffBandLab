import Foundation
import XCTest
import zlib
@testable import EffBandLabStudio

/// Write small fixtures independently of StemArchive. A zlib-wrapped stream
/// minus the two-byte header and Adler trailer is raw DEFLATE.
private extension Data {
    mutating func put16(_ n: Int) {
        Swift.withUnsafeBytes(of: UInt16(n).littleEndian) { append(contentsOf: $0) }
    }
    mutating func put32(_ n: Int) {
        Swift.withUnsafeBytes(of: UInt32(n).littleEndian) { append(contentsOf: $0) }
    }
    mutating func put64(_ n: Int) {
        Swift.withUnsafeBytes(of: UInt64(n).littleEndian) { append(contentsOf: $0) }
    }
    func deflated() throws -> Data {
        var count = compressBound(UInt(self.count))
        var data = Data(count: Int(count))
        let status = data.withUnsafeMutableBytes { (dest: UnsafeMutableRawBufferPointer) in
            withUnsafeBytes { (src: UnsafeRawBufferPointer) in
                compress2(dest.bindMemory(to: UInt8.self).baseAddress, &count,
                          src.bindMemory(to: UInt8.self).baseAddress, UInt(self.count), 6)
            }
        }
        guard status == Z_OK else { throw StudioError("Could not create DEFLATE fixture.") }
        return data.subdata(in: 2..<(Int(count) - 4))
    }
}

@MainActor final class StemArchiveReaderTests: XCTestCase {
    private struct Member {
        let name: String
        let bytes: Data
        var method = 0
        var flags = 0x0800
        var attributes = 0
        var signed = true
        var wide = false
        var wideOffset = false
        var malformedCRC = false
        var packed: Data?
        var declared: Int?
        var rawName: Data?
        var unicode: String?
        var badNameCRC = false
    }

    private func archive(_ members: [Member], wide: Bool = false, comment: String = "") throws -> Data {
        let sentinel = Int(UInt32.max)
        var file = Data(), index = Data()
        for item in members {
            let label = item.rawName ?? Data(item.name.utf8)
            let packed: Data
            if let alternate = item.packed { packed = alternate }
            else if item.method == 8 { packed = try item.bytes.deflated() }
            else { packed = item.bytes }
            let count = item.declared ?? item.bytes.count
            let crc = Int(ProjectArchive.crc(item.bytes)) ^ (item.malformedCRC ? 1 : 0)
            let at = file.count
            let descriptor = item.flags & 8 != 0
            var values = Data()
            if item.wide { values.put64(count); values.put64(packed.count) }
            func extra(_ fields: Data) -> Data {
                var extra = Data()
                if !fields.isEmpty { extra.put16(1); extra.put16(fields.count); extra.append(fields) }
                return extra
            }
            var common = Data()
            common.put16(item.wide || item.wideOffset ? 45 : 20)
            common.put16(item.flags)
            common.put16(item.method)
            common.put32(0)
            file.put32(0x04034b50)
            file.append(common)
            file.put32(descriptor ? 0 : crc)
            file.put32(item.wide ? sentinel : descriptor ? 0 : packed.count)
            file.put32(item.wide ? sentinel : descriptor ? 0 : count)
            file.put16(label.count)
            file.put16(extra(values).count)
            file.append(label)
            file.append(extra(values))
            file.append(packed)
            if descriptor {
                if item.signed { file.put32(0x08074b50) }
                file.put32(crc)
                if item.wide { file.put64(packed.count); file.put64(count) }
                else { file.put32(packed.count); file.put32(count) }
            }
            if item.wideOffset { values.put64(at) }
            var extras = extra(values)
            if let unicode = item.unicode {
                extras.put16(0x7075)
                extras.put16(5 + unicode.utf8.count)
                extras.append(1)
                extras.put32(Int(ProjectArchive.crc(label)) ^ (item.badNameCRC ? 1 : 0))
                extras.append(contentsOf: unicode.utf8)
            }
            index.put32(0x02014b50)
            index.put16(0x032d)
            index.append(common)
            index.put32(crc)
            index.put32(item.wide ? sentinel : packed.count)
            index.put32(item.wide ? sentinel : count)
            index.put16(label.count)
            index.put16(extras.count)
            index.put16(0)
            index.put16(0)
            index.put16(0)
            index.put32(item.attributes)
            index.put32(item.wideOffset ? sentinel : at)
            index.append(label)
            index.append(extras)
        }
        let position = file.count
        file.append(index)
        if wide {
            let start = file.count
            file.put32(0x06064b50); file.put64(44); file.put16(45); file.put16(45)
            file.put32(0); file.put32(0)
            file.put64(members.count); file.put64(members.count)
            file.put64(index.count); file.put64(position)
            file.put32(0x07064b50); file.put32(0); file.put64(start); file.put32(1)
        }
        file.put32(0x06054b50); file.put32(0)
        file.put16(members.count); file.put16(members.count)
        file.put32(index.count); file.put32(wide ? sentinel : position)
        file.put16(comment.utf8.count); file.append(contentsOf: comment.utf8)
        return file
    }

    private func stage(_ bytes: Data) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".zip")
        try bytes.write(to: url, options: .withoutOverwriting)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }

    private func open(_ members: [Member], wide: Bool = false, comment: String = "") throws -> StemArchiveReader {
        try StemArchiveReader(url: stage(archive(members, wide: wide, comment: comment)))
    }

    private func diagnostic(_ frames: Int) throws -> StereoPCM {
        var state: UInt32 = 6_147
        let noise: [Float] = (0..<frames).map { _ in
            state = 1_664_525 &* state &+ 1_013_904_223
            return (Float(state >> 8) / Float(0x01000000) - 0.5) * 0.25
        }
        var impulses = [Float](repeating: 0, count: frames)
        impulses[0] = -0.375
        impulses[frames - 1] = 0.625
        return try StereoPCM(left: noise, right: impulses, rate: 44_100)
    }

    private func encoded(_ format: ExportFormat, frames: Int = 1200) throws -> Data {
        let file = try StagedFile(format: format)
        try diagnostic(frames).write(to: file.url, format: format)
        return try Data(contentsOf: file.url)
    }

    func testFilteredListingDeflatedWAVAndStoredM4A() throws {
        let wav = try encoded(.wav32, frames: 77_123)
        let m4a = try encoded(.alac)
        let archive = try open([
            Member(name: "Main/02 Voice.WAV", bytes: wav, method: 8, flags: 0x808),
            Member(name: "Notes/readme.txt", bytes: Data("no audio".utf8)),
            Member(name: "🎧/Mix.m4a", bytes: m4a),
            Member(name: "Main/02 Voice.WAV", bytes: wav, method: 8, flags: 8, signed: false)
        ], comment: "Project ZIP · raw PCM")
        XCTAssertEqual(archive.entries.map(\.id), [0, 2, 3])
        XCTAssertEqual(archive.entries.map(\.filename), ["02 Voice.WAV", "Mix.m4a", "02 Voice.WAV"])
        XCTAssertEqual(archive.entries[1].name, "🎧/Mix.m4a")
        XCTAssertEqual(archive.entries[0].size, wav.count)
        for entry in archive.entries {
            let file = try archive.extract(entry)
            XCTAssertEqual(try Data(contentsOf: file.url), entry.id == 2 ? m4a : wav)
            let (audio, channels) = try file.read()
            XCTAssertEqual(channels, 2)
            XCTAssertEqual(audio.frames, entry.id == 2 ? 1200 : 77_123)
            XCTAssertEqual(audio.rate, 44_100)
            let planes = try SamplePlanes(audio)
            XCTAssertEqual(planes.right[0], -0.375, accuracy: 0.000001)
            XCTAssertEqual(planes.right[audio.frames - 1], 0.625, accuracy: 0.000001)
        }
    }

    func testOwnStemBundleDryAndProcessed() throws {
        let source = try diagnostic(6_789)
        let layer = StudioLayer(try Track(source, title: "Clean vocal", channels: 2))
        let project = try Arrangement(restoring: [layer], selected: 0, dryGain: 0)
        let export = try StemFile(project, title: "Two stems", request: StemRequest(project, mode: .both)) { _ in }
        let reader = try StemArchiveReader(url: export.url)
        XCTAssertEqual(reader.entries.map(\.filename), ["01 - Clean vocal - Dry.wav", "01 - Clean vocal - Processed.wav"])
        let original = try SamplePlanes(source)
        for entry in reader.entries {
            let result = try reader.extract(entry).read()
            let test = try SamplePlanes(result.audio)
            XCTAssertEqual(result.audio.frames, source.frames)
            XCTAssertEqual(memcmp(original.left, test.left, source.frames * 4), 0)
            XCTAssertEqual(memcmp(original.right, test.right, source.frames * 4), 0)
        }
    }

    func testDeflatedAACM4AAndFLACMatchLooseFileImports() throws {
        let source = try diagnostic(22_051)
        for format in [ExportFormat.aac, .flac] {
            let loose = try StagedFile(format: format)
            try source.write(to: loose.url, format: format)
            let bytes = try Data(contentsOf: loose.url)
            let decoded = try StereoPCM.read(loose.url)
            let reader = try open([Member(name: "Parts/Vocal." + format.ext, bytes: bytes, method: 8, flags: 8)])
            let extracted = try reader.extract(reader.entries[0])
            XCTAssertEqual(try Data(contentsOf: extracted.url), bytes)
            let result = try extracted.read()
            XCTAssertEqual(result.channels, decoded.channels)
            XCTAssertEqual(result.audio.rate, decoded.audio.rate)
            XCTAssertEqual(result.audio.frames, decoded.audio.frames)
            let a = try SamplePlanes(result.audio)
            let b = try SamplePlanes(decoded.audio)
            XCTAssertEqual(memcmp(a.left, b.left, decoded.audio.frames * 4), 0)
            XCTAssertEqual(memcmp(a.right, b.right, decoded.audio.frames * 4), 0)
        }
    }

    func testZIP64OffsetsSizesAndWideDataDescriptor() throws {
        let wav = try encoded(.wav24, frames: 18_000)
        let reader = try open([
            Member(name: "1.wav", bytes: wav),
            Member(name: "2.wav", bytes: wav, wideOffset: true),
            Member(name: "3.wav", bytes: wav, method: 8, flags: 8, wide: true, wideOffset: true)
        ], wide: true)
        XCTAssertEqual(reader.entries.count, 3)
        for entry in reader.entries {
            let result = try reader.extract(entry)
            XCTAssertEqual(try Data(contentsOf: result.url), wav)
        }
    }

    func testCrossPlatformNamesLegacyEncodingAndPathChecksums() throws {
        let wav = try encoded(.wav24)
        let legacy = Data("Caf".utf8) + Data([0x82]) + Data(".wav".utf8)
        let reader = try open([
            Member(name: "ignored", bytes: wav, flags: 0, rawName: legacy),
            Member(name: "./Session\\Take.wav", bytes: wav),
            Member(name: "a/./b.wav", bytes: wav),
            Member(name: "default.wav", bytes: wav, flags: 0, unicode: "Voix/🎙️.wav"),
            Member(name: "plain.wav", bytes: wav, flags: 0, unicode: "override.wav", badNameCRC: true),
            Member(name: "marked.wav", bytes: wav, unicode: "not-used.wav"),
            Member(name: "unsafe.wav", bytes: wav, flags: 0, unicode: "../invalid.wav"),
            Member(name: "invalid-utf8.wav", bytes: wav, rawName: legacy)
        ])
        XCTAssertEqual(reader.entries.map(\.name),
                       ["Café.wav", "Session/Take.wav", "a/b.wav", "Voix/🎙️.wav", "plain.wav", "marked.wav"])
        for entry in reader.entries {
            let stem = try reader.extract(entry)
            XCTAssertEqual(try Data(contentsOf: stem.url), wav)
        }
    }

    func testPrivateExtractionOnlySafeRowsAndNoRecursion() throws {
        let wav = try encoded(.wav32)
        let ignored = ["../voice.wav", "/tmp/voice.wav", "a\\..\\b.wav", "C:voice.wav", "a/\u{2028}voice.wav",
                       "a//voice.wav", "a/../voice.wav", "__MACOSX/voice.wav", "a/._voice.wav", ".temp/voice.wav",
                       "a/evil\u{0000}.wav", "a/evil\u{202e}.wav", "a/nested.zip", "a/session.eblproj"]
        let items = ignored.map { Member(name: $0, bytes: Data("hidden".utf8)) } + [
            Member(name: "link.wav", bytes: Data("ignored".utf8), attributes: 0xa1ff0000),
            Member(name: "dir.wav", bytes: Data(), attributes: 0x10),
            Member(name: "Folder/My real track.wav", bytes: wav)
        ]
        let reader = try open(items)
        XCTAssertEqual(reader.entries.map(\.name), ["Folder/My real track.wav"])
        let entry = try XCTUnwrap(reader.entries.first)
        var file: StemArchiveReader.File? = try reader.extract(entry)
        let url = try XCTUnwrap(file?.url)
        let directory = url.deletingLastPathComponent()
        XCTAssertFalse(url.path.contains("My real track"))
        XCTAssertEqual(url.pathExtension, "wav")
        XCTAssertEqual(try FileManager.default.attributesOfItem(atPath: directory.path)[.posixPermissions] as? Int, 0o700)
        XCTAssertEqual(try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int, 0o600)
        XCTAssertEqual(try Data(contentsOf: url), wav)
        file = nil
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
        let fake = try open([Member(name: "inside.wav", bytes: archive(items), method: 8)])
        XCTAssertThrowsError(try fake.extract(fake.entries[0]))
        XCTAssertThrowsError(try reader.extract(fake.entries[0]))
        XCTAssertThrowsError(try open([Member(name: "other.zip", bytes: Data())]))
    }

    func testRejectBadMetadataEncryptionUnsupportedMethodsAndBounds() throws {
        let wav = try encoded(.wav24)
        let row = Member(name: "take.wav", bytes: wav)
        let good = try archive([row])
        let central = good.count - 22 - 46 - row.name.utf8.count
        for offset in [0, 6, 8, 14, 18, 22, 26, 28, 30, central, central + 16,
                       central + 20, central + 24, central + 28, central + 30, central + 32,
                       central + 34, central + 42, good.count - 22, good.count - 16, good.count - 8] {
            var bad = good
            bad[offset] ^= 1
            XCTAssertThrowsError(try StemArchiveReader(url: stage(bad)), "Accepted bad ZIP field at \(offset)")
        }
        XCTAssertThrowsError(try StemArchiveReader(url: stage(good.dropLast())))
        XCTAssertThrowsError(try StemArchiveReader(url: stage(Data(repeating: 0, count: 130_000))))
        XCTAssertThrowsError(try open([Member(name: "take.wav", bytes: wav, flags: 1)])) {
            XCTAssertTrue($0.localizedDescription.contains("encrypted"))
        }
        XCTAssertThrowsError(try open([Member(name: "take.wav", bytes: wav, method: 12)])) {
            XCTAssertTrue($0.localizedDescription.contains("Deflate"))
        }
        XCTAssertThrowsError(try open([Member(name: "take.wav", bytes: wav, method: 8, declared: (1 << 30) + 1)]))
        XCTAssertThrowsError(try open(Array(repeating: Member(name: "ignored", bytes: Data()), count: 513)))
        XCTAssertThrowsError(try open([Member(name: String(repeating: "x", count: 1023) + ".wav", bytes: wav)]))
        let signed = try archive([Member(name: "take.wav", bytes: wav, method: 8, flags: 8)])
        var brokenDescriptor = signed
        brokenDescriptor[signed.count - 22 - 46 - row.name.utf8.count - 1] ^= 0x7f
        XCTAssertThrowsError(try StemArchiveReader(url: stage(brokenDescriptor)))
        var badWide = try archive([row], wide: true)
        let range = (badWide.count - 34)..<(badWide.count - 26)
        badWide.replaceSubrange(range, with: Data(repeating: 0xff, count: 8))
        XCTAssertThrowsError(try StemArchiveReader(url: stage(badWide)))
    }

    func testMixedUnsupportedEntriesLeaveUsableAudioSelectable() throws {
        let wav = try encoded(.wav32)
        let reader = try open([
            Member(name: "readme.md", bytes: Data()),
            Member(name: "empty.wav", bytes: Data()),
            Member(name: "encrypted.wav", bytes: wav, flags: 1),
            Member(name: "selected.wav", bytes: wav),
            Member(name: "method.wav", bytes: wav, method: 14),
            Member(name: "oversized.wav", bytes: wav, method: 8, declared: (1 << 30) + 1),
            Member(name: "__MACOSX/._header.wav", bytes: wav)
        ])
        XCTAssertEqual(reader.skipped, 6)
        XCTAssertEqual(reader.skippedAudio, 4)
        XCTAssertEqual(reader.entries.map(\.id), [3])
        let file = try reader.extract(reader.entries[0])
        XCTAssertEqual(try Data(contentsOf: file.url), wav)
    }

    func testChecksumTruncatedDeflateTrailingDataAndDecompressionLimits() throws {
        let wav = try encoded(.wav32, frames: 65_536)
        let packed = try wav.deflated()
        for member in [
            Member(name: "x.wav", bytes: wav, malformedCRC: true),
            Member(name: "x.wav", bytes: wav, method: 8, malformedCRC: true),
            Member(name: "x.wav", bytes: wav, method: 8, packed: packed.dropLast(3)),
            Member(name: "x.wav", bytes: wav, method: 8, packed: packed + Data([1, 2])),
            Member(name: "x.wav", bytes: wav, method: 8, packed: Data(repeating: 0, count: 4096)),
            Member(name: "x.wav", bytes: wav, method: 8, declared: 8),
            Member(name: "x.wav", bytes: wav, method: 8, declared: wav.count + 1)
        ] {
            let reader = try open([member])
            XCTAssertThrowsError(try reader.extract(reader.entries[0]))
        }
        let original = try stage(archive([Member(name: "stale.wav", bytes: wav)]))
        let stale = try StemArchiveReader(url: original)
        let handle = try FileHandle(forWritingTo: original)
        try handle.truncate(atOffset: 12)
        try handle.close()
        XCTAssertThrowsError(try stale.extract(stale.entries[0]))
    }

    func testCancellationDuringDeflateAndUnchangedRetry() async throws {
        let data = try encoded(.wav32, frames: 61_440)
        let reader = try open([Member(name: "take.wav", bytes: data, method: 8)])
        let task = Task.detached {
            try reader.extract(reader.entries[0]) { fraction in
                if fraction > 0 && fraction < 1 { withUnsafeCurrentTask { $0?.cancel() } }
            }
        }
        do {
            _ = try await task.value
            XCTFail("Expected a cancelled extraction")
        } catch is CancellationError { }
        let file = try reader.extract(reader.entries[0])
        XCTAssertEqual(try Data(contentsOf: file.url), data)
        let cancelled = Task.detached {
            withUnsafeCurrentTask { $0?.cancel() }
            return try StemArchiveReader(url: file.url)
        }
        do {
            _ = try await cancelled.value
            XCTFail("Expected cancellation before opening a ZIP")
        } catch is CancellationError { }
    }
}
