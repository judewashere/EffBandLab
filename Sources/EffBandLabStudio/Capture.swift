import AVFoundation
import Foundation
import os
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
    private var inputOffset = 0.0
    private var outputOffset = 0.0
    private var backingPreroll = 0.0
    private var skip = 0
    private var outputCursor = 0
    private var tempo = TempoGrid()
    private var playbackStart = 0.0
    private let remaining = OSAllocatedUnfairLock(initialState: 0)

    /// Called once, before the graph starts. The sink and source count their
    /// own frames because a USB input can run at a different rate to the mix.
    func configure(tempo: TempoGrid, start: Double, outputRate: Double) {
        self.tempo = tempo
        self.playbackStart = start
        inputTime = nil
        outputTime = nil
        inputOffset = 0
        outputOffset = 0
        backingPreroll = 0
        skip = tempo.beatFrame(tempo.countBeats, rate: rate)
        outputCursor = -tempo.beatFrame(tempo.countBeats, rate: outputRate)
        remaining.withLock { $0 = tempo.countBeats }
    }

    var countRemaining: Int { frames > 0 ? 0 : remaining.withLock { $0 } }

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
            let leading = min(skip, Int(count))
            if leading > 0 {
                skip -= leading
                let beats = Int(ceil(Double(skip) / (rate * tempo.secondsPerBeat)))
                _ = remaining.withLockIfAvailable { $0 = min(beats, tempo.countBeats) }
                if leading == Int(count) { return noErr }
            }
            let length = Int32(Int(count) - leading)
            let accepted: Int32
            if buffers.count == 1, interfaceChannels == 2, buffers[0].mNumberChannels == 2,
               buffers[0].mDataByteSize >= 8 * count {
                accepted = ebl_recorder_push_interleaved(handle, left + leading * 2, length)
            } else {
                // A multichannel interface can expose extra planar channels.
                // The stereo recorder intentionally uses only inputs 1 & 2.
                guard buffers.count == interfaceChannels, buffers[0].mNumberChannels == 1 else { return kAudio_ParamError }
                var right: UnsafePointer<Float>?
                if channels == 2 {
                    guard buffers[1].mNumberChannels == 1, buffers[1].mDataByteSize >= 4 * count,
                          let r = buffers[1].mData else { return kAudio_ParamError }
                    right = UnsafePointer(r.assumingMemoryBound(to: Float.self) + leading)
                }
                accepted = ebl_recorder_push_planar(handle, left + leading, right, length)
            }
            if accepted > 0, inputTime == nil {
                inputTime = timestamp.pointee.mFlags.contains(.hostTimeValid) ? timestamp.pointee.mHostTime : 0
                inputOffset = Double(leading) / rate
            }
            return noErr
        }
    }

    func playbackBlock(_ player: Preview?) -> AVAudioSourceNodeRenderBlock {
        let playbackRate = player?.rate ?? rate
        let start = Int((playbackRate * playbackStart).rounded())
        return { [self] silence, timestamp, count, data in
            guard count > 0 else { return noErr }
            let buffers = UnsafeMutableAudioBufferListPointer(data)
            guard count <= UInt32.max / 4, buffers.count == 2,
                  buffers[0].mNumberChannels == 1, buffers[1].mNumberChannels == 1,
                  buffers[0].mDataByteSize >= 4 * count, buffers[1].mDataByteSize >= 4 * count,
                  let left = buffers[0].mData?.assumingMemoryBound(to: Float.self),
                  let right = buffers[1].mData?.assumingMemoryBound(to: Float.self) else { return kAudio_ParamError }
            silence.pointee = false
            let n = Int(count)
            let leading = min(n, max(0, -outputCursor))
            if leading > 0 || player == nil {
                left.update(repeating: 0, count: n)
                right.update(repeating: 0, count: n)
            }
            if leading > 0 {
                tempo.addClicks(left, right, from: outputCursor, frames: leading, rate: playbackRate)
                outputCursor += leading
            }
            let rest = n - leading
            guard rest > 0 else { return noErr }
            if let player {
                // The recording graph owns the click here. A very long
                // latency-compensated rack can return silent priming blocks.
                // Do not mark those as the beginning of audible playback.
                var advanced: Int32 = 0
                _ = ebl_player_render_timed(player.handle, left + leading, right + leading, Int32(rest), &advanced)
                if outputTime == nil && advanced == 0 {
                    backingPreroll += Double(rest) / playbackRate
                    return noErr
                }
            }
            if outputTime == nil {
                outputTime = timestamp.pointee.mFlags.contains(.hostTimeValid) ? timestamp.pointee.mHostTime : 0
                outputOffset = Double(leading) / playbackRate
            }
            if tempo.click {
                tempo.addClicks(left + leading, right + leading, from: start + outputCursor, frames: rest, rate: playbackRate)
            }
            outputCursor += rest
            return noErr
        }
    }

    /// If input starts before the first audible backing frame, place the
    /// recording earlier by the measured interval. Use route latency only
    /// when a device omits usable timestamps.
    var alignmentDelay: Double {
        let fallback = outputTime == nil ? routeDelay : min(2, routeDelay + backingPreroll)
        guard let i = inputTime, let o = outputTime, i > 0, o > 0, i != o || inputOffset != outputOffset else { return fallback }
        let delay = AVAudioTime.seconds(forHostTime: max(i, o) - min(i, o))
        let aligned = (o > i ? delay : -delay) + outputOffset - inputOffset
        return abs(aligned) <= 2 ? aligned : fallback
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
    func configure(tempo: TempoGrid, start: Double, availableFrames: Int)
    func start(guide: RecordingGuide?, microphone: String?) async throws -> RecordingBuffer
    var running: Bool { get }
    func stop()
}

