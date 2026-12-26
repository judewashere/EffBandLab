import AudioToolbox
import Foundation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// A decoder can return the presentation range, all packet samples or a
/// stream with just the priming removed. Never trim a second time. Leave
/// unusual lengths alone rather than estimating a duration from the bitrate.
struct PacketTiming: Sendable {
    let frames: Int
    let raw: Int
    private let delay: Int
    let packet: Int
    let mp3: Bool

    init?(frames: Int64, delay: Int, padding: Int, packet: Int, mp3: Bool) {
        guard frames > 0, frames <= 345_600_000, (0...16_384).contains(delay),
              (0...16_384).contains(padding), delay + padding > 0,
              (1...4096).contains(packet) else { return nil }
        self.frames = Int(frames)
        self.packet = packet
        raw = Int(frames) + delay + padding
        self.delay = delay
        self.mp3 = mp3
    }

    func range(decoded: Int, sourceFormat: AudioFormatID = kAudioFormatLinearPCM) -> Range<Int> {
        let whole = 0..<decoded
        guard decoded > frames else { return whole }
        // ExtAudioFile compensates for the 529-sample MP3 synthesis delay
        // even when it returns every packet without applying the Xing tag.
        // In that case only the encoder delay remains at the front. A PCM
        // fallback may still include the synthesis delay in a raw decode.
        let padding = raw - frames - delay
        let lead = delay + (mp3 && sourceFormat != kAudioFormatMPEGLayer3 ? min(padding, 529) : 0)
        let start: Int
        if decoded == raw {
            start = lead
        } else if mp3 && decoded == raw + packet {
            start = lead + packet
        } else if decoded == raw - lead {
            start = 0
        } else if decoded == frames + lead {
            start = lead
        } else { return whole }
        return start..<(start + frames)
    }

    static func read(_ url: URL, file: ExtAudioFileRef, format: AudioStreamBasicDescription) -> PacketTiming? {
        let mp3 = format.mFormatID == kAudioFormatMPEGLayer3
        guard mp3 || format.mFormatID == kAudioFormatMPEG4AAC || format.mFormatID == kAudioFormatAppleLossless
        else { return nil }
        if mp3 {
            var tag = ebl_mp3_metadata()
            if ebl_mp3_inspect(url.path, &tag) != 0, tag.truncated == 0,
               Double(tag.sample_rate) == format.mSampleRate, tag.pcm_frames > 0 {
                return PacketTiming(frames: tag.pcm_frames, delay: Int(tag.delay), padding: Int(tag.padding),
                                    packet: Int(tag.samples_per_packet), mp3: true)
            }
        }
        var audioFile: AudioFileID?
        var size = UInt32(MemoryLayout<AudioFileID?>.size)
        guard ExtAudioFileGetProperty(file, kExtAudioFileProperty_AudioFile, &size, &audioFile) == noErr,
              let audioFile else { return nil }
        var table = AudioFilePacketTableInfo()
        size = UInt32(MemoryLayout<AudioFilePacketTableInfo>.size)
        guard AudioFileGetProperty(audioFile, kAudioFilePropertyPacketTableInfo, &size, &table) == noErr,
              table.mNumberValidFrames > 0 else { return nil }
        return PacketTiming(frames: table.mNumberValidFrames, delay: Int(table.mPrimingFrames),
                            padding: Int(table.mRemainderFrames), packet: Int(format.mFramesPerPacket), mp3: mp3)
    }
}

/// Reading the stream description doesn't instantiate a PCM converter.
struct MediaMetadata {
    let format: AudioStreamBasicDescription
    let frames: Int64
    let timing: PacketTiming?

    static func sourceCodec(_ url: URL) -> String? {
        guard ["mp3", "m4a"].contains(url.pathExtension.lowercased()) else { return nil }
        let scope = url.startAccessingSecurityScopedResource()
        defer { if scope { url.stopAccessingSecurityScopedResource() } }
        guard let description = MediaMetadata(url)?.format else { return nil }
        switch description.mFormatID {
        case kAudioFormatMPEGLayer3: return "MP3"
        case kAudioFormatAppleLossless: return "ALAC"
        case kAudioFormatMPEG4AAC, kAudioFormatMPEG4AAC_HE, kAudioFormatMPEG4AAC_HE_V2: return "AAC"
        default: return nil
        }
    }

    init?(_ url: URL) {
        var input: ExtAudioFileRef?
        guard ExtAudioFileOpenURL(url as CFURL, &input) == noErr, let input else { return nil }
        defer { ExtAudioFileDispose(input) }
        var description = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        guard ExtAudioFileGetProperty(input, kExtAudioFileProperty_FileDataFormat,
                                      &size, &description) == noErr else { return nil }
        var count: Int64 = 0
        size = UInt32(MemoryLayout<Int64>.size)
        if ExtAudioFileGetProperty(input, kExtAudioFileProperty_FileLengthFrames, &size, &count) != noErr {
            count = 0
        }
        format = description
        frames = count
        timing = PacketTiming.read(url, file: input, format: description)
    }
}
