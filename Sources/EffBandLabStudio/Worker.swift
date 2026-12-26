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
        let (audio, channels) = try StereoPCM.read(url)
        return Reference(title: url.deletingPathExtension().lastPathComponent, audio: audio, channels: channels)
    }

    private func processed(_ track: Track, route: FXRoute) throws -> EffectInput? {
        try Task.checkCancellation()
        guard !route.layers.isEmpty || !route.track.isEmpty || !route.master.isEmpty else { return nil }
        if let previousEffects, previousEffects.source === track.audio, previousEffects.route == route {
            return previousEffects
        }
        let effects = try EffectInput(source: track.audio, route: route)
        previousEffects = effects
        return effects
    }

    /// Whole-file analysis is separate from the live playback program.
    func master(_ track: Track, reference: Reference?, controls: Controls, inserts: [FXStage] = [],
                layers: [StudioLayer] = [], request: UInt64, allowPausedMatch: Bool = false) throws -> Mix {
        let route = try FXRoute(inserts: inserts, controls: controls, layers: layers)
        let effects = try processed(track, route: route)
        try Task.checkCancellation()
        var settings = controls.resolved(for: track)
        var paused: String?
        if let reference, controls.matchAmount > 0 {
            let input = effects?.audio ?? track.audio
            do {
                settings = try input.matched(to: reference.audio, amount: controls.matchAmount / 100, base: settings)
            } catch let reason as StudioError where allowPausedMatch {
                // A valid backup or a muted mix can have no measurable audio.
                // Retain both the track and amount. Retry after the next edit.
                switch reason.localizedDescription {
                case "Both tracks need at least three seconds of audio.",
                     "One of the tracks is silent or nearly silent.",
                     "Both tracks need measurable audio in the matching bands.":
                    paused = reason.localizedDescription
                default: throw reason
                }
            }
        }
        try Task.checkCancellation()
        var result = try track.player.master(settings, request: request, effects: effects)
        result.pausedMatch = paused
        return result
    }

    func stage(_ track: Track, mix: Mix, format: ExportFormat, rate: Double?,
               progress: @escaping @Sendable (Double) -> Void) async throws -> StagedFile {
        try Task.checkCancellation()
        let file = try StagedFile(format: format)
        let renderShare = format.codec != nil ? 0.65 : 0.90
        let target = rate.flatMap { format.supports(rate: $0) ? $0 : nil } ??
            format.recommendedRate(source: track.rate, frames: track.audio.frames)
        let input: StereoPCM
        if let pending = mix.unmeasured {
            input = try processed(track, route: pending)?.audio ?? track.audio
        } else {
            input = mix.effects?.audio ?? track.audio
        }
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
