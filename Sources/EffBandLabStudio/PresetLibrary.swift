import Foundation
import Observation

enum PresetJSON {
    // JSONDecoder keeps the first duplicate key and JavaScript keeps the
    // last. With all required names and types checked during decode, any
    // extra member (even one with an escaped name) makes the file ambiguous.
    static func hasMembers(_ expected: Int, in bytes: Data) -> Bool {
        guard !bytes.contains(0), String(data: bytes, encoding: .utf8) != nil else { return false }
        var quoted = false, escaped = false, afterComma = false, count = 0
        for byte in bytes {
            if escaped { escaped = false }
            else if quoted && byte == 0x5c { escaped = true }
            else if byte == 0x22 { quoted.toggle() }
            guard !quoted else { continue }
            // Foundation accepts trailing commas that JSON.parse rejects.
            if afterComma && (byte == 0x7d || byte == 0x5d) { return false }
            if byte == 0x3a { count += 1 }
            if byte != 32 && byte != 9 && byte != 10 && byte != 13 { afterComma = byte == 0x2c }
        }
        return count == expected
    }
}

/// Only the user's controls belong to a preset. Audio, computed match curves
/// and preview state belong to the current window.
struct NamedPreset: Identifiable, Equatable, Codable, Sendable {
    let id: UUID
    var name: String
    var controls: Controls

    static let nameLimit = 40
    /// The two lower-case sigmas compare alike across Swift and JavaScript.
    static func nameKey(_ value: String) -> String {
        value.lowercased().replacingOccurrences(of: "ς", with: "σ")
    }
    // Match JavaScript String.trim() on transferred preset names.
    static let whitespace: CharacterSet = {
        var characters = CharacterSet.whitespacesAndNewlines
        characters.remove(charactersIn: "\u{85}\u{200B}")
        characters.insert(charactersIn: "\u{FEFF}")
        return characters
    }()

    static func cleanName(_ input: String, hasFX: Bool = false) throws -> String {
        let name = input.trimmingCharacters(in: whitespace).precomposedStringWithCanonicalMapping
        guard name.unicodeScalars.contains(where: {
            !whitespace.contains($0) && !$0.properties.isDefaultIgnorableCodePoint &&
                $0.properties.generalCategory != .format
        }) else { throw StudioError("Enter a preset name.") }
        guard name.count <= nameLimit else { throw StudioError("Use at most \(nameLimit) characters.") }
        // A grapheme can contain thousands of combining marks. Both writers
        // reserve space for keys, decimal spellings and up to 20 FX rows.
        let limit = hasFX ? PresetTransfer.fxNameLimit : PresetTransfer.byteLimit - 512
        guard name.utf8.count <= limit else {
            throw StudioError("Use a shorter preset name so it can be shared.")
        }
        guard !name.unicodeScalars.contains(where: {
            [.control, .lineSeparator, .paragraphSeparator].contains($0.properties.generalCategory)
        }) else { throw StudioError("Use a single line without control characters.") }
        return name
    }
}

/// All windows in the app use one observable library. An active selection and
/// unsaved changes remain local to each Studio, even when another window saves.
@MainActor @Observable final class PresetLibrary {
    static let shared = PresetLibrary(defaults: .standard)
    static let storageKey = "EffBandLab.MyPresets"
    private struct Archive: Codable {
        let version: Int
        let presets: [NamedPreset]

        init(_ presets: [NamedPreset]) {
            self.presets = presets
            version = presets.contains { $0.controls.fx != nil } ? 2 : 1
        }

        func matchesSchema(_ data: Data) -> Bool {
            let expected = presets.reduce(2) { $0 + 13 + $1.controls.fxMembers }
            return version == Archive(presets).version && PresetJSON.hasMembers(expected, in: data)
        }
    }

    private let defaults: UserDefaults
    @ObservationIgnored private var lastSaved: Data?
    private(set) var entries: [NamedPreset] = []
    private(set) var issue: String?

    init(defaults: UserDefaults) {
        self.defaults = defaults
        reload()
    }

    private func reload() {
        entries = []
        issue = nil
        lastSaved = defaults.data(forKey: Self.storageKey)
        guard defaults.object(forKey: Self.storageKey) != nil else { return }
        guard let data = lastSaved, let archive = try? JSONDecoder().decode(Archive.self, from: data),
              archive.matchesSchema(data) else {
            issue = "This preset library couldn’t be read. Your saved data has been kept."
            return
        }
        var ids = Set<UUID>(), names = Set<String>()
        for preset in archive.presets {
            guard preset.controls.validForPreset,
                  (try? NamedPreset.cleanName(preset.name, hasFX: preset.controls.fx != nil)) == preset.name,
                  ids.insert(preset.id).inserted, names.insert(NamedPreset.nameKey(preset.name)).inserted else {
                issue = "A saved preset is invalid. Your library has been kept unchanged."
                return
            }
        }
        entries = archive.presets
    }

    func availableName(_ input: String, excluding id: UUID? = nil, hasFX: Bool = false) throws -> String {
        if let issue { throw StudioError(issue) }
        let name = try NamedPreset.cleanName(input, hasFX: hasFX)
        let key = NamedPreset.nameKey(name)
        guard !entries.contains(where: { $0.id != id && NamedPreset.nameKey($0.name) == key }) else {
            throw StudioError("That preset name is already in use. Choose another name.")
        }
        return name
    }

    /// An editor or destructive confirmation can stay open while another
    /// window changes a row. Never overwrite a newer revision accidentally.
    func checkCurrent(_ preset: NamedPreset) throws {
        guard entries.contains(preset) else {
            throw StudioError("This preset changed in another window. Select it again.")
        }
    }

    @discardableResult
    func create(name: String, controls: Controls) throws -> NamedPreset {
        guard controls.validForPreset else { throw StudioError("Check the mastering settings before saving.") }
        let entry = NamedPreset(id: UUID(), name: try availableName(name), controls: controls)
        _ = try PresetTransfer(entry) // Ensure even long grapheme clusters remain portable.
        try commit([entry] + entries)
        return entry
    }

    func update(_ preset: NamedPreset, controls: Controls) throws {
        try checkCurrent(preset)
        guard controls.validForPreset else { throw StudioError("Check the mastering settings before updating.") }
        var edited = preset
        edited.controls = controls
        _ = try PresetTransfer(edited)
        try commit(entries.map { $0.id == preset.id ? edited : $0 })
    }

    func rename(_ preset: NamedPreset, to name: String) throws {
        try checkCurrent(preset)
        var edited = preset
        edited.name = try availableName(name, excluding: preset.id)
        _ = try PresetTransfer(edited)
        try commit(entries.map { $0.id == preset.id ? edited : $0 })
    }

    func remove(_ preset: NamedPreset) throws {
        try checkCurrent(preset)
        try commit(entries.filter { $0.id != preset.id })
    }

    private func commit(_ updated: [NamedPreset]) throws {
        if let issue { throw StudioError(issue) }
        guard (defaults.object(forKey: Self.storageKey) == nil) == (lastSaved == nil),
              defaults.data(forKey: Self.storageKey) == lastSaved else {
            reload()
            throw StudioError("The preset library has changed. Review the updated list and try again.")
        }
        let data = try JSONEncoder().encode(Archive(updated))
        defaults.set(data, forKey: Self.storageKey)
        guard defaults.data(forKey: Self.storageKey) == data else {
            throw StudioError("Couldn’t save your presets on this device.")
        }
        lastSaved = data
        entries = updated
    }
}