/// Only an explicit start creates a capture graph. Only an optional guide or
/// metronome connects to output. The mic is never monitored live.
@MainActor final class MicrophoneDevice: RecordingDevice {
    private var engine: AVAudioEngine?
    private var guide: RecordingGuide?
    private var tempo = TempoGrid()
    private var startTime = 0.0
    private var availableFrames = StereoPCM.frameLimit

    func configure(tempo: TempoGrid, start: Double, availableFrames: Int) {
        self.tempo = tempo
        startTime = start
        self.availableFrames = availableFrames
    }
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
        let monitor = guide != nil || tempo.click || tempo.countBeats > 0
        var latency = monitor ? input.presentationLatency + graph.outputNode.presentationLatency : 0
        #if os(iOS)
        if latency == 0 && monitor {
            let session = AVAudioSession.sharedInstance()
            latency = session.inputLatency + session.outputLatency
        }
        #endif
        let buffer = try RecordingBuffer(rate: format.sampleRate, channels: min(2, Int(format.channelCount)),
                                         maxFrames: availableFrames, routeDelay: latency, interfaceChannels: Int(format.channelCount))
        let outputRate = guide?.player.rate ?? format.sampleRate
        buffer.configure(tempo: tempo, start: startTime, outputRate: outputRate)
        let sink = AVAudioSinkNode(receiverBlock: buffer.receiver())
        graph.attach(sink)
        graph.connect(input, to: sink, format: format)
        if monitor {
            guard graph.outputNode.outputFormat(forBus: 0).sampleRate > 0,
                  let output = AVAudioFormat(standardFormatWithSampleRate: outputRate, channels: 2) else {
                throw StudioError("Connect headphones or turn off play-along, metronome and count-in.")
            }
            let node = AVAudioSourceNode(format: output, renderBlock: buffer.playbackBlock(guide?.player))
            graph.attach(node)
            graph.connect(node, to: graph.mainMixerNode, format: output)
            self.guide = guide
            guide?.begin()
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
