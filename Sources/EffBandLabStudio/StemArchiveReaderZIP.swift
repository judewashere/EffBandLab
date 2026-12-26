import CoreFoundation
import Foundation

// All callers validate the enclosing fixed-size record before reading its
// fields. ZIP64 values are bounded before conversion or arithmetic.
private extension Data {
    func zip16(_ offset: Int) -> Int {
        withUnsafeBytes { Int(UInt16(littleEndian: $0.loadUnaligned(fromByteOffset: offset, as: UInt16.self))) }
    }

    func zip32(_ offset: Int) -> Int {
        withUnsafeBytes { Int(UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: offset, as: UInt32.self))) }
    }

    func zip64(_ offset: Int) throws -> Int {
        let n = withUnsafeBytes { UInt64(littleEndian: $0.loadUnaligned(fromByteOffset: offset, as: UInt64.self)) }
        guard n <= UInt64(StemArchiveReader.sizeLimit) else { throw StemArchiveReader.oversized }
        return Int(n)
    }
}

extension StemArchiveReader {
    private static let marker = Int(UInt32.max)
    private static let split = StudioError("Multi-volume ZIP files aren’t supported. Choose one complete archive.")
    private static let extensions: Set<String> = ["wav", "wave", "aif", "aiff", "aifc", "mp3", "m4a", "flac"]

    private struct Central {
        let id: Int
        let flags: Int
        let method: Int
        let crc: Int
        let name: Data
        let display: String?
        let attributes: Int
        let sizes: Sizes
    }

    private struct Sizes {
        var plain: Int
        var packed: Int
        var offset: Int
        var disk: Int
        let wide: Bool

        init(_ data: Data, start: Int, extra: Range<Int>, local: Bool) throws {
            let base = start + (local ? 18 : 20)
            packed = data.zip32(base)
            plain = data.zip32(base + 4)
            offset = local ? 0 : data.zip32(start + 42)
            disk = local ? 0 : data.zip16(start + 34)
            wide = plain == marker || packed == marker
            guard wide || offset == marker || disk == 0xffff else {
                guard disk == 0 else { throw split }
                return
            }

            // Extra field 0x0001 contains only the fields whose standard
            // slots have sentinel values, in this order (including offsets).
            var at = extra.lowerBound
            while at + 4 <= extra.upperBound {
                let tag = data.zip16(at), length = data.zip16(at + 2)
                at += 4
                let end = at + length
                guard end <= extra.upperBound else { throw damaged }
                if tag == 1 {
                    func next64() throws -> Int {
                        guard at + 8 <= end else { throw damaged }
                        defer { at += 8 }
                        return try data.zip64(at)
                    }
                    if plain == marker { plain = try next64() }
                    if packed == marker { packed = try next64() }
                    if offset == marker { offset = try next64() }
                    if disk == 0xffff {
                        guard at + 4 <= end else { throw damaged }
                        disk = data.zip32(at)
                    }
                    guard disk == 0 else { throw split }
                    return
                }
                at = end
            }
            throw damaged
        }
    }

    /// Search the bounded ZIP comment window, then read the central
    /// directory at its declared offset. Never scan compressed payloads.
    private static func directoryRange(_ input: StemArchiveInput) throws -> (offset: Int, size: Int, count: Int) {
        let n = min(input.length, 65_535 + 22)
        let tail = try input.read(input.length - n, n)
        guard let at = stride(from: n - 22, through: 0, by: -1).first(where: {
            tail.zip32($0) == 0x06054b50 && $0 + 22 + tail.zip16($0 + 20) == n
        }) else { throw damaged }
        guard tail.zip32(at + 4) == 0, tail.zip16(at + 8) == tail.zip16(at + 10) else { throw split }
        var count = tail.zip16(at + 10)
        var size = tail.zip32(at + 12)
        var offset = tail.zip32(at + 16)
        var end = input.length - n + at

        if count == 0xffff || size == marker || offset == marker || end != offset + size {
            let locator = try input.read(end - 20, 20)
            guard locator.zip32(0) == 0x07064b50 else { throw damaged }
            guard locator.zip32(4) == 0, locator.zip32(16) == 1 else { throw split }
            let start = try locator.zip64(8)
            let info = try input.read(start, 56)
            let extent = try info.zip64(4)
            guard info.zip32(0) == 0x06064b50, extent >= 44, start + 12 + extent == end - 20 else { throw damaged }
            guard info.zip32(16) == 0, info.zip32(20) == 0, try info.zip64(24) == info.zip64(32) else { throw split }
            let count64 = try info.zip64(32), size64 = try info.zip64(40), offset64 = try info.zip64(48)
            guard count == 0xffff || count == count64, size == marker || size == size64,
                  offset == marker || offset == offset64 else { throw damaged }
            (count, size, offset, end) = (count64, size64, offset64, start)
        }
        guard count <= 512, size <= 2 << 20 else { throw oversized }
        guard size >= count * 46, offset + size == end else { throw damaged }
        return (offset, size, count)
    }

