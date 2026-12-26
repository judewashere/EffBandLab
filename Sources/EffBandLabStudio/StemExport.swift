import CoreTransferable
import Foundation
import UniformTypeIdentifiers

struct StemRequest: Equatable, Sendable {
    enum Mode: String, CaseIterable, Sendable {
        case dry = "Dry", processed = "Processed", both = "Both"
        var variants: [Mode] { self == .both ? [.dry, .processed] : [self] }
    }

    var selected: Set<UInt64>
    var mode: Mode
    init(_ project: Arrangement, mode: Mode = .dry) {
        selected = Set(project.layers.filter(project.audible).map(\.id))
        self.mode = mode
    }
    var fileCount: Int { selected.count * mode.variants.count }
    func size(frames: Int) -> String {
        let bytes = Int64(fileCount) * (Int64(frames) * 8 + 256)
        return ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

/// A private, short-lived ZIP on disk. SwiftUI transfers its URL to the
/// destination chosen by the user. No full-project Data object is required.
final class StemFile: Transferable, Sendable {
    let name: String
    let url: URL
    private let directory: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .zip) { item in SentTransferredFile(item.url) }
            .suggestedFileName { $0.url.lastPathComponent }
    }

    init(_ project: Arrangement, title: String, request: StemRequest,
         progress: @escaping @Sendable (Double) -> Void) throws {
        try Task.checkCancellation()
        try project.validate()
        guard !request.selected.isEmpty, request.selected.isSubset(of: Set(project.layers.map(\.id))) else {
            throw StudioError("Choose at least one layer from the current mix.")
        }
        guard project.rate.rounded() == project.rate else {
            throw StudioError("WAV stems need a whole-number project sample rate.")
        }
        let manager = FileManager.default
        directory = manager.temporaryDirectory.appendingPathComponent("EBL-\(UUID().uuidString)", isDirectory: true)
        name = Self.clean(title, fallback: "Project") + " - Stems"
        url = directory.appendingPathComponent(name + ".zip")
        try manager.createDirectory(at: directory, withIntermediateDirectories: false)
        do {
            try Data().write(to: url, options: .withoutOverwriting)
            let file = try FileHandle(forWritingTo: url)
            defer { try? file.close() }
            var archive = StemArchive(file: file)
            for mode in request.mode.variants {
                for (index, layer) in project.layers.enumerated() where request.selected.contains(layer.id) {
                    try Task.checkCancellation()
                    let title = Self.clean(layer.title, fallback: "Layer")
                    let filename = String(format: "%02d", index + 1) + " - " + title + " - " + mode.rawValue + ".wav"
                    let number = archive.count
                    try archive.add(layer, filename: filename, frames: project.frames, processed: mode == .processed) {
                        progress((Double(number) + $0) / Double(request.fileCount))
                    }
                }
            }
            try Task.checkCancellation()
            try archive.finish()
            try file.synchronize()
            try file.close()
            try Task.checkCancellation()
        } catch {
            try? manager.removeItem(at: directory)
            if (error as? CocoaError)?.code == .fileWriteOutOfSpace || (error as? POSIXError)?.code == .ENOSPC {
                throw StudioError("There isn't room for \(request.size(frames: project.frames)) of stems. Free storage or export fewer layers.")
            }
            throw error
        }
    }

    deinit { try? FileManager.default.removeItem(at: directory) }

    private static func clean(_ title: String, fallback: String) -> String {
        let stem = ProjectArchive.clean(title, fallback: fallback, limit: 128)
            .components(separatedBy: CharacterSet(charactersIn: "/\\:*?\"<>|")).joined(separator: "_")
            .trimmingCharacters(in: NamedPreset.whitespace.union(CharacterSet(charactersIn: ".")))
        return stem.isEmpty ? fallback : stem
    }
}

extension StudioWorker {
    func stageStems(_ project: Arrangement, title: String, request: StemRequest,
                    progress: @escaping @Sendable (Double) -> Void) throws -> StemFile {
        try StemFile(project, title: title, request: request, progress: progress)
    }
}

private extension Data {
    mutating func word(_ value: Int) {
        Swift.withUnsafeBytes(of: UInt16(value).littleEndian) { append(contentsOf: $0) }
    }
    mutating func dword(_ value: Int) {
        Swift.withUnsafeBytes(of: UInt32(value).littleEndian) { append(contentsOf: $0) }
    }
    mutating func qword(_ value: Int) {
        Swift.withUnsafeBytes(of: UInt64(value).littleEndian) { append(contentsOf: $0) }
    }
}

/// Stored ZIP entries with UTF-8 names and checksummed little-endian WAVs.
/// Each WAV is below 4 GiB by the PCM limit. Only offsets in a large archive
/// can exceed 32 bits. Such entries and the directory use ZIP64 offsets.
struct StemArchive {
    let file: FileHandle
    private(set) var count = 0
    private var directory = Data()
    private static let sentinel = Int(UInt32.max)

