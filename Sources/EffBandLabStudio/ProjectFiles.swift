import CoreTransferable
import Foundation
import UniformTypeIdentifiers

/// SwiftUI sends a staged file URL so the system need not create another
/// in-memory copy of a large music project.
final class ProjectFile: Transferable, Sendable {
    static let type = UTType(exportedAs: "com.effbandlab.project", conformingTo: .data)
    static var transferRepresentation: some TransferRepresentation {
        // The system builds its file wrapper before it applies the save panel's
        // default name. Give the transfer its own nonempty leaf name.
        FileRepresentation(exportedContentType: type) { item in SentTransferredFile(item.url) }
            .suggestedFileName { $0.url.lastPathComponent }
    }

    let url: URL
    let name: String
    private let folder: URL

    init(_ backup: ProjectBackup) throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("EBL-\(UUID().uuidString)", isDirectory: true)
        let stem = ProjectArchive.clean(backup.name, fallback: "Project", limit: 192)
            .components(separatedBy: CharacterSet(charactersIn: "/\\:*?\"<>|")).joined(separator: "_")
            .trimmingCharacters(in: NamedPreset.whitespace.union(CharacterSet(charactersIn: ".")))
        name = stem.isEmpty ? "Project" : stem
        url = folder.appendingPathComponent(name + ".eblproj")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        do { try ProjectArchive.write(backup, to: url) }
        catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }

    deinit { try? FileManager.default.removeItem(at: folder) }
}

struct LocalSnapshot: Identifiable, Equatable, Sendable {
    let id: Int64
    let date: Date
    let bytes: Int64
    fileprivate let url: URL
}

/// One serialized store per app. No files are created until an explicit
/// "Save snapshot" command. The last good generation survives a failed write.
actor ProjectFiles {
    static let shared = ProjectFiles()
    private let root: URL?
    private let manager = FileManager.default

    init(directory: URL? = nil) {
        root = directory ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("EffBandLab", isDirectory: true)
            .appendingPathComponent("ProjectSnapshots", isDirectory: true)
    }

    func stage(_ project: ProjectBackup) throws -> ProjectFile { try ProjectFile(project) }

    func read(_ url: URL) throws -> ProjectBackup { try ProjectArchive.read(url) }

    func read(_ row: LocalSnapshot) throws -> ProjectBackup {
        guard try list().contains(row) else { throw changed }
        return try ProjectArchive.read(row.url)
    }

    private let changed = StudioError("The local snapshots changed in another window. Review the updated list and try again.")

    private func directory() throws -> URL {
        guard let root, root.isFileURL else { throw StudioError("Local storage isn’t available. Save a backup to Files instead.") }
        return root
    }

    private func records() throws -> [LocalSnapshot] {
        let dir = try directory()
        guard manager.fileExists(atPath: dir.path) else { return [] }
        let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey]
        let files = try manager.contentsOfDirectory(at: dir, includingPropertiesForKeys: Array(keys))
        return try files.compactMap { url -> LocalSnapshot? in
            let stem = url.deletingPathExtension().lastPathComponent
            guard let n = Int64(stem), n >= 1, "\(n).eblproj" == url.lastPathComponent else { return nil }
            let values = try url.resourceValues(forKeys: keys)
            guard values.isRegularFile == true, values.isSymbolicLink != true else { return nil }
            return LocalSnapshot(id: n, date: values.contentModificationDate ?? .distantPast,
                                 bytes: Int64(values.fileSize ?? 0), url: url)
        }.sorted { $0.id > $1.id }
    }

    func list() throws -> [LocalSnapshot] { Array(try records().prefix(2)) }

    func save(_ project: ProjectBackup, replacing displayed: [LocalSnapshot]) throws -> [LocalSnapshot] {
        var dir = try directory()
        let old = try records()
        guard old.prefix(2).elementsEqual(displayed) else { throw changed }
        let latest = old.first?.id ?? 0
        guard latest < Int64.max else { throw StudioError("Clear old snapshots or save to Files instead.") }
        try manager.createDirectory(at: dir, withIntermediateDirectories: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try dir.setResourceValues(flags)
        let staged = dir.appendingPathComponent(".staging-\(UUID().uuidString)")
        let destination = dir.appendingPathComponent("\(latest + 1).eblproj")
        try ProjectArchive.write(project, to: staged)
        defer { try? manager.removeItem(at: staged) }
        try Task.checkCancellation()
        // Rename only after FileHandle.synchronize and close succeed. Never
        // overwrite a file or discard the prior snapshot to make room.
        try manager.moveItem(at: staged, to: destination)
        do {
            for obsolete in old.dropFirst() { try manager.removeItem(at: obsolete.url) }
        } catch {
            throw StudioError("Your snapshot was saved, but an older copy couldn’t be removed. Use Clear snapshots to remove all local copies.")
        }
        return try list()
    }

    func clear(_ displayed: [LocalSnapshot]) throws {
        let existing = try records()
        guard existing.prefix(2).elementsEqual(displayed) else { throw changed }
        try Task.checkCancellation()
        for row in existing.reversed() { try manager.removeItem(at: row.url) }
    }
}
