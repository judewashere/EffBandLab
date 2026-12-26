import Foundation
import WebKit
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// WebAssembly in an app's JSContext depends on the OS and runtime.
/// Use a private, in-memory WebKit context for iPhone/iPad and as a backup
/// for Mac. Nothing is navigated, downloaded or passed a file-system path.
@MainActor
enum OfflineWebWriter {
    static func write(_ audio: StereoPCM, to url: URL, codec: String, script: String,
                      progress: @escaping @Sendable (Double) -> Void) async throws {
        try Task.checkCancellation()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.mediaTypesRequiringUserActionForPlayback = .all
        let view = WKWebView(frame: .zero, configuration: config)
        let world = WKContentWorld.world(name: "EffBandLab.LocalCodecs")
        defer {
            withExtendedLifetime(audio) {}
            view.stopLoading()
        }
        let setup = script + "\nreturn globalThis.offlineCodec.begin(codec, rate, frames);"
        let frames = audio.frames
        let started = try await view.callAsyncJavaScript(
            setup, arguments: ["codec": codec, "rate": audio.rate, "frames": frames],
            in: nil, contentWorld: world)
        guard (started as? Bool) == true else { throw StudioError("Couldn’t start the local audio encoder.") }
        for i in stride(from: 0, to: frames, by: CompressedWriter.chunk) {
            try Task.checkCancellation()
            let count = min(frames - i, CompressedWriter.chunk)
            func channel(_ side: Int32) throws -> String {
                guard let data = ebl_audio_channel(audio.handle, side) else { throw StudioError("Missing audio channel.") }
                return Data(bytes: data + i, count: count * MemoryLayout<Float>.size).base64EncodedString()
            }
            let pushed = try await view.callAsyncJavaScript(
                "return globalThis.offlineCodec.push(left, right);",
                arguments: ["left": try channel(0), "right": try channel(1)], in: nil, contentWorld: world)
            guard (pushed as? Bool) == true else { throw StudioError("Couldn’t encode an audio block.") }
            progress(0.94 * Double(i + count) / Double(frames))
        }
        try Task.checkCancellation()
        let total = try await view.callAsyncJavaScript(
            "return globalThis.offlineCodec.finish();", arguments: [:], in: nil, contentWorld: world)
        guard let size = total as? Int, size > 0, size < 2_147_483_648 else {
            throw StudioError("The local encoder returned an invalid file length.")
        }
        // The destination belongs to the staging directory. A failure or a
        // cancellation releases that directory before a save panel can open.
        try Data().write(to: url, options: .withoutOverwriting)
        let handle = try FileHandle(forWritingTo: url)
        defer { try? handle.close() }
        var at = 0
        while at < size {
            try Task.checkCancellation()
            let part = try await view.callAsyncJavaScript(
                "return globalThis.offlineCodec.chunk(offset);", arguments: ["offset": at],
                in: nil, contentWorld: world)
            guard let encoded = part as? String, let data = Data(base64Encoded: encoded),
                  data.count == min(size - at, 196_608) else {
                throw StudioError("The encoded file ended unexpectedly.")
            }
            try handle.write(contentsOf: data)
            at += data.count
            progress(0.94 + 0.06 * Double(at) / Double(size))
        }
        try handle.synchronize()
    }
}
