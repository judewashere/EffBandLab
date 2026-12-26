import Darwin
import Foundation
import zlib

/// Hold the selected file open while the user chooses stems. No payload is
/// expanded during listing. Entries belong to this particular reader only.
final class StemArchiveReader: Sendable {
    struct Entry: Identifiable, Hashable, Sendable {
        let id: Int
        let name: String
        let filename: String
        let size: Int
        let archive: UUID
        let suffix: String
        let position: Int
        let packed: Int
        let method: Int
        let crc: UInt32
    }

    let entries: [Entry]
    /// Includes folders, hidden metadata and unrelated files in the ZIP.
    let skipped: Int
    /// Recognized audio members unavailable because of compression,
    /// encryption, an empty file or the per-stem size limit.
    let skippedAudio: Int
    private let input: StemArchiveInput
    static let sizeLimit = 16 << 30
    static let stemLimit = 1 << 30
    static let damaged = StudioError("This ZIP is incomplete or damaged. Download a complete copy and try again.")
    static let oversized = StudioError("Choose a smaller ZIP. The limits are 16 GB per archive, 1 GB per audio file and 512 entries.")

    init(url: URL) throws {
        try Task.checkCancellation()
        let source = try StemArchiveInput(url)
        let listing = try Self.directory(source)
        try source.verify()
        guard !listing.entries.isEmpty else {
            throw StudioError("No supported stems found. Choose a ZIP containing WAV, M4A, MP3, AIFF or FLAC files.")
        }
        self.input = source
        entries = listing.entries
        skipped = listing.skipped
        skippedAudio = listing.skippedAudio
    }

    /// The only path component derived from the member is a fixed, validated
    /// format suffix. Neither folders nor basenames from ZIP become disk paths.
    final class File: Sendable {
        let url: URL
        private let directory: URL

        fileprivate init(suffix: String) throws {
            let root = FileManager.default.temporaryDirectory
                .appendingPathComponent("EffBandLab-stem-" + UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false,
                                                    attributes: [.posixPermissions: 0o700])
            directory = root
            url = root.appendingPathComponent(UUID().uuidString).appendingPathExtension(suffix)
        }

        deinit { try? FileManager.default.removeItem(at: directory) }

        func read() throws -> (audio: StereoPCM, channels: Int) {
            try Task.checkCancellation()
            return try withExtendedLifetime(self) { try StereoPCM.read(url) }
        }
    }

    func extract(_ entry: Entry, progress: @Sendable (Double) -> Void = { _ in }) throws -> File {
        try Task.checkCancellation()
        guard entries.contains(entry) else { throw StudioError("Please select a stem from this ZIP.") }
        try input.verify()
        progress(0)
        let file = try File(suffix: entry.suffix)
        let fd = Darwin.open(file.url.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw StudioError("Couldn’t create temporary storage for this stem.") }
        let output = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        var closed = false
        defer { if !closed { try? output.close() } }
        var written = 0, nextReport = 0
        var checksum: UInt32 = 0
        var prefix = Data()
        try unpack(entry) { chunk in
            try Task.checkCancellation()
            guard chunk.count <= entry.size - written else { throw Self.damaged }
            if prefix.count < 12 { prefix.append(chunk.prefix(12 - prefix.count)) }
            checksum = ProjectArchive.crc(chunk, initial: checksum)
            try output.write(contentsOf: chunk)
            written += chunk.count
            if written >= nextReport, written < entry.size {
                progress(Double(written) / Double(entry.size))
                nextReport = written + max(1, entry.size / 200)
            }
        }
        try output.close()
        closed = true
        try Task.checkCancellation()
        try input.verify()
        guard written == entry.size, checksum == entry.crc else {
            throw StudioError("This stem failed its ZIP size or checksum check. Try another copy.")
        }
        guard Self.matchesAudio(prefix, suffix: entry.suffix) else {
            throw StudioError("The contents of this stem do not match its audio format.")
        }
        progress(1)
        try Task.checkCancellation()
        return file
    }

    private static func matchesAudio(_ data: Data, suffix: String) -> Bool {
        guard data.count >= 12 else { return false }
        let kind = String(decoding: data.prefix(4), as: UTF8.self)
        let format = String(decoding: data[8..<12], as: UTF8.self)
        switch suffix {
        case "wav", "wave": return ["RIFF", "RF64", "BW64", "RIFX"].contains(kind) && format == "WAVE"
        case "aif", "aiff", "aifc": return kind == "FORM" && (format == "AIFF" || format == "AIFC")
        case "m4a": return ["ftyp", "free", "wide", "skip", "mdat", "moov"].contains(String(decoding: data[4..<8], as: UTF8.self))
        case "flac": return kind == "fLaC"
        case "mp3": return kind.hasPrefix("ID3") || (data[0] == 0xff && data[1] & 0xe0 == 0xe0)
        default: return false
        }
    }

