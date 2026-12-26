import AVFoundation
import Foundation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// A separate actor serializes program changes independently of file I/O or
/// measurement. Cancelled edits waiting behind other edits cost no DSP setup.
actor LiveMixer {
    func publish(_ track: Track, route: FXRoute, settings: ebl_settings) throws {
        try Task.checkCancellation()
        let stages = route.stages
        var master = settings
        let result: Int32
        if route.layers.isEmpty {
            result = ebl_player_set_live(track.player.handle, stages.flatMap(\.values), Int32(stages.count),
                                         &master, settings.input_gain_db)
        } else {
            result = route.layers.withRows(inserts: true) { rows in
                ebl_player_set_layers(track.player.handle, rows, Int32(rows.count),
                                      stages.flatMap(\.values), Int32(stages.count), &master, settings.input_gain_db)
            }
        }
        guard result != 0 else {
            throw StudioError("Couldn't prepare live effects. Try bypassing an effect or shortening a delay.")
        }
    }
}

/// Exactly one immutable source per player. Transport is atomic in C++.
/// Live effects and mastering run in the source node's render callback.
final class Preview: @unchecked Sendable {
    let handle: OpaquePointer
    let rate: Double
    let frames: Int
    let beats = BeatMonitor()

    init(_ audio: StereoPCM) throws {
        guard let p = ebl_player_create() else { throw StudioError("Couldn't start a preview player.") }
        guard ebl_player_try_set_source(p, audio.handle) != 0 else {
            ebl_player_free(p)
            throw StudioError("There isn't enough memory to preview the track.")
        }
        handle = p
        rate = audio.rate
        frames = audio.frames
    }
    deinit { ebl_player_free(handle) }

    func request() -> UInt64 { ebl_player_request(handle) }
    func seek(_ seconds: Double) { ebl_player_seek(handle, seconds) }
    func play(_ value: Bool) { ebl_player_set_playing(handle, value ? 1 : 0) }
    func original(_ value: Bool) { ebl_player_set_original(handle, value ? 1 : 0) }
    func loop(_ value: Bool) { ebl_player_set_loop(handle, value ? 1 : 0) }
    func levelMatch(_ value: Bool) { ebl_player_set_level_match(handle, value ? 1 : 0) }
    var liveLatency: Int { Int(ebl_player_live_latency(handle)) }
    var meters: ebl_meters {
        var m = ebl_meters()
        ebl_player_meters(handle, &m)
        return m
    }

    func master(_ settings: ebl_settings, request: UInt64, effects: EffectInput? = nil) throws -> Mix {
        var s = settings, m = Measurement()
        let result: Int32
        if let effects, let sum = effects.layerSum {
            result = ebl_player_master_with_mix(handle, effects.audio.handle, sum.handle, &s, request, &m.stats,
                                                Int32(Measurement.buckets), &m.mins, &m.maxs)
        } else {
            result = ebl_player_master_from(handle, effects?.audio.handle, &s, request, &m.stats,
                                            Int32(Measurement.buckets), &m.mins, &m.maxs)
        }
        guard result != 0 else {
            try Task.checkCancellation()
            throw StudioError("The preview could not be rendered. Try adjusting a control or shortening the file.")
        }
        return Mix(settings: s, measurement: m, effects: effects)
    }

    /// Defined outside the main actor so the audio thread never hops executors.
    func makeSourceNode(format: AVAudioFormat) -> AVAudioSourceNode {
        AVAudioSourceNode(format: format, renderBlock: makeRenderBlock())
    }

    func makeRenderBlock() -> AVAudioSourceNodeRenderBlock {
        { [self] silence, _, count, list in
            let buffers = UnsafeMutableAudioBufferListPointer(list)
            guard count <= UInt32.max / 4, buffers.count == 2,
                  buffers[0].mNumberChannels == 1, buffers[1].mNumberChannels == 1,
                  let left = buffers[0].mData, let right = buffers[1].mData,
                  buffers[0].mDataByteSize >= count * 4, buffers[1].mDataByteSize >= count * 4 else {
                return kAudio_ParamError
            }
            silence.pointee = false
            let l = left.assumingMemoryBound(to: Float.self), r = right.assumingMemoryBound(to: Float.self)
            let monitor = beats.read()
            guard monitor.tempo.click else {
                ebl_player_render(handle, l, r, Int32(count))
                return noErr
            }
            // Positions come from the actual render call. UI meters can
            // block on the control mutex and must stay off this thread.
            var advanced: Int32 = 0
            var position = Int(ebl_player_render_timed(handle, l, r, Int32(count), &advanced))
            var cursor = 0
            while cursor < Int(advanced) && position < frames {
                let n = min(Int(advanced) - cursor, frames - position)
                monitor.tempo.addClicks(l + cursor, r + cursor, from: position + monitor.offset, frames: n, rate: rate)
                cursor += n
                position = 0
            }
            return noErr
        }
    }

    /// Initializing an audio graph can raise an Objective-C exception if the
    /// system audio registry is unavailable. Check before requesting any I/O.
    static var hasMixer: Bool {
        var description = AudioComponentDescription(componentType: kAudioUnitType_Mixer,
                                                    componentSubType: kAudioUnitSubType_MultiChannelMixer,
                                                    componentManufacturer: kAudioUnitManufacturer_Apple,
                                                    componentFlags: 0, componentFlagsMask: 0)
        return AudioComponentFindNext(nil, &description) != nil
    }
}

@MainActor
protocol PreviewOutput: AnyObject {
    var running: Bool { get }
    func start(_ player: Preview) throws
    func fadeThenStop()
    func stop()
}

@MainActor
final class AudioOutput: PreviewOutput {
    private var engine: AVAudioEngine?
    private var pauseTask: Task<Void, Never>?
    #if os(iOS)
    private var sessionActive = false
    #endif
    var running: Bool { engine?.isRunning == true }

    func start(_ player: Preview) throws {
        try start(rate: player.rate, render: player.makeRenderBlock())
    }

    func start(rate: Double, render: @escaping AVAudioSourceNodeRenderBlock) throws {
        pauseTask?.cancel()
        guard Preview.hasMixer else {
            throw StudioError("The system audio mixer is unavailable. You can still export the master.")
        }
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default)
        try session.setActive(true)
        sessionActive = true
        #endif

        if let engine, engine.isRunning { return }
        guard let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2) else {
            throw StudioError("This sample rate can't be played on the current audio device.")
        }
        let next = AVAudioEngine()
        guard next.outputNode.outputFormat(forBus: 0).sampleRate > 0 else {
            throw StudioError("Choose an audio output, then press Play again.")
        }
        let source = AVAudioSourceNode(format: format, renderBlock: render)
        next.attach(source)
        next.connect(source, to: next.mainMixerNode, format: format)
        next.prepare()
        try next.start()
        engine = next
    }

    func fadeThenStop() {
        pauseTask?.cancel()
        // A rendered final frame may still be waiting in a device or wireless
        // output buffer. Leave the graph alive until it can reach the speakers.
        let latency = engine?.outputNode.presentationLatency ?? 0
        let delay = Self.drainDelay(latency: latency)
        pauseTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            self?.stop()
        }
    }

    static func drainDelay(latency: Double) -> Double {
        max(0.09, min(5, (latency.isFinite ? latency : 0) + 0.05))
    }

    func stop() {
        pauseTask?.cancel()
        engine?.stop()
        engine = nil
        #if os(iOS)
        if sessionActive {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            sessionActive = false
        }
        #endif
    }
}
