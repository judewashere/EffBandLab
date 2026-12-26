import Foundation
import zlib
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// Web trims refer to the input rate. Preserve the original as well as the
/// prepared playback buffer until the user replaces that slice.
struct ProjectRegion: Sendable, Equatable {
    let audio: StereoPCM
    let channels: Int
    let start: Int
    let end: Int
    static func == (a: Self, b: Self) -> Bool {
        a.audio === b.audio && a.channels == b.channels && a.start == b.start && a.end == b.end
    }
}

struct ProjectBackup: Sendable {
    let name: String
    let arrangement: Arrangement
    let controls: Controls
    let reference: Reference?
    var bypassedMaster: [FXStage]?
    var tempo = TempoGrid().settings

    var boundedPlayback: Bool {
        reference?.audio.archivePlanes != nil ||
        arrangement.layers.contains { ($0.originalRegion?.audio ?? $0.audio).archivePlanes != nil }
    }

    var estimatedBytes: Int64 {
        var seen = Set<ObjectIdentifier>()
        func size(_ pcm: StereoPCM, _ channels: Int) -> Int64 {
            seen.insert(ObjectIdentifier(pcm)).inserted ? Int64(pcm.frames * channels * 4) : 0
        }
        var total: Int64 = 0
        for row in arrangement.layers {
            let info = row.originalRegion
            total += size(info?.audio ?? row.audio, info?.channels ?? row.asset.seed.channels)
        }
        if let reference { total += size(reference.audio, reference.channels) }
        return total
    }
}

/// EBLPROJ1 files hold a bounded, checksummed JSON table and uncompressed
/// planar float samples. All supported Apple CPUs use little-endian IEEE 754.
enum ProjectArchive {
    static let magic = Data("EBLPROJ1".utf8)
    static let manifestLimit = 524_288
    private static let block = 65_536
    private static let invalid = StudioError("This isn't a valid EffBandLab project backup. Choose a complete .eblproj file.")
    private static let damaged = StudioError("This backup is incomplete or damaged. Try another copy or an earlier snapshot.")
    private static let tooLarge = StudioError("This project exceeds the audio memory limit on this device. Try restoring it on a device with more memory.")

    private struct Source: Codable {
        let frames: Int
        let sampleRate: Double
        let channels: Int
        let crc32: UInt32
        var byteCount: Int { frames * channels * 4 }
    }

    private struct ReferenceInfo: Codable {
        let source: Int
        let name: String
    }

    private struct Slice: Hashable {
        let source, start, end: Int
    }

    private struct Layer: Codable {
        let source: Int
        let name: String
        let offset, trimStart, trimEnd: Int
        let gainDb, pan: Double
        let muted, solo: Bool
        let fx: [FXStage]
        let fxBypass: Bool
        var slice: Slice { Slice(source: source, start: trimStart, end: trimEnd) }
    }

    private struct Manifest: Codable {
        let format: String
        let version: Int
        let name: String
        let rate: Double
        let active: Int
        let dryGain: Double
        let controls: Controls
        let fxBypass: Bool
        let layers: [Layer]
        let sources: [Source]
        let reference: ReferenceInfo?
        let tempo: TempoGrid.Settings?

        // Every other field is required by Codable. Extra or duplicate keys,
        // explicit nulls and trailing commas cannot silently lose work.
        var members: Int {
            let fixed = 10 + 10 + controls.fxMembers + sources.count * 4
            let rows = layers.reduce(0) { $0 + 11 + 3 * $1.fx.count }
            return fixed + rows + (reference == nil ? 0 : 3) + (tempo == nil ? 0 : 6)
        }