    private func unpack(_ entry: Entry, emit: (Data) throws -> Void) throws {
        let block = 65_536
        var position = entry.position
        let end = position + entry.packed
        if entry.method == 0 {
            while position < end {
                let bytes = try input.read(position, min(block, end - position))
                try emit(bytes)
                position += bytes.count
            }
            return
        }
        // ZIP stores raw RFC 1951 DEFLATE with no zlib wrapper. Keep the
        // stream address stable and both borrowed pointers inside their scopes.
        var state = z_stream()
        try withUnsafeMutablePointer(to: &state) { stream in
            guard inflateInit2_(stream, -MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
                throw StudioError("Couldn’t start the ZIP decompressor.")
            }
            defer { inflateEnd(stream) }
            var buffer = Data(count: block)
            var finished = false
            while !finished {
                let bytes = try input.read(position, min(block, end - position))
                position += bytes.count
                try bytes.withUnsafeBytes { (src: UnsafeRawBufferPointer) in
                    stream.pointee.next_in = UnsafeMutablePointer(mutating: src.bindMemory(to: UInt8.self).baseAddress)
                    stream.pointee.avail_in = UInt32(bytes.count)
                    defer { stream.pointee.next_in = nil }
                    repeat {
                        try Task.checkCancellation()
                        let before = stream.pointee.avail_in
                        let status = buffer.withUnsafeMutableBytes { (out: UnsafeMutableRawBufferPointer) in
                            stream.pointee.next_out = out.bindMemory(to: UInt8.self).baseAddress
                            stream.pointee.avail_out = UInt32(block)
                            defer { stream.pointee.next_out = nil }
                            return inflate(stream, Z_NO_FLUSH)
                        }
                        let produced = block - Int(stream.pointee.avail_out)
                        guard status == Z_OK || status == Z_STREAM_END,
                              produced > 0 || stream.pointee.avail_in < before || status == Z_STREAM_END else {
                            throw Self.damaged
                        }
                        if produced > 0 { try emit(buffer.prefix(produced)) }
                        if status == Z_STREAM_END {
                            guard position == end, stream.pointee.avail_in == 0 else { throw Self.damaged }
                            finished = true
                            break
                        }
                        // If the last input filled the output buffer exactly,
                        // inflate may still have pending output or an end marker.
                    } while stream.pointee.avail_in > 0 || position == end
                }
            }
        }
    }
}

/// Reads use one regular file descriptor and positional I/O. A path replacement
/// during selection cannot redirect a later extraction to a different file.
final class StemArchiveInput: Sendable {
    private let descriptor: Int32
    private let scope: URL?
    private let seconds: Int
    private let nanos: Int
    let length: Int

    init(_ url: URL) throws {
        guard url.isFileURL, url.host?.isEmpty != false || url.host == "localhost" else {
            throw StudioError("Choose a ZIP file from local storage.")
        }
        let scoped = url.startAccessingSecurityScopedResource()
        let fd = Darwin.open(url.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
        var info = stat()
        do {
            guard fd >= 0, fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG else {
                throw StudioError("Couldn’t open the ZIP. Choose a local file from this device.")
            }
            guard info.st_size >= 22 else { throw StemArchiveReader.damaged }
            guard info.st_size <= StemArchiveReader.sizeLimit else { throw StemArchiveReader.oversized }
        } catch {
            if fd >= 0 { Darwin.close(fd) }
            if scoped { url.stopAccessingSecurityScopedResource() }
            throw error
        }
        descriptor = fd
        scope = scoped ? url : nil
        length = Int(info.st_size)
        seconds = info.st_mtimespec.tv_sec
        nanos = info.st_mtimespec.tv_nsec
    }

    deinit {
        Darwin.close(descriptor)
        scope?.stopAccessingSecurityScopedResource()
    }

    func verify() throws {
        var info = stat()
        guard fstat(descriptor, &info) == 0, info.st_size == length,
              info.st_mtimespec.tv_sec == seconds, info.st_mtimespec.tv_nsec == nanos else {
            throw StudioError("The ZIP changed while it was open. Select it again.")
        }
    }

    func read(_ offset: Int, _ count: Int) throws -> Data {
        try Task.checkCancellation()
        guard offset >= 0, count >= 0, count <= 2 << 20, offset <= length - count else {
            throw StemArchiveReader.damaged
        }
        var data = Data(count: count)
        try data.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) in
            guard let base = bytes.baseAddress else { return }
            var read = 0
            while read < count {
                let n = pread(descriptor, base.advanced(by: read), count - read, off_t(offset + read))
                if n < 0 && errno == EINTR { try Task.checkCancellation(); continue }
                guard n > 0 else { throw StemArchiveReader.damaged }
                read += n
            }
        }
        return data
    }
}
