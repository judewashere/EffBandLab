import Foundation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

enum LayerTool { case sampler, recorder, timeline, importTracks([URL]) }
enum LayerOperation { case add(TrackSource), duplicate, remove, offset(Int) }
enum LayerAdjustment {
    case level(Double), pan(Double), mute, solo, inserts([FXStage], group: String?)

    var group: String? {
        switch self {
        case .level: "level"
        case .pan: "pan"
        case .mute, .solo: nil
        case .inserts(_, let group): group
        }
    }
}

/// A layer retains dry PCM, its edit seed and a small waveform. Duplicate
/// layers share this asset without keeping past preview graphs alive.
final class LayerAsset: Sendable, Equatable {
    let audio: StereoPCM
    let seed: SampleSeed
    let edited: Bool
    let codec: String?
    let peaks: [Float]

    init(_ track: Track) {
        audio = track.audio
        seed = track.sampleSeed ?? SampleSeed(track)
        edited = track.sampleSeed != nil
        codec = track.codec
        let mins = track.source.mins, maxs = track.source.maxs
        let stride = Measurement.buckets / 240
        var result = [Float](repeating: 0, count: 240)
        for i in mins.indices {
            let bucket = min(result.count - 1, i / stride)
            result[bucket] = max(result[bucket], abs(mins[i]), abs(maxs[i]))
        }
        peaks = result
    }

    static func == (lhs: LayerAsset, rhs: LayerAsset) -> Bool { lhs === rhs }
}

struct StudioLayer: Identifiable, Sendable, Equatable {
    var id: UInt64 = .random(in: 1...UInt64.max)
    var asset: LayerAsset
    var title: String
    var inserts: [FXStage]
    // A browser project can bypass its entire rack independently of the
    // individual slots. Keep its exact mask until this rack is edited.
    var bypassedRack: [FXStage]?
    var originalRegion: ProjectRegion?
    var level = 0.0
    var pan = 0.0
    var muted = false
    var solo = false
    var offset = 0

    init(_ track: Track, inserts: [FXStage] = []) {
        self.asset = LayerAsset(track)
        self.title = track.title
        self.inserts = inserts
    }

    var audio: StereoPCM { asset.audio }
    var enabled: [FXStage] { inserts.filter { !$0.bypass } }
    var end: Int { offset + audio.frames }
    var unity: Bool { offset == 0 && !muted && !solo && pan == 0 && level == 0 }
    var start: Double { Double(offset) / audio.rate }
}

struct Arrangement: Sendable, Equatable {
    static let limit = Int(EBL_MAX_LAYERS)
    private(set) var layers: [StudioLayer] = []
    private(set) var active: UInt64?
    // Match the web project. Appending, muting and balancing layers must
    // not change the automatic gain measured on the first dry source.
    private(set) var inputGain: Double?
    var selected: StudioLayer? { layers.first { $0.id == active } }
    var mixed: Bool { layers.count > 1 || layers.first?.unity == false }
    var mixLayers: [StudioLayer] { mixed ? layers : [] }
    var frames: Int { layers.map(\.end).max() ?? 0 }
    var rate: Double { layers.first?.audio.rate ?? 0 }
    var full: Bool { layers.count >= Self.limit }
    var hasSolo: Bool { layers.contains(where: \.solo) }

    init() {}
    init(restoring layers: [StudioLayer], selected index: Int, dryGain: Double) throws {
        try Self.validate(layers)
        guard layers.indices.contains(index), (-20...20).contains(dryGain) else {
            throw StudioError("This project has an invalid active layer or gain.")
        }
        self.layers = layers
        active = layers[index].id
        inputGain = dryGain
    }
    init(_ track: Track, inserts: [FXStage]) {
        let layer = StudioLayer(track, inserts: inserts)
        layers = [layer]
        active = layer.id
        inputGain = track.autoGain
    }

    func audible(_ layer: StudioLayer) -> Bool { !layer.muted && (!hasSolo || layer.solo) }

    mutating func select(_ id: UInt64) {
        if layers.contains(where: { $0.id == id }) { active = id }
    }