        func validate() throws {
            guard format == "effbandlab.project" else { throw invalid }
            guard version == 1 || version == 2 else { throw StudioError("This backup uses an unsupported project version.") }
            guard version == 1 ? tempo == nil : tempo?.valid == true else {
                throw StudioError("The project's tempo or grid settings are invalid.")
            }
            guard validName(name), (8000...384000).contains(rate), (-20...20).contains(dryGain),
                  controls.validForPreset, (1...Arrangement.limit).contains(layers.count),
                  (1...9).contains(sources.count), layers.indices.contains(active) else { throw invalid }
            let limit = StereoPCM.frameLimit
            for source in sources {
                guard source.frames >= 1, (8000...384000).contains(source.sampleRate),
                      (1...2).contains(source.channels) else { throw invalid }
                guard source.frames <= limit else { throw tooLarge }
            }
            var seen = Set<Int>(), slices = Set<Slice>()
            var rawFrames = 0, renderedFrames = 0
            for layer in layers {
                guard sources.indices.contains(layer.source), validName(layer.name),
                      (-60...12).contains(layer.gainDb), (-1...1).contains(layer.pan),
                      layer.fx.count <= FXBus.capacity, layer.fx.allSatisfy(\.valid) else { throw invalid }
                let source = sources[layer.source]
                guard layer.offset >= 0, layer.trimStart >= 0, layer.trimStart < source.frames,
                      layer.trimEnd >= 0, layer.trimEnd < source.frames - layer.trimStart else { throw invalid }
                let remaining = source.frames - layer.trimStart - layer.trimEnd
                let length = max(1, Int((Double(remaining) * (rate / source.sampleRate)).rounded()))
                if seen.insert(layer.source).inserted { rawFrames += source.frames }
                if slices.insert(layer.slice).inserted { renderedFrames += length }
                guard rawFrames <= 2 * limit, renderedFrames <= 2 * limit,
                      layer.offset <= limit - length else { throw tooLarge }
            }
            if let reference {
                guard sources.indices.contains(reference.source), validName(reference.name) else { throw invalid }
                seen.insert(reference.source)
            }
            guard seen.count == sources.count else { throw invalid }
        }
    }

    private static func validName(_ name: String) -> Bool {
        (1...1024).contains(name.utf8.count) && !name.unicodeScalars.contains {
            [.control, .lineSeparator, .paragraphSeparator].contains($0.properties.generalCategory)
        }
    }

    static func clean(_ text: String, fallback: String, limit: Int = 1024) -> String {
        var sanitized = ""
        for scalar in text.unicodeScalars {
            sanitized.unicodeScalars.append([.control, .lineSeparator, .paragraphSeparator].contains(scalar.properties.generalCategory)
                ? " " : scalar)
        }
        var title = sanitized.trimmingCharacters(in: NamedPreset.whitespace)
        // A spaced slash can be part of a title. Strip directory components
        // from POSIX, Windows and file URL names before sharing a project.
        if title.range(of: #"^[/\\]|[/\\]$|[^\s][/\\]|[/\\][^\s]"#, options: .regularExpression) != nil {
            title = (title.components(separatedBy: CharacterSet(charactersIn: "/\\")).last ?? "")
                .trimmingCharacters(in: NamedPreset.whitespace)
        }
        var result = ""
        for value in title.unicodeScalars {
            guard result.utf8.count + value.utf8.count <= limit else { break }
            result.unicodeScalars.append(value)
        }
        result = result.trimmingCharacters(in: .whitespacesAndNewlines)
        return result.isEmpty ? fallback : result
    }

    static func crc(_ data: Data, initial: UInt32 = 0) -> UInt32 {
        data.withUnsafeBytes { bytes in
            UInt32(zlib.crc32(UInt(initial), bytes.bindMemory(to: UInt8.self).baseAddress, UInt32(bytes.count)))
        }
    }

    private static func le(_ number: UInt32) -> Data {
        withUnsafeBytes(of: number.littleEndian) { Data($0) }
    }

    private static func disabled(_ rows: [FXStage]) -> [FXStage] {
        rows.map { stage in var copy = stage; copy.bypass = true; return copy }
    }

    /// One pass over immutable planes for checksums, then one for streaming.
    /// The temporary buffers are bounded even when a song is several minutes.
    private static func scan(_ audio: StereoPCM, channels: Int, into file: FileHandle? = nil) throws -> UInt32 {
        var value: UInt32 = 0
        func channel(_ pointer: UnsafePointer<Float>) throws {
            for index in stride(from: 0, to: audio.frames, by: block) {
                try Task.checkCancellation()
                let n = min(block, audio.frames - index)
                let samples = UnsafeBufferPointer(start: pointer + index, count: n)
                if let file {
                    try file.write(contentsOf: Data(bytes: pointer + index, count: n * 4))
                } else {
                    guard samples.allSatisfy(\.isFinite) else { throw StudioError("A track contains invalid samples.") }
                    let bytes = UnsafeRawBufferPointer(samples)
                    value = UInt32(zlib.crc32(UInt(value), bytes.bindMemory(to: UInt8.self).baseAddress, UInt32(bytes.count)))
                }
            }
        }
        if let original = audio.archivePlanes {
            guard audio.frames > 0, original.left.count == audio.frames, original.right.count == audio.frames else {
                throw invalid
            }
            try original.left.withUnsafeBufferPointer { try channel($0.baseAddress!) }
            if channels == 2 { try original.right.withUnsafeBufferPointer { try channel($0.baseAddress!) } }
        } else {
            let planes = try SamplePlanes(audio)
            try channel(planes.left)
            if channels == 2 { try channel(planes.right) }
        }
        return value
    }

