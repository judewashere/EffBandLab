import AVFoundation
import AudioToolbox
import Foundation
import UniformTypeIdentifiers
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// Immutable, owned by this object. All engine calls exposed here only read its samples.
final class StereoPCM: @unchecked Sendable {
    let handle: OpaquePointer
    // The engine protects playback by bounding wild input to ±64. Only
    // backups outside this range retain their input planes for exact re-save.
    let archivePlanes: (left: [Float], right: [Float])?
    var rate: Double { ebl_audio_sample_rate(handle) }
    var frames: Int { Int(ebl_audio_frames(handle)) }
    var duration: Double { Double(frames) / rate }

    // Leave room for source, player, current and in-flight takes, matching, and export.
    #if os(iOS)
    static let frameLimit = min(50_000_000, Int(ProcessInfo.processInfo.physicalMemory / 240))
    #else
    static let frameLimit = min(100_000_000, Int(ProcessInfo.processInfo.physicalMemory / 160))
    #endif

    /// Takes ownership of a newly created engine buffer.
    init(taking handle: OpaquePointer?, archivePlanes: (left: [Float], right: [Float])? = nil) throws {
        guard let handle else { throw StudioError("There isn't enough memory for this track.") }
        self.handle = handle
        self.archivePlanes = archivePlanes
    }

    convenience init(left: [Float], right: [Float], rate: Double, preserveArchive: Bool = false) throws {
        guard !left.isEmpty, left.count == right.count, left.count <= Self.frameLimit,
              (8000...384000).contains(rate) else { throw StudioError("Invalid audio format or length.") }
        try self.init(taking: ebl_audio_create(left, right, Int64(left.count), rate),
                      archivePlanes: preserveArchive ? (left, right) : nil)
    }

    deinit { ebl_audio_free(handle) }

    static func read(_ url: URL) throws -> (audio: StereoPCM, channels: Int) {
        let opened = url.startAccessingSecurityScopedResource()
        defer { if opened { url.stopAccessingSecurityScopedResource() } }
        if url.pathExtension.lowercased() == "mp3" {
            var metadata = ebl_mp3_metadata()
            if ebl_mp3_inspect(url.path, &metadata) != 0, metadata.truncated != 0 {
                throw StudioError("This MP3 is incomplete. Choose a complete local copy.")
            }
        } else if url.pathExtension.lowercased() == "m4a" && ebl_m4a_is_truncated(url.path) != 0 {
            throw StudioError("This M4A is incomplete. Choose a complete local copy.")
        }
        if url.pathExtension.lowercased() == "flac" {
            var channels: Int32 = 0
            var message = [CChar](repeating: 0, count: 512)
            let decoded = ebl_flac_read(url.path, Int64(Self.frameLimit), &channels,
                                        { _, _ in Task.isCancelled ? 0 : 1 }, nil, &message, Int32(message.count))
            guard let decoded else {
                try Task.checkCancellation()
                throw StudioError(message.withUnsafeBufferPointer { String(cString: $0.baseAddress!) })
            }
            return (try StereoPCM(taking: decoded), Int(channels))
        }
        // AudioToolbox can report the untrimmed ALAC media duration. Resolve
        // standard edits in the local decoder before asking the system.
        if let decoded = try CompressedWriter.readALAC(url) { return decoded }
        do {
            return try readSystemAudio(url)
        } catch {
            try Task.checkCancellation()
            #if os(macOS)
            if let decoded = try LocalMediaDecoder.readIfSupported(url) { return decoded }
            #endif
            throw error
        }
    }