    mutating func append(_ layer: StudioLayer) throws {
        guard !full else { throw StudioError("A mix can hold eight layers. Remove a layer before adding another.") }
        let next = layers + [layer]
        try Self.validate(next)
        layers = next
        active = layer.id
    }

    mutating func duplicate() throws {
        guard var layer = selected else { throw StudioError("Select a layer to duplicate.") }
        layer.id = .random(in: 1...UInt64.max)
        layer.title += " copy"
        try append(layer)
    }

    mutating func remove() throws {
        guard let index = layers.firstIndex(where: { $0.id == active }) else {
            throw StudioError("Select a layer to remove.")
        }
        if layers.count == 1 {
            self = Arrangement()
            return
        }
        layers.remove(at: index)
        active = layers[min(index, layers.count - 1)].id
    }

    mutating func edit(_ id: UInt64, _ transform: (inout StudioLayer) -> Void) throws {
        guard let i = layers.firstIndex(where: { $0.id == id }) else { throw StudioError("Select a layer to edit.") }
        var next = layers
        transform(&next[i])
        guard next[i].id == id else { throw StudioError("Layer identity changed while editing.") }
        try Self.validate(next)
        layers = next
        active = id
    }

    func validate() throws {
        guard selected != nil else { throw StudioError("Choose an audio layer.") }
        try Self.validate(layers)
    }

    static func validate(_ layers: [StudioLayer]) throws {
        guard let first = layers.first, layers.count <= limit else { throw StudioError("Choose one to eight layers.") }
        var ids = Set<UInt64>()
        var unique = Set<ObjectIdentifier>()
        var originals = Set<ObjectIdentifier>()
        var total = 0
        var sourceFrames = 0
        for layer in layers {
            guard layer.id != 0, ids.insert(layer.id).inserted, layer.audio.rate == first.audio.rate,
                  (-60...12).contains(layer.level), (-1...1).contains(layer.pan),
                  layer.inserts.count <= FXBus.capacity, layer.inserts.allSatisfy(\.valid) else {
                throw StudioError("Check the layer audio, level, balance and effects.")
            }
            guard layer.offset >= 0 && layer.offset <= StereoPCM.frameLimit - layer.audio.frames else {
                throw StudioError("This layer would exceed the track length limit. Move it earlier or choose a shorter clip.")
            }
            for pcm in [layer.audio, layer.asset.seed.source] where unique.insert(ObjectIdentifier(pcm)).inserted {
                total += pcm.frames
            }
            // A short web trim can still retain a full-length backing file.
            // Enforce the backup budget before accepting any structural edit.
            let input = layer.originalRegion?.audio ?? layer.audio
            if originals.insert(ObjectIdentifier(input)).inserted { sourceFrames += input.frames }
        }
        guard max(total, sourceFrames) <= 2 * StereoPCM.frameLimit else {
            throw StudioError("These layers are too large for this device. Try a shorter clip or remove a layer.")
        }
    }
}

/// The C++ player copies the rows and retains its own PCM references before
/// returning. All Swift arrays and borrowed channel handles outlive that call.
extension Array where Element == StudioLayer {
    func withRows<R>(inserts: Bool, _ operation: ([ebl_layer]) throws -> R) rethrows -> R {
        let programs = map { inserts ? $0.enabled : [] }
        let parameters = programs.flatMap { $0.flatMap(\.values) }
        return try withExtendedLifetime(self) {
            try parameters.withUnsafeBufferPointer { data in
                var cursor = 0
                var rows = [ebl_layer]()
                rows.reserveCapacity(count)
                for (i, layer) in enumerated() {
                    var row = ebl_layer()
                    row.audio = layer.audio.handle
                    row.id = layer.id
                    row.offset_frames = Int64(layer.offset)
                    row.gain = pow(10, layer.level / 20)
                    row.pan = layer.pan
                    row.solo = layer.solo ? 1 : 0
                    row.mute = layer.muted ? 1 : 0
                    row.count = Int32(programs[i].count)
                    row.stages = row.count == 0 ? nil : data.baseAddress?.advanced(by: cursor)
                    rows.append(row)
                    cursor += Int(row.count) * Int(EBL_FX_STRIDE)
                }
                return try operation(rows)
            }
        }
    }