    static func directory(_ input: StemArchiveInput) throws -> (entries: [Entry], skipped: Int, skippedAudio: Int) {
        let info = try directoryRange(input)
        let list = try input.read(info.offset, info.size)
        var records: [Central] = []
        var index = 0
        for id in 0..<info.count {
            try Task.checkCancellation()
            guard index + 46 <= info.size, list.zip32(index) == 0x02014b50 else { throw damaged }
            let start = index + 46
            let extra = start + list.zip16(index + 28)
            let end = extra + list.zip16(index + 30)
            let next = end + list.zip16(index + 32)
            guard next <= info.size, extra > start else { throw damaged }
            guard extra - start <= 1024 else { throw StudioError("A file name in this ZIP is too long.") }
            let sizes = try Sizes(list, start: index, extra: extra..<end, local: false)
            let raw = list.subdata(in: start..<extra), flags = list.zip16(index + 8)
            records.append(Central(id: id, flags: flags, method: list.zip16(index + 10),
                                   crc: list.zip32(index + 16), name: raw,
                                   display: displayName(raw, flags: flags, directory: list, extra: extra..<end),
                                   attributes: list.zip32(index + 38), sizes: sizes))
            index = next
        }
        guard index == info.size else { throw damaged }

        // Directory order need not match physical order. A payload must fit
        // strictly inside its own slot, before the next local header or index.
        let archive = UUID()
        var entries: [Entry] = []
        var audioCount = 0
        var unavailable: StudioError?
        var remaining = sizeLimit
        records.sort { $0.sizes.offset < $1.sizes.offset }
        for (i, item) in records.enumerated() {
            try Task.checkCancellation()
            let limit = i + 1 < records.count ? records[i + 1].sizes.offset : info.offset
            let sizes = item.sizes
            guard sizes.offset + 30 + item.name.count + sizes.packed <= limit, limit <= info.offset else { throw damaged }
            guard let (name, filename, suffix) = audioName(item) else { continue }
            audioCount += 1
            guard item.flags & 0x2041 == 0, item.method != 99 else {
                unavailable = StudioError("This ZIP contains encrypted stems. Choose a copy without password protection.")
                continue
            }
            guard (item.method == 0 || item.method == 8), item.flags & ~0x080e == 0 else {
                unavailable = StudioError("Choose a ZIP using Stored or Deflate compression for its stems.")
                continue
            }
            guard sizes.plain <= stemLimit, sizes.packed <= stemLimit + (16 << 20) else {
                unavailable = oversized
                continue
            }
            guard sizes.plain > 0 else {
                unavailable = StudioError("The audio files in this ZIP are empty. Choose another copy.")
                continue
            }
            guard sizes.plain <= remaining else { throw oversized }
            guard sizes.packed > 0, item.method != 0 || sizes.plain == sizes.packed else { throw damaged }
            remaining -= sizes.plain
            let position = try localHeader(input, member: item, limit: limit)
            entries.append(Entry(id: item.id, name: name, filename: filename, size: sizes.plain,
                                 archive: archive, suffix: suffix, position: position,
                                 packed: sizes.packed, method: item.method, crc: UInt32(item.crc)))
        }
        if entries.isEmpty, let unavailable { throw unavailable }
        return (entries.sorted { $0.id < $1.id }, records.count - entries.count, audioCount - entries.count)
    }