    static func readSystemAudio(_ url: URL, timing supplied: PacketTiming? = nil) throws -> (audio: StereoPCM, channels: Int) {
        // ExtAudioFileRead reports a zero frame count at EOF, including after
        // short reads. For compressed containers the declared length is only
        // a reserve hint. Stop at actual EOF and enforce the cap per block.
        var input: ExtAudioFileRef?
        let status = ExtAudioFileOpenURL(url as CFURL, &input)
        guard status == noErr, let file = input else {
            throw StudioError("Couldn't open \(url.lastPathComponent). Choose a local WAV, AIFF, FLAC, M4A or MP3 file.")
        }
        defer { ExtAudioFileDispose(file) }
        var source = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        guard ExtAudioFileGetProperty(file, kExtAudioFileProperty_FileDataFormat, &size, &source) == noErr,
              (8000...384000).contains(source.mSampleRate), (1...2).contains(source.mChannelsPerFrame),
              let format = AVAudioFormat(standardFormatWithSampleRate: source.mSampleRate,
                                         channels: source.mChannelsPerFrame) else {
            throw StudioError("Choose a mono or stereo file with a sample rate between 8 and 384 kHz.")
        }
        guard ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, size,
                                     format.streamDescription) == noErr else {
            throw StudioError("The audio decoder for this file is unavailable. Choose WAV, AIFF or FLAC.")
        }
        let timing = supplied ?? PacketTiming.read(url, file: file, format: source)
        let limit = Self.frameLimit + (timing.map { $0.raw - $0.frames + $0.packet } ?? 0)
        let rate = format.sampleRate
        let lengthError = StudioError("This track is too long for memory on this device. At \(Display.rate(rate)) the limit is \(Display.time(Double(Self.frameLimit) / rate)).")
        var declared: Int64 = 0
        var lengthSize = UInt32(MemoryLayout<Int64>.size)
        let hasLength = ExtAudioFileGetProperty(file, kExtAudioFileProperty_FileLengthFrames,
                                                &lengthSize, &declared) == noErr && declared > 0
        let exact = hasLength && source.mFormatID == kAudioFormatLinearPCM
        if exact && declared > limit { throw lengthError }
        let chunk: AVAudioFrameCount = 32_768
        guard let block = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: chunk),
              let channels = block.floatChannelData else { throw StudioError("Couldn't allocate an audio buffer.") }
        var left = [Float](), right = [Float]()
        let stereo = format.channelCount == 2
        let estimate = hasLength ? min(limit, Int(declared)) : 0
        let reserve = exact ? estimate : min(estimate, 8_000_000)
        left.reserveCapacity(reserve)
        if stereo { right.reserveCapacity(reserve) }
        while true {
            try Task.checkCancellation()
            var count = chunk
            block.frameLength = chunk
            let result = ExtAudioFileRead(file, &count, block.mutableAudioBufferList)
            guard result == noErr, count <= chunk else {
                throw StudioError("Couldn't decode this audio. Choose a WAV or AIFF file, or try a different local copy.")
            }
            if count == 0 { break }
            let n = Int(count)
            guard left.count + n <= limit else { throw lengthError }
            left.append(contentsOf: UnsafeBufferPointer(start: channels[0], count: n))
            if stereo { right.append(contentsOf: UnsafeBufferPointer(start: channels[1], count: n)) }
        }
        guard !left.isEmpty else { throw StudioError("The file contains no audio frames.") }
        if exact && left.count != estimate {
            throw StudioError("The decoded length differs from the PCM file header.")
        }
        if let range = timing?.range(decoded: left.count, sourceFormat: source.mFormatID),
           range.count != left.count {
            left.removeSubrange(range.upperBound...)
            left.removeFirst(range.lowerBound)
            if stereo {
                right.removeSubrange(range.upperBound...)
                right.removeFirst(range.lowerBound)
            }
        }
        if left.count > Self.frameLimit { throw lengthError }
        return (try StereoPCM(left: left, right: stereo ? right : left, rate: rate), Int(format.channelCount))
    }

    /// Short, deterministic bursts of filtered noise for checking EQ, peak and stereo behavior.
    static func testSignal() throws -> StereoPCM {
        let rate = 48_000
        let n = 12 * rate
        var l = [Float](repeating: 0, count: n), r = l
        var state: UInt32 = 551
        func noise() -> Double {
            state = state &* 1_664_525 &+ 1_013_904_223
            return Double(state) / 2_147_483_648.0 - 1.0
        }
        var slow = 0.0, fast = 0.0
        for i in 0..<n {
            let t = Double(i) / Double(rate)
            let x = noise()
            slow += 0.014 * (x - slow)
            fast += 0.2 * (x - fast)
            let u = t.truncatingRemainder(dividingBy: 1.5)
            let fade = min(1, (12 - t) * 8, t * 40)
            let env = (0.22 + 0.78 * exp(-2.2 * u)) * (0.67 - 0.27 * cos(t * 2.6)) * fade
            let mid = slow * 1.3 + fast * 0.20 + x * (0.04 + 0.03 * cos(t * 3.1))
            let side = 0.04 * noise() * sin(0.9 * t)
            l[i] = Float(env * (mid + side))
            r[i] = Float(env * (mid - side))
        }
        return try StereoPCM(left: l, right: r, rate: Double(rate))
    }

    /// Build the pre-master signal at the source rate. The original handle
    /// remains untouched for A/B playback and the next chain revision.
    func applyingFX(_ stages: [FXStage]) throws -> StereoPCM {
        try Task.checkCancellation()
        guard (1...Int(EBL_FX_MAX_STAGES)).contains(stages.count), stages.allSatisfy(\.valid) else {
            throw StudioError("This effects chain is invalid.")
        }
        let active = stages.filter { !$0.bypass }
        guard !active.isEmpty else { return self }
        let rows = active.flatMap(\.values)
        // Leave floating-point headroom between the two racks and the limiter.
        let result = ebl_apply_fx_headroom(handle, rows, Int32(active.count), { _, _ in Task.isCancelled ? 0 : 1 }, nil)
        guard let result else {
            try Task.checkCancellation()
            throw StudioError("Couldn’t render these effects. Try bypassing a stage or using a shorter track.")
        }
        return try StereoPCM(taking: result)
    }

    func matched(to reference: StereoPCM, amount: Double, base: ebl_settings) throws -> ebl_settings {
        var s = base
        var message = [CChar](repeating: 0, count: 512)
        let status = ebl_match_with_progress(handle, reference.handle, &s, amount, &message, Int32(message.count),
                                              { _, _ in Task.isCancelled ? 0 : 1 }, nil)
        if status == 2 { throw CancellationError() }
        guard status == 0 else {
            throw StudioError(message.withUnsafeBufferPointer { String(cString: $0.baseAddress!) })
        }
        return s
    }

    func rendered(_ settings: ebl_settings, rate wanted: Double? = nil,
                  progress: @escaping @Sendable (Double) -> Void = { _ in }) throws -> StereoPCM {
        let input: StereoPCM
        let conversionShare = wanted.map { $0 != rate ? 0.32 : 0.0 } ?? 0.0
        if let wanted, wanted != rate {
            guard (8000...384000).contains(wanted),
                  (duration * wanted).rounded() <= Double(Self.frameLimit) else {
                throw StudioError("This output rate would exceed the memory limit. Try a lower rate, a lossless format at the source rate, or a shorter track.")
            }
            let observer = ExportProgress { progress($0 * conversionShare) }
            let result = withExtendedLifetime(observer) {
                ebl_audio_resample_with_progress(handle, wanted, { value, context in
                    guard !Task.isCancelled, let context else { return 0 }
                    Unmanaged<ExportProgress>.fromOpaque(context).takeUnretainedValue().update(value)
                    return 1
                }, Unmanaged.passUnretained(observer).toOpaque())
            }
            if result == nil { try Task.checkCancellation() }
            input = try StereoPCM(taking: result)
        } else { input = self }
        try Task.checkCancellation()
        let observer = ExportProgress { progress(conversionShare + $0 * (1 - conversionShare)) }
        var s = settings
        let rendered = withExtendedLifetime(observer) {
            ebl_render(input.handle, &s, { value, context in
                guard !Task.isCancelled, let context else { return 0 }
                Unmanaged<ExportProgress>.fromOpaque(context).takeUnretainedValue().update(value)
                return 1
            }, Unmanaged.passUnretained(observer).toOpaque())
        }
        if let rendered { return try StereoPCM(taking: rendered) }
        try Task.checkCancellation()
        throw StudioError("Couldn't render the master. Try a shorter track or a lower sample rate.")
    }
}