    func summed(rate: Double, frames: Int, inserts: Bool,
                progress: @escaping @Sendable (Double) -> Void = { _ in }) throws -> StereoPCM {
        try Task.checkCancellation()
        let observer = ExportProgress(progress)
        let raw = withRows(inserts: inserts) { rows in
            withExtendedLifetime(observer) {
                ebl_mix_layers(rows, Int32(rows.count), rate, Int64(frames), { value, context in
                    guard !Task.isCancelled, let context else { return 0 }
                    Unmanaged<ExportProgress>.fromOpaque(context).takeUnretainedValue().update(value)
                    return 1
                }, Unmanaged.passUnretained(observer).toOpaque())
            }
        }
        guard let raw else {
            try Task.checkCancellation()
            throw StudioError("Couldn’t mix these layers. Try a shorter clip or bypass an effect.")
        }
        return try StereoPCM(taking: raw)
    }
}

extension StudioWorker {
    func editedAudio(_ audio: StereoPCM, title: String, codec: String) throws -> Track {
        try Task.checkCancellation()
        return try Track(audio, title: title, channels: 2, codec: codec)
    }

    /// Convert a new source only once, at insertion. Timeline coordinates
    /// are integer frames at the first layer's rate for the project's lifetime.
    func layer(_ input: Track, rate: Double, offset: Double = 0, level: Double = 0) throws -> StudioLayer {
        try Task.checkCancellation()
        guard (8000...384000).contains(rate), offset.isFinite, (-2...Double(StereoPCM.frameLimit) / rate).contains(offset),
              (-24...12).contains(level), (input.duration * rate).rounded() <= Double(StereoPCM.frameLimit) else {
            throw StudioError("Check the take's length, start time and level.")
        }
        let start = Int((offset * rate).rounded())
        var audio = input.audio
        if input.rate != rate {
            let converted = ebl_audio_resample_with_progress(input.audio.handle, rate, { _, _ in Task.isCancelled ? 0 : 1 }, nil)
            guard let converted else {
                try Task.checkCancellation()
                throw StudioError("Unable to convert this layer to the project sample rate.")
            }
            audio = try StereoPCM(taking: converted)
        }
        if start < 0 {
            // Latency compensation can place a take just before frame zero.
            // Crop only its leading pre-roll, leaving the backing untouched.
            guard audio.frames > -start else {
                throw StudioError("This take ended before playback started. Use New track to keep it on its own.")
            }
            var trim = SampleEdit(frames: audio.frames)
            trim.start = -start
            audio = try trim.rendered(from: audio)
        }
        try Task.checkCancellation()
        let track = try audio === input.audio ? input : Track(audio, title: input.title, channels: input.channels, codec: input.codec)
        var layer = StudioLayer(track)
        layer.offset = max(0, start)
        layer.level = level
        return layer
    }

    func timeline(_ arrangement: Arrangement, name: String, codec: String? = nil, keepName: Bool = false) throws -> Track {
        try arrangement.validate()
        try Task.checkCancellation()
        if arrangement.layers.count == 1, let first = arrangement.layers.first, first.offset == 0 {
            return try Track(first.audio, title: keepName ? name : first.title, channels: first.asset.seed.channels,
                             codec: first.asset.codec, sampleSeed: first.asset.edited ? first.asset.seed : nil,
                             projectGain: arrangement.inputGain)
        }
        // The player's fixed-length dry reference is never fed back into
        // another layer. Live playback and export read the individual assets.
        let dry = try arrangement.layers.summed(rate: arrangement.rate, frames: arrangement.frames, inserts: false)
        try Task.checkCancellation()
        return try Track(dry, title: name, channels: 2, codec: codec ?? "Layers", projectGain: arrangement.inputGain)
    }
}
