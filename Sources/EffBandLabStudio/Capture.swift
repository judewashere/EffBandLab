import AVFoundation
import Foundation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// The sink writes directly into a bounded, preallocated recorder. During I/O
/// polling reads only the engine's atomic meters. Each host timestamp has one
/// writer and is read only after the graph has stopped.
final class RecordingBuffer: @unchecked Sendable {
    private let handle: OpaquePointer
    let rate: Double
    let channels: Int
    let interfaceChannels: Int
    let capacity: Int
    private let routeDelay: Double
    private var inputTime: UInt64?
    private var outputTime: UInt64?

    static func frameBudget(rate: Double, channels: Int) -> Int {
        guard (8000...384000).contains(rate), (1...2).contains(channels) else { return 0 }
        let bytes = min(128 * 1024 * 1024, Int(ProcessInfo.processInfo.physicalMemory / 64))
        return min(StereoPCM.frameLimit, Int(rate * 300), bytes / (4 * channels))
    }

    init(rate: Double, channels: Int, maxFrames: Int? = nil, routeDelay: Double = 0, interfaceChannels: Int? = nil) throws {
        let budget = Self.frameBudget(rate: rate, channels: channels)
        let capacity = min(maxFrames ?? budget, budget)
        let inputs = interfaceChannels ?? channels
        guard capacity > 0, min(inputs, 2) == channels,
              let handle = ebl_recorder_create(rate, Int32(channels), Int64(capacity)) else {
            throw StudioError("Couldn't prepare the recording buffer. Choose a mono or stereo microphone and try again.")
        }
        self.handle = handle
        self.channels = channels
        self.interfaceChannels = inputs
        self.rate = rate
        self.capacity = capacity
        self.routeDelay = (0...2).contains(routeDelay) ? routeDelay : 0
    }

    deinit { ebl_recorder_free(handle) }

    var frames: Int { Int(ebl_recorder_frames(handle)) }
    var peak: Float { ebl_recorder_peak(handle) }
    var blockPeak: Float { ebl_recorder_block_peak(handle) }

    /// The sampler has its own output-only graph. Capture its dry stereo
    /// performance directly, without opening a microphone or input session.
    func pushPerformance(_ left: UnsafePointer<Float>, _ right: UnsafePointer<Float>, frames: Int32) {
        _ = ebl_recorder_push_planar(handle, left, right, frames)
    }

    func receiver() -> AVAudioSinkNodeReceiverBlock {
        { [self] timestamp, count, data in
            guard count > 0 else { return noErr }
            guard count <= UInt32.max / 8 else { return kAudio_ParamError }
            let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: data))
            guard !buffers.isEmpty, let left = buffers[0].mData?.assumingMemoryBound(to: Float.self),
                  buffers[0].mDataByteSize >= 4 * count else { return kAudio_ParamError }
            let accepted: Int32
            if buffers.count == 1, interfaceChannels == 2, buffers[0].mNumberChannels == 2,
               buffers[0].mDataByteSize >= 8 * count {
                accepted = ebl_recorder_push_interleaved(handle, left, Int32(count))
            } else {
                // A multichannel interface can expose extra planar channels.
                // The stereo recorder intentionally uses only inputs 1 & 2.
                guard buffers.count == interfaceChannels, buffers[0].mNumberChannels == 1 else { return kAudio_ParamError }
                var right: UnsafePointer<Float>?
                if channels == 2 {
                    guard buffers[1].mNumberChannels == 1, buffers[1].mDataByteSize >= 4 * count,
                          let r = buffers[1].mData else { return kAudio_ParamError }
                    right = UnsafePointer(r.assumingMemoryBound(to: Float.self))
                }
                accepted = ebl_recorder_push_planar(handle, left, right, Int32(count))
            }
            if accepted > 0, inputTime == nil {
                inputTime = timestamp.pointee.mFlags.contains(.hostTimeValid) ? timestamp.pointee.mHostTime : 0
            }
            return noErr
        }
    }

    func playbackBlock(_ player: Preview) -> AVAudioSourceNodeRenderBlock {
        let render = player.makeRenderBlock()
        return { [self] silence, timestamp, count, data in
            if count > 0, outputTime == nil {
                outputTime = timestamp.pointee.mFlags.contains(.hostTimeValid) ? timestamp.pointee.mHostTime : 0
            }
            return render(silence, timestamp, count, data)
        }
    }

    /// If input starts before the first audible backing frame, place the
    /// recording earlier by the measured interval. Use route latency only
    /// when a device omits usable timestamps.
    var alignmentDelay: Double {
        guard let i = inputTime, let o = outputTime, i > 0, o > 0, i != o else { return routeDelay }
        let delay = AVAudioTime.seconds(forHostTime: max(i, o) - min(i, o))
        return delay <= 2 ? (o > i ? delay : -delay) : routeDelay
    }

    func finish() throws -> StereoPCM {
        guard frames > 0 else {
            throw StudioError("No sound reached the recorder. Check the microphone connection and try again.")
        }
        return try StereoPCM(taking: ebl_recorder_finish(handle))
    }
}

