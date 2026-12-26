import Foundation
import Observation

/// A backup sheet owns every pending operation and keeps the current project
/// available while a separate, fully checked candidate is reviewed.
@MainActor @Observable final class BackupSession: Identifiable {
    let id = UUID()
    let current: ProjectBackup?
    private let files: ProjectFiles
    private(set) var preview: ProjectBackup?
    private(set) var snapshots: [LocalSnapshot] = []
    private(set) var operation: String?
    private(set) var export: ProjectFile?
    private(set) var note: String?
    var saving = false
    var error: String?
    @ObservationIgnored private var task: Task<Void, Never>?

    init(current: ProjectBackup?, files: ProjectFiles) {
        self.current = current
        self.files = files
    }

    var busy: Bool { operation != nil || saving || export != nil }

    private func run(_ title: String, _ action: @escaping @MainActor (BackupSession) async throws -> Void) {
        guard !busy else { return }
        operation = title
        error = nil
        note = nil
        task = Task {
            defer { operation = nil }
            do {
                try Task.checkCancellation()
                try await action(self)
            } catch {
                if !Task.isCancelled {
                    report(error)
                    if let available = try? await files.list() { snapshots = available }
                }
            }
        }
    }

    func refresh() {
        run("Checking snapshots") { session in
            session.snapshots = try await session.files.list()
        }
    }

    func open(_ url: URL) {
        run("Checking project and audio") { session in
            let project = try await session.files.read(url)
            try Task.checkCancellation()
            session.preview = project
        }
    }

    func open(_ snapshot: LocalSnapshot) {
        run("Checking local snapshot") { session in
            let project = try await session.files.read(snapshot)
            try Task.checkCancellation()
            session.preview = project
        }
    }

    func goBack() {
        guard !busy else { return }
        preview = nil
        refresh()
    }

    func restore(in studio: Studio) {
        guard let preview else { return }
        run("Preparing restored project") { session in
            try await studio.restoreProject(preview, in: session)
        }
    }

    func saveFile() {
        guard let current else { return }
        run("Preparing project backup") { session in
            let file = try await session.files.stage(current)
            try Task.checkCancellation()
            session.export = file
            session.saving = true
        }
    }

    func exported(_ result: Result<URL, Error>?) {
        saving = false
        export = nil
        switch result {
        case let .success(url): note = "Saved \(url.lastPathComponent)"
        case let .failure(error): report(error)
        case nil: break
        }
    }

    func snapshot() {
        guard let current else { return }
        run("Saving snapshot") { session in
            session.snapshots = try await session.files.save(current, replacing: session.snapshots)
            session.note = "Saved a snapshot on this device."
        }
    }

    func clear() {
        run("Clearing snapshots") { session in
            try await session.files.clear(session.snapshots)
            session.snapshots = []
            session.note = "Local snapshots cleared."
        }
    }

    func report(_ error: Error) {
        guard !(error is CancellationError), (error as? CocoaError)?.code != .userCancelled else { return }
        let ns = error as NSError
        if (error as? CocoaError)?.code == .fileWriteOutOfSpace ||
            (ns.domain == NSPOSIXErrorDomain && ns.code == Int(ENOSPC)) {
            self.error = "There isn’t enough space for this backup. Free some storage or choose another location in Files."
        } else if (error as? CocoaError)?.code == .fileReadNoSuchFile {
            self.error = "That backup couldn’t be found. Choose another file or local snapshot."
        } else {
            self.error = error.localizedDescription
        }
    }

    func cancel() { task?.cancel() }
    func waitForIdle() async { await task?.value }
}