    /// Only create new files. The system file exporter or local snapshot
    /// rotation chooses a destination after a complete staged write.
    static func write(_ project: ProjectBackup, to url: URL) throws {
        try Task.checkCancellation()
        let state = project.arrangement
        try state.validate()
        guard let active = state.layers.firstIndex(where: { $0.id == state.active }),
              let gain = state.inputGain, project.controls.validForPreset, url.isFileURL else { throw invalid }
        var inputs: [(StereoPCM, Int)] = []
        func add(_ audio: StereoPCM, channels: Int) -> Int {
            if let i = inputs.firstIndex(where: { $0.0 === audio }) {
                inputs[i].1 = max(inputs[i].1, channels)
                return i
            }
            inputs.append((audio, channels))
            return inputs.count - 1
        }
        let layers = state.layers.map { layer -> Layer in
            let raw = layer.originalRegion
            let index = add(raw?.audio ?? layer.audio, channels: raw?.channels ?? layer.asset.seed.channels)
            let whole = layer.bypassedRack.flatMap { disabled($0) == layer.inserts ? $0 : nil }
            return Layer(source: index, name: clean(layer.title, fallback: "Layer"), offset: layer.offset,
                         trimStart: raw?.start ?? 0, trimEnd: raw?.end ?? 0, gainDb: layer.level, pan: layer.pan,
                         muted: layer.muted, solo: layer.solo, fx: whole ?? layer.inserts, fxBypass: whole != nil)
        }
        let reference = project.reference.map { ref in
            ReferenceInfo(source: add(ref.audio, channels: ref.channels), name: clean(ref.title, fallback: "Reference"))
        }
        let sources = try inputs.map { pcm, channels -> Source in
            guard (1...2).contains(channels) else { throw invalid }
            return Source(frames: pcm.frames, sampleRate: pcm.rate, channels: channels,
                          crc32: try scan(pcm, channels: channels))
        }
        var settings = project.controls
        let whole = project.bypassedMaster.flatMap { disabled($0) == (settings.fx ?? []) ? $0 : nil }
        if let whole, !whole.isEmpty { settings.fx = whole }
        let tempo = project.tempo == TempoGrid().settings ? nil : project.tempo
        let manifest = Manifest(format: "effbandlab.project", version: tempo == nil ? 1 : 2,
                                name: clean(project.name, fallback: "Project"),
                                rate: state.rate, active: active, dryGain: gain, controls: settings,
                                fxBypass: whole != nil, layers: layers, sources: sources, reference: reference, tempo: tempo)
        try manifest.validate()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let table = try encoder.encode(manifest)
        guard table.count <= manifestLimit else { throw invalid }
        try Task.checkCancellation()
        try Data().write(to: url, options: .withoutOverwriting)
        var complete = false
        defer { if !complete { try? FileManager.default.removeItem(at: url) } }
        let file = try FileHandle(forWritingTo: url)
        defer { if !complete { try? file.close() } }
        try file.write(contentsOf: magic + le(UInt32(table.count)) + le(crc(table)) + table)
        for (audio, channels) in inputs { _ = try scan(audio, channels: channels, into: file) }
        try file.synchronize()
        try file.close()
        try Task.checkCancellation()
        complete = true
    }

    private static func exact(_ file: FileHandle, _ count: Int) throws -> Data {
        guard count > 0 && count <= manifestLimit else { throw invalid }
        var result = Data()
        while result.count < count {
            try Task.checkCancellation()
            guard let part = try file.read(upToCount: count - result.count), !part.isEmpty else { throw damaged }
            if result.isEmpty { result = part } else { result += part }
        }
        return result
    }