struct RecordingGuide {
    let player: Preview
    let start: Double
    let resume: Double
    let looping: Bool

    func begin() {
        player.loop(false)
        player.seek(start)
        player.play(true)
    }

    func restore() {
        player.play(false)
        player.seek(resume)
        player.loop(looping)
    }
}

@MainActor protocol RecordingDevice: AnyObject {
    var needsDiscoveryAccess: Bool { get }
    func microphones(find: Bool) throws -> MicrophoneList?
    var currentMicrophone: Microphone? { get }
    func authorize() async throws
    func start(guide: RecordingGuide?, microphone: String?) async throws -> RecordingBuffer
    var running: Bool { get }
    func stop()
}

/// Only an explicit start creates a capture graph. Only the optional guide
/// connects to an output. The mic is never monitored live.
@MainActor final class MicrophoneDevice: RecordingDevice {
    private var engine: AVAudioEngine?
    private var guide: RecordingGuide?
    private let routes = MicrophoneRoutes()
    var running: Bool { engine?.isRunning == true }
    var needsDiscoveryAccess: Bool { routes.needsDiscoveryAccess }
    func microphones(find: Bool) throws -> MicrophoneList? { try routes.microphones(find: find) }
    var currentMicrophone: Microphone? {
        #if os(iOS)
        routes.current()
        #else
        engine.flatMap { routes.current($0.inputNode) }
        #endif
    }

    func authorize() async throws {
        guard Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") != nil else {
            throw StudioError("Open the installed EffBandLab app to record with a microphone.")
        }
        #if os(iOS)
        guard await AVAudioApplication.requestRecordPermission() else {
            throw StudioError("Microphone access is off. In Settings, open Privacy & Security → Microphone, then enable EffBandLab.")
        }
        #else
        guard await AVCaptureDevice.requestAccess(for: .audio) else {
            throw StudioError("Microphone access is off. In System Settings, open Privacy & Security → Microphone, then enable EffBandLab.")
        }
        #endif
    }

    func start(guide: RecordingGuide?, microphone: String?) async throws -> RecordingBuffer {
        guard Preview.hasMixer else { throw StudioError("The system audio mixer is unavailable.") }
        #if os(iOS)
        try await routes.route(selected: microphone)
        try Task.checkCancellation()
        #else
        guard let available = try routes.microphones(find: false), !available.inputs.isEmpty else {
            throw StudioError("Connect a microphone and try again.")
        }
        if let microphone, available.input(microphone) == nil { throw Microphone.disconnected }
        #endif
        let graph = AVAudioEngine()
        engine = graph
        let input = graph.inputNode
        #if os(macOS)
        try routes.route(input, selected: microphone)
        #endif
        guard let proposed = currentMicrophone, microphone == nil || proposed.id == microphone else {
            throw Microphone.mismatch
        }
        let hardware = input.inputFormat(forBus: 0)
        let format = input.outputFormat(forBus: 0)
        guard hardware.channelCount > 0, hardware.sampleRate > 0, format.commonFormat == .pcmFormatFloat32,
              format.channelCount > 0, (!format.isInterleaved || format.channelCount <= 2),
              (8000...384000).contains(format.sampleRate) else {
            throw StudioError("Select a microphone with a supported input format and try again.")
        }
        var latency = guide == nil ? 0 : input.presentationLatency + graph.outputNode.presentationLatency
        #if os(iOS)
        if latency == 0 && guide != nil {
            let session = AVAudioSession.sharedInstance()
            latency = session.inputLatency + session.outputLatency
        }
        #endif
        let buffer = try RecordingBuffer(rate: format.sampleRate, channels: min(2, Int(format.channelCount)),
                                         routeDelay: latency, interfaceChannels: Int(format.channelCount))
        let sink = AVAudioSinkNode(receiverBlock: buffer.receiver())
        graph.attach(sink)
        graph.connect(input, to: sink, format: format)
        if let guide {
            guard graph.outputNode.outputFormat(forBus: 0).sampleRate > 0,
                  let output = AVAudioFormat(standardFormatWithSampleRate: guide.player.rate, channels: 2) else {
                throw StudioError("Connect headphones or turn off play-along and try again.")
            }
            let node = AVAudioSourceNode(format: output, renderBlock: buffer.playbackBlock(guide.player))
            graph.attach(node)
            graph.connect(node, to: graph.mainMixerNode, format: output)
            self.guide = guide
            guide.begin()
        }
        graph.prepare()
        guard currentMicrophone?.id == proposed.id else { throw Microphone.mismatch }
        try graph.start()
        guard currentMicrophone?.id == proposed.id else { throw Microphone.mismatch }
        return buffer
    }

    func stop() {
        engine?.stop()
        engine = nil
        guide?.restore()
        guide = nil
        #if os(iOS)
        routes.release()
        #endif
    }
}