private final class ExportProgress {
    let handler: @Sendable (Double) -> Void
    var last = -1.0
    init(_ handler: @escaping @Sendable (Double) -> Void) { self.handler = handler }
    func update(_ fraction: Double) {
        if fraction >= last + 0.01 || fraction == 1 { last = fraction; handler(fraction) }
    }
}

enum ExportFormat: String, CaseIterable, Identifiable, Sendable {
    case wav24 = "WAV · 24-bit PCM"
    case wav16 = "WAV · 16-bit PCM"
    case wav32 = "WAV · 32-bit float"
    case aiff = "AIFF · 24-bit PCM"
    case flac = "FLAC · 24-bit"
    case mp3 = "MP3 · 320 kbps"
    case aac = "M4A · AAC 256 kbps"
    case alac = "M4A · Apple Lossless 24-bit"

    var id: String { rawValue }
    var optionDetail: String {
        switch self {
        case .wav16: "16-bit PCM"
        case .wav24, .aiff: "24-bit PCM"
        case .wav32: "32-bit float"
        case .flac: "24-bit"
        case .mp3: "320 kbps"
        case .aac: "AAC 256 kbps"
        case .alac: "ALAC 24-bit"
        }
    }
    var bits: Int32 {
        switch self { case .wav16: 16; case .wav32: 32; default: 24 }
    }
    var ext: String {
        switch self {
        case .aiff: "aiff"
        case .flac: "flac"
        case .mp3: "mp3"
        case .aac, .alac: "m4a"
        default: "wav"
        }
    }
    // Require an audio subtype even when Launch Services returns a dynamic
    // identifier. Preserve .m4a rather than a generic MPEG-4 .mp4 extension.
    var type: UTType { UTType(filenameExtension: ext, conformingTo: .audio) ?? .audio }
    var isWav: Bool { ext == "wav" }