    init(file: FileHandle) { self.file = file }

    mutating func add(_ input: StudioLayer, filename: String, frames: Int, processed: Bool,
                      progress: @escaping @Sendable (Double) -> Void) throws {
        var layer = input
        layer.muted = false
        layer.solo = false
        let rate = layer.audio.rate
        let processedShare = processed ? 0.66 : 0
        let audio = processed ? try [layer].summed(rate: rate, frames: frames, inserts: true) {
            progress(processedShare * $0)
        } : layer.audio
        let source = try SamplePlanes(audio)
        let offset = processed ? 0 : layer.offset
        let size = frames * 8 + 58
        let name = Data(filename.utf8)
        let position = try file.offset()
        let wide = position >= UInt64(Self.sentinel)

        var common = Data()
        common.word(wide ? 45 : 20) // version needed
        common.word(0x0800)         // UTF-8, explicit sizes, no descriptor
        common.word(0)              // stored
        common.word(0)
        common.word(0x0021)         // 1980-01-01
        common.dword(0)             // fill CRC after one streaming pass
        common.dword(size)
        common.dword(size)
        common.word(name.count)
        var local = Data()
        local.dword(0x04034b50)
        local.append(common)
        local.word(0)
        local.append(name)
        try file.write(contentsOf: local)

        let header = Self.wavHeader(frames: frames, rate: Int(rate))
        try file.write(contentsOf: header)
        var checksum = ProjectArchive.crc(header)
        let reporter = ExportProgress(progress)
        let chunk = 32_768
        for cursor in stride(from: 0, to: frames, by: chunk) {
            try Task.checkCancellation()
            let n = min(chunk, frames - cursor)
            // Zero padding is explicit on both sides of a dry source. A
            // processed layer already includes the mixer's exact boundaries.
            var data = Data(count: n * 8)
            let lo = max(cursor, offset)
            let hi = min(cursor + n, offset + audio.frames)
            if lo < hi {
                data.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) in
                    let interleaved = bytes.bindMemory(to: Float.self)
                    for i in lo..<hi {
                        let at = (i - cursor) * 2
                        interleaved[at] = source.left[i - offset]
                        interleaved[at + 1] = source.right[i - offset]
                    }
                }
            }
            checksum = ProjectArchive.crc(data, initial: checksum)
            try file.write(contentsOf: data)
            reporter.update(processedShare + (1 - processedShare) * Double(cursor + n) / Double(frames))
        }

        var crc = Data()
        crc.dword(Int(checksum))
        let end = try file.offset()
        try file.seek(toOffset: position + 14)
        try file.write(contentsOf: crc)
        try file.seek(toOffset: end)
        common.replaceSubrange(10..<14, with: crc)

        directory.dword(0x02014b50)
        directory.word(wide ? 45 : 20)
        directory.append(common)
        directory.word(wide ? 12 : 0)
        directory.word(0) // comment
        directory.word(0) // disk
        directory.word(0) // internal attributes
        directory.dword(0)
        directory.dword(wide ? Self.sentinel : Int(position))
        directory.append(name)
        if wide {
            directory.word(0x0001)
            directory.word(8)
            directory.qword(Int(position))
        }
        count += 1
    }

    func finish() throws {
        let at = Int(try file.offset())
        try file.write(contentsOf: directory)
        var footer = Data()
        if at >= Self.sentinel {
            footer.dword(0x06064b50)
            footer.qword(44)
            footer.word(45)
            footer.word(45)
            footer.dword(0)
            footer.dword(0)
            footer.qword(count)
            footer.qword(count)
            footer.qword(directory.count)
            footer.qword(at)
            footer.dword(0x07064b50)
            footer.dword(0)
            footer.qword(at + directory.count)
            footer.dword(1)
        }
        footer.dword(0x06054b50)
        footer.dword(0)
        footer.word(count)
        footer.word(count)
        footer.dword(directory.count)
        footer.dword(min(at, Self.sentinel))
        footer.word(0)
        try file.write(contentsOf: footer)
    }

    private static func wavHeader(frames: Int, rate: Int) -> Data {
        var bytes = Data("RIFF".utf8)
        bytes.dword(frames * 8 + 50)
        bytes.append(contentsOf: "WAVEfmt ".utf8)
        bytes.dword(18)
        bytes.word(3) // IEEE 754 float
        bytes.word(2)
        bytes.dword(rate)
        bytes.dword(rate * 8)
        bytes.word(8)
        bytes.word(32)
        bytes.word(0)
        bytes.append(contentsOf: "fact".utf8)
        bytes.dword(4)
        bytes.dword(frames)
        bytes.append(contentsOf: "data".utf8)
        bytes.dword(frames * 8)
        return bytes
    }
}
