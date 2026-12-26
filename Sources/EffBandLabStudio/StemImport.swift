import Foundation
import Observation
import os

/// Listing and decoding are separate. Even a large archive should consume
/// only a directory listing until the user selects parts and taps Import.
struct StemCatalog: Sendable {
    struct Source: Sendable {
        enum Location: Sendable {
            case local(URL)
            case compressed(StemArchiveReader.Entry)
        }
        let location: Location
        let path: String
        let filename: String
        let size: Int?

        var label: String { (filename as NSString).deletingPathExtension }

        // Pair the two versions produced by the studio without treating an
        // arbitrary BandLab channel named "Dry" as an alternate recording.
        var variant: (key: String, title: String, processed: Bool)? {
            let stem = label
            let suffix = stem.hasSuffix(" - Processed") ? " - Processed" : " - Dry"
            guard stem.hasSuffix(suffix), stem.range(of: #"^[0-9]{2} - .+"#, options: .regularExpression) != nil else {
                return nil
            }
            let prefix = String(stem.dropLast(suffix.count))
            let title = String(prefix.dropFirst(5))
            let folder = (path as NSString).deletingLastPathComponent
            return (folder + "/" + prefix, title, suffix == " - Processed")
        }
    }

    struct Part: Identifiable, Sendable {
        let id: Int
        var primary: Source
        var processed: Source?
        var title: String {
            ProjectArchive.clean(primary.variant?.title ?? primary.label, fallback: "Track \(id + 1)")
        }
        func file(processed wantsWet: Bool) -> Source { wantsWet ? processed ?? primary : primary }
    }

    let reader: StemArchiveReader?
    let title: String?
    let parts: [Part]

    init(urls: [URL]) throws {
        guard !urls.isEmpty, urls.count <= 512, urls.allSatisfy(\.isFileURL) else {
            throw StudioError("Choose local audio files or one stems ZIP.")
        }
        guard !urls.contains(where: { $0.pathExtension.lowercased() == "eblproj" }) else {
            throw StudioError("For an EffBandLab project, choose Backups and Restore project from Files.")
        }
        guard !urls.contains(where: { $0.pathExtension.lowercased() == "mid" || $0.pathExtension.lowercased() == "midi" }) else {
            throw StudioError("Render MIDI tracks to WAV or M4A audio in BandLab before importing them.")
        }
        let files: [Source]
        if let url = urls.first(where: { $0.pathExtension.lowercased() == "zip" }) {
            guard urls.count == 1 else { throw StudioError("Choose a single ZIP or select the audio files separately.") }
            let index = try StemArchiveReader(url: url)
            reader = index
            title = ProjectArchive.clean(url.deletingPathExtension().lastPathComponent, fallback: "Stems")
            files = index.entries.map {
                Source(location: .compressed($0), path: $0.name, filename: $0.filename, size: $0.size)
            }
        } else {
            reader = nil
            title = nil
            files = try urls.map { url in
                try Task.checkCancellation()
                let scope = url.startAccessingSecurityScopedResource()
                defer { if scope { url.stopAccessingSecurityScopedResource() } }
                let bytes = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize
                return Source(location: .local(url), path: url.lastPathComponent, filename: url.lastPathComponent, size: bytes)
            }
        }
        var result: [Part] = []
        var open: [String: Int] = [:]
        for file in files {
            try Task.checkCancellation()
            if let variant = file.variant {
                if let i = open[variant.key], result[i].primary.variant?.processed != variant.processed {
                    if variant.processed { result[i].processed = file }
                    else {
                        result[i].processed = result[i].primary
                        result[i].primary = file
                    }
                    open[variant.key] = nil
                    continue
                }
                open[variant.key] = result.count
            }
            result.append(Part(id: result.count, primary: file))
        }
        guard !result.isEmpty else { throw StudioError("No supported audio files were found in this selection.") }
        parts = result
    }
}

extension StudioWorker {
    func listStems(_ urls: [URL]) throws -> StemCatalog { try StemCatalog(urls: urls) }

    private func decodeStem(_ file: StemCatalog.Source, title: String, archive: StemArchiveReader?,
                            progress: @escaping @Sendable (Double) -> Void) throws -> Track {
        let decoded: (audio: StereoPCM, channels: Int)
        switch file.location {
        case .local(let url): decoded = try StereoPCM.read(url)
        case .compressed(let entry):
            guard let archive else { throw StudioError("Choose the ZIP again.") }
            let member = try archive.extract(entry, progress: progress)
            try Task.checkCancellation()
            decoded = try member.read()
        }
        try Task.checkCancellation()
        let type = (file.filename as NSString).pathExtension.uppercased()
        return try Track(decoded.audio, title: title, channels: decoded.channels, codec: type.isEmpty ? nil : type)
    }