    func suggestedName(title: String, profile: String) -> String {
        // Include the extension explicitly. A title like "Mix.v2" must survive
        // the save panel without its last part becoming the file extension.
        // An AAC copy and a lossless archive share the same extension.
        let label = self == .aac ? " (AAC)" : self == .alac ? " (ALAC)" : ""
        let suffix = " - \(profile) Master\(label).\(ext)"
        let clean = title.components(separatedBy: CharacterSet(charactersIn: "/:")
            .union(.controlCharacters)).joined(separator: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
        var stem = ""
        let budget = 240 - suffix.utf8.count
        for character in clean {
            guard stem.utf8.count + character.utf8.count <= budget else { break }
            stem.append(character)
        }
        return (stem.isEmpty ? "Track" : stem) + suffix
    }

    var isLossy: Bool { self == .aac || self == .mp3 }
    var codec: String? {
        switch self {
        case .mp3: "mp3"
        case .aac: "aac"
        case .alac: "alac"
        default: nil
        }
    }
    func supports(rate: Double) -> Bool {
        switch self {
        case .mp3: [32_000, 44_100, 48_000].contains(rate)
        case .aac: [32_000, 44_100, 48_000, 64_000, 88_200, 96_000].contains(rate)
        case .alac: (8000...384000).contains(rate) && rate.rounded() == rate
        default: (8000...384000).contains(rate)
        }
    }
    func outputRate(_ requested: Double) -> Double {
        supports(rate: requested) ? requested : 48_000
    }
    func fits(_ rate: Double, source: Double, frames: Int, limit: Int = StereoPCM.frameLimit) -> Bool {
        supports(rate: rate) && (Double(frames) / source * rate).rounded() <= Double(limit)
    }
    func recommendedRate(source: Double, frames: Int, limit: Int = StereoPCM.frameLimit) -> Double {
        let preferred = outputRate(source)
        guard isLossy, !fits(preferred, source: source, frames: frames, limit: limit) else { return preferred }
        return [44_100.0, 32_000.0].first { fits($0, source: source, frames: frames, limit: limit) } ?? 32_000
    }
    func selectableRates(source: Double) -> [Double] {
        let automatic = outputRate(source)
        let candidates: [Double] = isLossy
            ? [32_000, 44_100, 48_000, 64_000, 88_200, 96_000]
            : [44_100, 48_000, 88_200, 96_000]
        return ([automatic] + candidates.filter { $0 != automatic && supports(rate: $0) }).sorted()
    }

    static var available: [ExportFormat] { allCases }
}

extension StereoPCM {
    /// Write only to a private staging URL. The system's file exporter handles the destination.
    func write(to url: URL, format: ExportFormat,
               progress: @escaping @Sendable (Double) -> Void = { _ in }) throws {
        if let codec = format.codec {
            guard format.supports(rate: rate) else { throw StudioError("Choose 44.1 or 48 kHz for this format.") }
            try CompressedWriter.write(self, to: url, codec: codec, progress: progress)
            return
        }
        if format.isWav || format == .flac {
            var message = [CChar](repeating: 0, count: 512)
            let result = format == .flac
                ? ebl_flac_write(handle, url.path, &message, Int32(message.count))
                : ebl_wav_write(handle, url.path, format.bits, &message, Int32(message.count))
            guard result == 0 else {
                throw StudioError(message.withUnsafeBufferPointer { String(cString: $0.baseAddress!) })
            }
        } else {
            try writeAIFF(to: url)
        }
    }

    private func writeAIFF(to url: URL) throws {
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate, AVNumberOfChannelsKey: 2,
            AVLinearPCMIsBigEndianKey: true, AVLinearPCMIsFloatKey: false, AVLinearPCMBitDepthKey: 24
        ]
        let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32,
                                   interleaved: false)
        let blockSize = 16_384
        guard let block = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(blockSize)),
              let channels = block.floatChannelData, let l = ebl_audio_channel(handle, 0),
              let r = ebl_audio_channel(handle, 1) else { throw StudioError("Couldn't allocate the export buffer.") }
        for i in stride(from: 0, to: frames, by: blockSize) {
            try Task.checkCancellation()
            let count = min(blockSize, frames - i)
            block.frameLength = AVAudioFrameCount(count)
            channels[0].update(from: l + i, count: count)
            channels[1].update(from: r + i, count: count)
            try file.write(from: block)
        }
    }
}

