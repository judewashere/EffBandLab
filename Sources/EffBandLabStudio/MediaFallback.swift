#if os(macOS)
import AudioToolbox
import Foundation

/// Optional fallback for machines whose AudioComponent registry exposes only PCM.
/// No shell or network. Accept only recognized, user-selected source containers.
/// The portable encoders and all DSP are independent of this local executable.
enum LocalMediaDecoder {
    static func readIfSupported(_ url: URL) throws -> (audio: StereoPCM, channels: Int)? {
        let suffix = url.pathExtension.lowercased()
        guard ["mp3", "m4a"].contains(suffix), url.isFileURL,
              let binary = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]
                .first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else { return nil }
        guard let metadata = MediaMetadata(url) else { return nil }
        let description = metadata.format, length = metadata.frames
        let codec = description.mFormatID
        let channels = Int(description.mChannelsPerFrame)
        let aac: [AudioFormatID] = [kAudioFormatMPEG4AAC, kAudioFormatMPEG4AAC_HE,
                                    kAudioFormatMPEG4AAC_HE_V2, kAudioFormatAppleLossless]
        guard channels == 1 || channels == 2, (8000...384000).contains(description.mSampleRate),
              suffix == "mp3" ? codec == kAudioFormatMPEGLayer3 : aac.contains(codec)
        else { return nil }
        guard length <= Int64(StereoPCM.frameLimit) + 8192 else {
            throw StudioError("This file is too long for the available memory. Choose a shorter track.")
        }

        let stage = try StagedFile(format: .wav32)
        let decoder = Process()
        decoder.executableURL = URL(fileURLWithPath: binary)
        decoder.arguments = ["-nostdin", "-hide_banner", "-loglevel", "error", "-xerror", "-n",
                             "-threads", "1", "-protocol_whitelist", "file",
                             "-f", suffix == "mp3" ? "mp3" : "mov", "-i", url.path,
                             "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1",
                             "-af", "atrim=end_sample=\(StereoPCM.frameLimit + 1)",
                             "-threads", "1", "-c:a", "pcm_f32le", "-f", "wav", stage.url.path]
        decoder.environment = ["LC_ALL": "C", "PATH": "/usr/bin:/bin"]
        decoder.standardInput = FileHandle.nullDevice
        decoder.standardOutput = FileHandle.nullDevice
        decoder.standardError = FileHandle.nullDevice
        try Task.checkCancellation()
        do { try decoder.run() }
        catch { return nil }
        while decoder.isRunning {
            if Task.isCancelled {
                decoder.terminate()
                decoder.waitUntilExit()
                throw CancellationError()
            }
            Thread.sleep(forTimeInterval: 0.015)
        }
        guard decoder.terminationReason == .exit, decoder.terminationStatus == 0 else {
            throw StudioError("This audio stream couldn’t be decoded completely. Check the file or choose a lossless copy.")
        }
        try Task.checkCancellation()
        let decoded = try StereoPCM.readSystemAudio(stage.url, timing: metadata.timing)
        guard decoded.channels == channels, decoded.audio.rate == description.mSampleRate else {
            throw StudioError("Channel count or sample rate changed during decoding. Try a PCM copy.")
        }
        return decoded
    }
}
#endif
