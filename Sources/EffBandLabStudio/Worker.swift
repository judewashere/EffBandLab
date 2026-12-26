import Foundation
import SwiftUI
import UniformTypeIdentifiers
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// Only the app-created staging directory is removed. The user-selected destination
/// belongs to the system exporter and is never managed here.
final class StagedFile: Sendable {
    let url: URL
    let format: ExportFormat
    init(format: ExportFormat) throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("EBL-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
        self.url = dir.appendingPathComponent("Master").appendingPathExtension(format.ext)
        self.format = format
    }
    deinit { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
}

struct ExportDocument: FileDocument {
    static var readableContentTypes: [UTType] { Array(Set(ExportFormat.allCases.map(\.type))) }
    let file: StagedFile
    init(file: StagedFile) { self.file = file }
    init(configuration: ReadConfiguration) throws { throw CocoaError(.fileReadUnsupportedScheme) }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        try FileWrapper(url: file.url, options: [.immediate])
    }
}

enum TrackSource: Sendable {
    case file(URL), vocalDemo, testSignal
}

/// One queue per window bounds memory use when several revisions arrive.
actor StudioWorker {
    private weak var previousEffects: EffectInput?

    func load(_ source: TrackSource) throws -> Track {
        try Task.checkCancellation()
        switch source {
        case let .file(url):
            let (audio, channels) = try StereoPCM.read(url)
            try Task.checkCancellation()
            return try Track(audio, title: url.deletingPathExtension().lastPathComponent, channels: channels,
                             codec: MediaMetadata.sourceCodec(url))
        case .vocalDemo:
            #if SWIFT_PACKAGE
            let bundle = Bundle.module
            #else
            let bundle = Bundle.main
            #endif
            guard let url = bundle.url(forResource: "dream", withExtension: "flac", subdirectory: "demo") else {
                throw StudioError("The vocal demo is missing from this copy of the app.")
            }
            let (audio, channels) = try StereoPCM.read(url)
            try Task.checkCancellation()
            return try Track(audio, title: "A Dream Within a Dream", channels: channels, codec: "Vocal demo")
        case .testSignal:
            return try Track(.testSignal(), title: "Stereo test signal", channels: 2)
        }
    }

    func reference(_ url: URL) throws -> Reference {
        try Task.checkCancellation()
        let audio = try StereoPCM.read(url).audio
        return Reference(title: url.deletingPathExtension().lastPathComponent, audio: audio)
    }

    func master(_ track: Track, reference: Reference?, controls: Controls, request: UInt64) throws -> Mix {
        try Task.checkCancellation()
        guard controls.validForPreset else { throw StudioError("Check the mastering controls and effects.") }
        let active = controls.activeFX
        let effects: EffectInput?
        if active.isEmpty {
            effects = nil
        } else if let previousEffects, previousEffects.source === track.audio, previousEffects.stages == active {
            effects = previousEffects
        } else {
            effects = try EffectInput(source: track.audio, stages: active)
            previousEffects = effects
        }
        try Task.checkCancellation()
        var settings = controls.settings
        if let reference, controls.matchAmount > 0 {
            let input = effects?.audio ?? track.audio
            settings = try input.matched(to: reference.audio, amount: controls.matchAmount / 100, base: settings)
        }
        try Task.checkCancellation()
        return try track.player.master(settings, request: request, effects: effects)
    }

    func stage(_ track: Track, mix: Mix, format: ExportFormat, rate: Double?,
               progress: @escaping @Sendable (Double) -> Void) async throws -> StagedFile {
        try Task.checkCancellation()
        let file = try StagedFile(format: format)
        let renderShare = format.codec != nil ? 0.65 : 0.90
        let target = rate.flatMap { format.supports(rate: $0) ? $0 : nil } ??
            format.recommendedRate(source: track.rate, frames: track.audio.frames)
        let input = mix.effects?.audio ?? track.audio
        let out = try input.rendered(mix.settings, rate: target) { fraction in progress(fraction * renderShare) }
        try Task.checkCancellation()
        let encoding: @Sendable (Double) -> Void = { progress(renderShare + $0 * (1 - renderShare)) }
        do {
            #if os(iOS)
            if format.isLossy { throw CompressedWriter.WebAssemblyUnavailable() }
            #endif
            try out.write(to: file.url, format: format, progress: encoding)
        } catch is CompressedWriter.WebAssemblyUnavailable {
            guard let codec = format.codec else { throw StudioError("This encoder is unavailable.") }
            let script = try CompressedWriter.script("EffBandLabCodecs") + "\n" + CompressedWriter.script("OfflineBridge")
            try await OfflineWebWriter.write(out, to: file.url, codec: codec, script: script, progress: encoding)
        }
        try Task.checkCancellation()
        progress(1)
        return file
    }
}