    /// Convert to the first file's rate on a fresh project, or to the rate of
    /// the already-open session. Every stem begins at project frame zero.
    func stageImport(_ catalog: StemCatalog, selected: Set<Int>, processed: Set<Int>, existing: Arrangement,
                     progress: @escaping @Sendable (Int, Int, Double) -> Void) throws -> Arrangement {
        let parts = catalog.parts.filter { selected.contains($0.id) }
        guard !parts.isEmpty, parts.count == selected.count, parts.count + existing.layers.count <= Arrangement.limit else {
            throw StudioError("Choose one or more tracks within the eight-layer limit.")
        }
        var project = existing
        var first: UInt64?
        for (i, part) in parts.enumerated() {
            try Task.checkCancellation()
            progress(i, parts.count, 0)
            let source = part.file(processed: processed.contains(part.id))
            let name = part.title
            do {
                let previous = OSAllocatedUnfairLock(initialState: -1.0)
                let loaded = try decodeStem(source, title: name, archive: catalog.reader) { value in
                    let changed = previous.withLock { old -> Bool in
                        guard value >= old + 0.01 else { return false }
                        old = value
                        return true
                    }
                    if changed { progress(i, parts.count, 0.55 * value) }
                }
                try Task.checkCancellation()
                progress(i, parts.count, 0.7)
                if project.layers.isEmpty {
                    project = Arrangement(loaded, inserts: [])
                } else {
                    try project.append(layer(loaded, rate: project.rate))
                }
                if first == nil { first = project.active }
            } catch {
                try Task.checkCancellation()
                throw StudioError("Couldn’t add “\(name)”. \(error.localizedDescription) Your open mix is unchanged.")
            }
        }
        try Task.checkCancellation()
        if let first { project.select(first) }
        try project.validate()
        return project
    }
}

@MainActor @Observable final class StemImport: Identifiable {
    let id = UUID()
    let original: Arrangement
    var capacity: Int { Arrangement.limit - original.layers.count }
    private(set) var catalog: StemCatalog?
    private(set) var selected: Set<Int> = []
    private(set) var processed: Set<Int> = []
    private(set) var operation: String?
    private(set) var fraction: Double?
    private(set) var error: String?
    var busy: Bool { operation != nil }
    var canCommit: Bool { !busy && !selected.isEmpty && selected.count <= capacity }
    @ObservationIgnored private let worker = StudioWorker()
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var generation: UInt64 = 0

    init(existing: Arrangement) { original = existing }

    func selectDefault() {
        guard !busy, let catalog else { return }
        selected = Set(catalog.parts.prefix(capacity).map(\.id))
    }

    func deselectAll() { if !busy { selected = [] } }

    func toggle(_ id: Int) {
        guard !busy, catalog?.parts.indices.contains(id) == true else { return }
        if selected.remove(id) == nil && selected.count < capacity { selected.insert(id) }
    }

    func useProcessed(_ value: Bool, for id: Int) {
        guard !busy, let parts = catalog?.parts, parts.indices.contains(id), parts[id].processed != nil else { return }
        if value { processed.insert(id) } else { processed.remove(id) }
    }

    func report(_ issue: Error) {
        if (issue as? CocoaError)?.code != .userCancelled && !(issue is CancellationError) {
            error = issue.localizedDescription
        }
    }

    func choose(_ urls: [URL]) {
        guard !busy, !urls.isEmpty else { return }
        generation &+= 1
        let revision = generation
        operation = "Reading track list"
        fraction = nil
        error = nil
        catalog = nil
        selected = []
        processed = []
        task = Task {
            do {
                let next = try await worker.listStems(urls)
                try Task.checkCancellation()
                guard generation == revision else { return }
                catalog = next
                operation = nil
                selectDefault()
            } catch {
                guard generation == revision else { return }
                operation = nil
                report(error)
            }
        }
    }

    func commit(in studio: Studio) {
        guard canCommit, let catalog, studio.stemImport === self else { return }
        let rows = selected, variants = processed
        generation &+= 1
        let revision = generation
        operation = "Reading tracks"
        fraction = 0
        error = nil
        task = Task {
            do {
                let project = try await worker.stageImport(catalog, selected: rows, processed: variants,
                                                           existing: original) { [weak self] index, total, value in
                    Task { @MainActor in
                        guard let self, self.generation == revision, let old = self.fraction else { return }
                        let amount = 0.9 * (Double(index) + value) / Double(total)
                        if amount >= old {
                            self.fraction = amount
                            self.operation = "Reading track \(index + 1) of \(total)"
                        }
                    }
                }
                try Task.checkCancellation()
                guard generation == revision else { return }
                fraction = 0.9
                operation = "Preparing layers"
                try await studio.commitStems(project, name: catalog.title, in: self)
                operation = nil
                fraction = nil
            } catch {
                guard generation == revision else { return }
                operation = nil
                fraction = nil
                report(error)
            }
        }
    }

    func cancel() {
        generation &+= 1
        task?.cancel()
        operation = nil
        fraction = nil
    }

    func waitForIdle() async { await task?.value }
}