    private static func displayName(_ raw: Data, flags: Int, directory: Data, extra: Range<Int>) -> String? {
        if flags & 0x800 != 0 { return String(data: raw, encoding: .utf8) }
        // Info-ZIP Unicode Path v1 overrides a legacy filename only when its
        // checksum matches those exact original bytes.
        var at = extra.lowerBound
        while at + 4 <= extra.upperBound {
            let tag = directory.zip16(at), length = directory.zip16(at + 2)
            at += 4
            guard at + length <= extra.upperBound else { break }
            if tag == 0x7075, (6...1029).contains(length), directory[at] == 1,
               directory.zip32(at + 1) == Int(ProjectArchive.crc(raw)),
               let name = String(data: directory[(at + 5)..<(at + length)], encoding: .utf8) {
                return name
            }
            at += length
        }
        // Most modern archives use UTF-8 even without bit 11. ZIP's original
        // unmarked character set was DOS Latin US (code page 437).
        if let name = String(data: raw, encoding: .utf8) { return name }
        let dos = CFStringEncoding(CFStringEncodings.dosLatinUS.rawValue)
        return String(data: raw, encoding: String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(dos)))
    }

    private static func audioName(_ item: Central) -> (String, String, String)? {
        let kind = (item.attributes >> 16) & 0xf000
        // Skip links, directories, devices, AppleDouble junk and hidden files.
        guard (kind == 0 || kind == 0x8000), item.attributes & 0x410 == 0,
              let name = item.display, !name.utf8.contains(58),
              !name.unicodeScalars.contains(where: { $0.properties.generalCategory == .control ||
                  $0.properties.generalCategory == .lineSeparator || $0.properties.generalCategory == .paragraphSeparator ||
                  (0x202a...0x202e).contains($0.value) || (0x2066...0x2069).contains($0.value) })
        else { return nil }
        let parts = name.utf8.split(omittingEmptySubsequences: false, whereSeparator: { $0 == 47 || $0 == 92 })
            .map { String(decoding: $0, as: UTF8.self) }.filter { $0 != "." }
        guard let leaf = parts.last, parts.allSatisfy({
            !$0.isEmpty && $0.utf8.first != 46 && $0.lowercased() != "__macosx"
        }), let dot = leaf.lastIndex(of: ".") else { return nil }
        let suffix = leaf[leaf.index(after: dot)...].lowercased()
        guard extensions.contains(suffix) else { return nil }
        return (parts.joined(separator: "/"), leaf, suffix)
    }

    private static func localHeader(_ input: StemArchiveInput, member item: Central, limit: Int) throws -> Int {
        let sizes = item.sizes
        let fixed = try input.read(sizes.offset, 30)
        let nameLength = fixed.zip16(26), extraLength = fixed.zip16(28)
        let position = sizes.offset + 30 + nameLength + extraLength
        let end = position + sizes.packed
        guard fixed.zip32(0) == 0x04034b50, fixed.zip16(6) == item.flags, fixed.zip16(8) == item.method,
              nameLength == item.name.count, end <= limit else { throw damaged }
        let more = try input.read(sizes.offset + 30, nameLength + extraLength)
        guard more.prefix(nameLength) == item.name else { throw damaged }
        var header = fixed
        header.append(more)
        let local = try Sizes(header, start: 0, extra: (30 + nameLength)..<header.count, local: true)
        let crc = fixed.zip32(14), descriptor = item.flags & 8 != 0
        guard crc == item.crc || descriptor && crc == 0,
              local.plain == sizes.plain || descriptor && local.plain == 0,
              local.packed == sizes.packed || descriptor && local.packed == 0 else { throw damaged }
        if descriptor {
            let wide = sizes.wide || local.wide
            let width = wide ? 20 : 12
            let trailer = try input.read(end, min(limit - end, width + 4))
            // The optional signature can also be the CRC of an unsigned descriptor.
            func matches(_ at: Int) -> Bool {
                guard trailer.count >= at + width, trailer.zip32(at) == item.crc else { return false }
                if wide {
                    // Both accepted stem sizes fit below 4 GiB. Compare each
                    // half to allow an unsigned CRC equal to the signature.
                    return trailer.zip32(at + 4) == sizes.packed && trailer.zip32(at + 8) == 0 &&
                           trailer.zip32(at + 12) == sizes.plain && trailer.zip32(at + 16) == 0
                }
                return trailer.zip32(at + 4) == sizes.packed && trailer.zip32(at + 8) == sizes.plain
            }
            guard matches(0) || (trailer.count >= 4 && trailer.zip32(0) == 0x08074b50 && matches(4)) else {
                throw damaged
            }
        }
        return position
    }
}
