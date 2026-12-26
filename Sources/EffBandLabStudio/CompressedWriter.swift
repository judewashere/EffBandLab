import Foundation
import JavaScriptCore
import AudioToolbox
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// Feed PCM to the same bundled MP3, AAC and ALAC encoders used by the browser.
/// A context is private to this synchronous worker call. Neither the input path
/// nor arbitrary JavaScript is ever exposed to the encoder.
enum CompressedWriter {
    static let chunk = 32_768
    struct WebAssemblyUnavailable: LocalizedError {
        var errorDescription: String? { "WebAssembly is unavailable in this JavaScript context." }
    }

    static var resources: Bundle {
        #if SWIFT_PACKAGE
        Bundle.module
        #else
        Bundle.main
        #endif
    }

    static func script(_ name: String) throws -> String {
        guard let url = resources.url(forResource: name, withExtension: "js", subdirectory: "Codecs") else {
            throw StudioError("The bundled audio encoders are missing.")
        }
        return try String(contentsOf: url, encoding: .utf8)
    }

    static func makeContext() throws -> JSContext {
        guard let context = JSContext() else { throw StudioError("Couldn’t start the local audio encoder.") }
        context.evaluateScript(try script("EffBandLabCodecs"))
        try check(context)
        return context
    }

    private static func check(_ context: JSContext) throws {
        if let exception = context.exception {
            let message = exception.toString() ?? "Encoding failed."
            context.exception = nil
            throw StudioError("Audio encoder: \(message)")
        }
    }

    /// Typed-array pointers are valid until the next JavaScriptCore API call.
    /// Copy with no intervening JS calls and keep each value alive throughout.
    private static func withStorage<R>(_ value: JSValue, in context: JSContext,
                                       _ body: (UnsafeMutableRawPointer, Int) throws -> R) throws -> R {
        try withExtendedLifetime(value) {
            var exception: JSValueRef?
            let bytes = JSObjectGetTypedArrayByteLength(context.jsGlobalContextRef, value.jsValueRef, &exception)
            guard exception == nil, bytes > 0 else { throw StudioError("Empty codec buffer.") }
            let offset = JSObjectGetTypedArrayByteOffset(context.jsGlobalContextRef, value.jsValueRef, &exception)
            guard exception == nil, offset >= 0 else { throw StudioError("Invalid codec buffer offset.") }
            guard let p = JSObjectGetTypedArrayBytesPtr(context.jsGlobalContextRef, value.jsValueRef, &exception),
                  exception == nil else { throw StudioError("Couldn't access the codec buffer.") }
            return try body(p.advanced(by: offset), bytes)
        }
    }

    /// Read ordinary mono or stereo Apple Lossless including its timeline edit.
    /// Unsupported M4A profiles return nil for the system decoder.
    static func readALAC(_ url: URL, progress: @escaping @Sendable (Double) -> Void = { _ in })
        throws -> (audio: StereoPCM, channels: Int)? {
        guard url.isFileURL, url.pathExtension.lowercased() == "m4a",
              let metadata = MediaMetadata(url), metadata.format.mFormatID == kAudioFormatAppleLossless,
              (1...2).contains(metadata.format.mChannelsPerFrame),
              (8000...384000).contains(metadata.format.mSampleRate) else { return nil }
        let cap = 64 * 1024 * 1024 + 10 * StereoPCM.frameLimit
        guard let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, (1...cap).contains(size) else {
            throw StudioError("The Apple Lossless file is empty or too large.")
        }
        try Task.checkCancellation()
        let context = try makeContext()
        guard let input = context.evaluateScript("new Uint8Array(\(size))"),
              let decode = context.objectForKeyedSubscript("decodePlainAlac"), !decode.isUndefined
        else { throw StudioError("The bundled Apple Lossless decoder is unavailable.") }
        try check(context)
        let data = try Data(contentsOf: url, options: .mappedIfSafe)
        try withStorage(input, in: context) { destination, bytes in
            guard bytes == size, data.count == size else { throw StudioError("The input file changed while reading.") }
            data.copyBytes(to: destination.assumingMemoryBound(to: UInt8.self), count: bytes)
        }
        try Task.checkCancellation()
        // Poll the task from the synchronous packet loop. The context and
        // callback are confined to this worker call.
        let checkpoint: @convention(block) (Double) -> Bool = { fraction in
            progress(fraction)
            return !Task.isCancelled
        }
        let decoded = decode.call(withArguments: [input, StereoPCM.frameLimit, checkpoint as AnyObject])
        try Task.checkCancellation()
        try check(context)
        guard let decoded, !decoded.isNull else { return nil }
        guard decoded.forProperty("sampleRate")?.toDouble() == metadata.format.mSampleRate,
              decoded.forProperty("channels")?.toUInt32() == metadata.format.mChannelsPerFrame else {
            throw StudioError("The Apple Lossless audio description is inconsistent.")
        }
        func samples(_ key: String) throws -> [Float] {
            try Task.checkCancellation()
            guard let value = decoded.forProperty(key) else { throw StudioError("Missing Apple Lossless channel.") }
            return try withStorage(value, in: context) { memory, bytes in
                let stride = MemoryLayout<Float>.stride
                guard bytes % stride == 0, bytes / stride <= StereoPCM.frameLimit else {
                    throw StudioError("The decoded Apple Lossless track is too long.")
                }
                return Array(UnsafeBufferPointer(start: memory.assumingMemoryBound(to: Float.self), count: bytes / stride))
            }
        }
        let left = try samples("left")
        let count = Int(metadata.format.mChannelsPerFrame)
        let right = count == 1 ? left : try samples("right")
        return (try StereoPCM(left: left, right: right, rate: metadata.format.mSampleRate), count)
    }