    private static func readPCM(_ source: Source, from file: FileHandle) throws -> StereoPCM {
        var checksum: UInt32 = 0
        var preserve = false
        func plane() throws -> [Float] {
            var samples = [Float](repeating: 0, count: source.frames)
            try samples.withUnsafeMutableBufferPointer { output in
                for offset in stride(from: 0, to: source.frames, by: block) {
                    let n = min(block, source.frames - offset)
                    let part = try exact(file, n * 4)
                    checksum = crc(part, initial: checksum)
                    let span = UnsafeMutableBufferPointer(rebasing: output[offset..<(offset + n)])
                    _ = part.copyBytes(to: UnsafeMutableRawBufferPointer(span))
                    for sample in span {
                        guard sample.isFinite else { throw damaged }
                        if abs(sample) > 64 { preserve = true }
                    }
                }
            }
            return samples
        }
        let left = try plane()
        let right = source.channels == 2 ? try plane() : left
        guard checksum == source.crc32 else { throw damaged }
        return try StereoPCM(left: left, right: right, rate: source.sampleRate, preserveArchive: preserve)
    }

    static func read(_ url: URL) throws -> ProjectBackup {
        try Task.checkCancellation()
        guard url.isFileURL else { throw invalid }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let info = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard info.isRegularFile == true else { throw invalid }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let header = try exact(file, 16)
        guard header.prefix(8) == magic else { throw invalid }
        func uint(_ i: Int) -> UInt32 {
            header.withUnsafeBytes { UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: i, as: UInt32.self)) }
        }
        let length = Int(uint(8))
        let table = try exact(file, length)
        guard crc(table) == uint(12) else { throw damaged }
        guard !table.starts(with: [0xef, 0xbb, 0xbf]),
              let manifest = try? JSONDecoder().decode(Manifest.self, from: table),
              PresetJSON.hasMembers(manifest.members, in: table) else { throw invalid }
        try manifest.validate()
        let expected = manifest.sources.reduce(16 + length) { $0 + $1.byteCount }
        guard try file.seekToEnd() == UInt64(expected) else { throw damaged }
        try file.seek(toOffset: UInt64(16 + length))
        let inputs = try manifest.sources.map { try readPCM($0, from: file) }
        guard (try file.read(upToCount: 1))?.isEmpty != false else { throw damaged }
        return try restored(manifest, inputs: inputs)
    }

    private static func restored(_ manifest: Manifest, inputs: [StereoPCM]) throws -> ProjectBackup {
        var cache = [Slice: StudioLayer]()
        let layers = try manifest.layers.map { item -> StudioLayer in
            try Task.checkCancellation()
            var layer: StudioLayer
            if let existing = cache[item.slice] {
                layer = existing
                layer.id = .random(in: 1...UInt64.max)
            } else {
                let raw = inputs[item.source]
                let channels = manifest.sources[item.source].channels
                var edit = SampleEdit(frames: raw.frames)
                edit.start = item.trimStart
                edit.end -= item.trimEnd
                var audio = try edit.rendered(from: raw)
                if audio.rate != manifest.rate {
                    let converted = ebl_audio_resample_with_progress(audio.handle, manifest.rate, { _, _ in
                        Task.isCancelled ? 0 : 1
                    }, nil)
                    if converted == nil { try Task.checkCancellation() }
                    audio = try StereoPCM(taking: converted)
                    try Task.checkCancellation()
                }
                layer = StudioLayer(try Track(audio, title: item.name, channels: channels))
                if audio !== raw {
                    layer.originalRegion = ProjectRegion(audio: raw, channels: channels,
                                                         start: item.trimStart, end: item.trimEnd)
                }
                cache[item.slice] = layer
            }
            layer.title = item.name
            layer.offset = item.offset
            layer.level = item.gainDb
            layer.pan = item.pan
            layer.muted = item.muted
            layer.solo = item.solo
            layer.inserts = item.fxBypass ? disabled(item.fx) : item.fx
            layer.bypassedRack = item.fxBypass ? item.fx : nil
            return layer
        }
        let project = try Arrangement(restoring: layers, selected: manifest.active, dryGain: manifest.dryGain)
        let reference = manifest.reference.map {
            Reference(title: $0.name, audio: inputs[$0.source], channels: manifest.sources[$0.source].channels)
        }
        var controls = manifest.controls
        if manifest.fxBypass, let rows = controls.fx { controls.fx = disabled(rows) }
        let mask = manifest.fxBypass ? manifest.controls.fx ?? [] : nil
        return ProjectBackup(name: manifest.name, arrangement: project, controls: controls,
                             reference: reference, bypassedMaster: mask, tempo: manifest.tempo ?? TempoGrid().settings)
    }
}
