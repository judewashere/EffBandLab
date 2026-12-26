import Foundation
import SwiftUI
import UniformTypeIdentifiers

/// The Apple and web apps exchange a single UTF-8 JSON object. Local identity
/// and the rest of the library never appear in it.
struct PresetTransfer: FileDocument, Sendable {
    static let readableContentTypes: [UTType] = [.json]
    static let byteLimit = 16 * 1024
    static let fxNameLimit = 7680
    private struct Payload: Codable, Sendable {
        let format: String
        let version: Int
        let name: String
        let controls: Controls
    }

    let name: String
    let controls: Controls
    let data: Data

    private static let format = "effbandlab.preset"
    private static let invalid = "Choose an EffBandLab preset with all ten mastering settings."
    private static let oversized = "Choose a preset file of 16 KB or less."

    init(_ preset: NamedPreset) throws {
        name = try NamedPreset.cleanName(preset.name, hasFX: preset.controls.fx != nil)
        guard preset.controls.validForPreset else { throw StudioError(Self.invalid) }
        controls = preset.controls
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        data = try encoder.encode(Payload(format: Self.format, version: controls.presetVersion,
                                          name: name, controls: controls))
        guard data.count <= Self.byteLimit else { throw StudioError(Self.oversized) }
    }

    init(data: Data) throws {
        guard data.count <= Self.byteLimit else { throw StudioError(Self.oversized) }
        // Codable checks required keys and types. Also reject additional
        // settings so a newer feature can't be silently dropped on import.
        guard let value = try? JSONDecoder().decode(Payload.self, from: data),
              value.format == Self.format, value.controls.validForPreset,
              PresetJSON.hasMembers(14 + value.controls.fxMembers, in: data) else {
            throw StudioError(Self.invalid)
        }
        guard value.version == value.controls.presetVersion else {
            throw StudioError("This preset version is unsupported or doesn’t match its effects.")
        }
        name = try NamedPreset.cleanName(value.name, hasFX: value.controls.fx != nil)
        controls = value.controls
        self.data = data
    }

    enum Imported: Sendable {
        case native(PresetTransfer)
        case bandLab(String)
    }

    /// Only recognize BandLab FX objects. A file with EffBandLab header
    /// fields always goes through the strict, lower-limit native decoder.
    static func imported(_ data: Data) throws -> Imported {
        guard data.count <= BandLabImport.byteLimit else { throw StudioError(BandLabImport.tooLarge) }
        if let root = try? JSONSerialization.jsonObject(with: data), looksLikeBandLab(root) {
            return .bandLab(try BandLabImport.text(data))
        }
        return .native(try PresetTransfer(data: data))
    }

    private static func looksLikeBandLab(_ root: Any) -> Bool {
        if let rows = root as? [[String: Any]] { return rows.first?["slug"] is String }
        guard let object = root as? [String: Any],
              object["format"] == nil, object["controls"] == nil, object["version"] == nil else { return false }
        return object["effects"] != nil || object["mastering"] != nil || object["preset"] is String ||
               object["effectPreset"] is [String: Any] || object["data"] is [String: Any]
    }

    /// The browser ties this file-provider read to the lifetime of its sheet.
    nonisolated static func load(_ url: URL) async throws -> Imported {
        try Task.checkCancellation()
        let file = try imported(readData(url, limit: BandLabImport.byteLimit))
        try Task.checkCancellation()
        return file
    }

    static func read(_ url: URL) throws -> PresetTransfer {
        try PresetTransfer(data: readData(url, limit: byteLimit))
    }

    static func readData(_ url: URL, limit: Int) throws -> Data {
        guard url.isFileURL else { throw StudioError(Self.invalid) }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values.isRegularFile == true else { throw StudioError(Self.invalid) }
        let tooLarge = limit == byteLimit ? oversized : BandLabImport.tooLarge
        if let bytes = values.fileSize, bytes > limit { throw StudioError(tooLarge) }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        // Read one extra byte even after checking the reported size, in case
        // the file changed while the user was selecting it.
        let data = try file.read(upToCount: limit + 1) ?? Data()
        guard data.count <= limit else { throw StudioError(tooLarge) }
        return data
    }

    var suggestedName: String {
        let clean = name.components(separatedBy: CharacterSet(charactersIn: "/\\:*?\"<>|"))
            .joined(separator: "_")
        var stem = ""
        for character in clean {
            guard stem.utf8.count + character.utf8.count <= 220 else { break }
            stem.append(character)
        }
        stem = stem.trimmingCharacters(in: CharacterSet(charactersIn: ".").union(NamedPreset.whitespace))
        return (stem.isEmpty ? "Preset" : stem) + ".effbandlab.json"
    }

    init(configuration: ReadConfiguration) throws {
        guard let bytes = configuration.file.regularFileContents else { throw StudioError(Self.invalid) }
        try self.init(data: bytes)
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