    static func write(_ audio: StereoPCM, to url: URL, codec: String,
                      progress: @escaping @Sendable (Double) -> Void) throws {
        try Task.checkCancellation()
        defer { withExtendedLifetime(audio) {} }
        guard audio.rate.rounded() == audio.rate, let left = ebl_audio_channel(audio.handle, 0),
              let right = ebl_audio_channel(audio.handle, 1) else { throw StudioError("Invalid sample rate or track.") }
        let context = try makeContext()
        guard let create = context.objectForKeyedSubscript("createEncoder"), !create.isUndefined else {
            throw StudioError("The encoder interface is unavailable.")
        }
        if codec != "alac", context.evaluateScript("typeof WebAssembly === 'object'")?.toBool() != true {
            throw WebAssemblyUnavailable()
        }
        let encoder = create.call(withArguments: [codec, Int(audio.rate), audio.frames])
        if codec != "alac", let exception = context.exception,
           ["CompileError", "LinkError"].contains(exception.forProperty("name")?.toString() ?? "") {
            throw WebAssemblyUnavailable()
        }
        try check(context)
        guard let encoder, encoder.isObject else { throw StudioError("Couldn’t start this encoder.") }
        guard let jsLeft = context.evaluateScript("new Float32Array(\(chunk))"),
              let jsRight = context.evaluateScript("new Float32Array(\(chunk))"),
              let feed = context.evaluateScript("(e, l, r, n) => e.push(l.subarray(0,n), r.subarray(0,n))")
        else { throw StudioError("Insufficient memory for audio encoding.") }
        try check(context)
        for start in stride(from: 0, to: audio.frames, by: chunk) {
            try Task.checkCancellation()
            let n = min(audio.frames - start, chunk)
            let required = n * MemoryLayout<Float>.size
            try withStorage(jsLeft, in: context) { memory, capacity in
                guard capacity >= required else { throw StudioError("Short left audio buffer.") }
                memory.copyMemory(from: left + start, byteCount: required)
            }
            try withStorage(jsRight, in: context) { memory, capacity in
                guard capacity >= required else { throw StudioError("Short right audio buffer.") }
                memory.copyMemory(from: right + start, byteCount: required)
            }
            _ = feed.call(withArguments: [encoder, jsLeft, jsRight, n])
            try check(context)
            progress(0.98 * Double(start + n) / Double(audio.frames))
        }
        try Task.checkCancellation()
        let file = encoder.invokeMethod("finish", withArguments: [])
        try check(context)
        guard let file else { throw StudioError("The encoder returned no audio.") }
        try withStorage(file, in: context) { memory, length in
            try Task.checkCancellation()
            let data = Data(bytesNoCopy: memory, count: length, deallocator: .none)
            // Staging is private. Commit only a successfully encoded complete file.
            try data.write(to: url, options: .atomic)
        }
        progress(1)
    }
}
