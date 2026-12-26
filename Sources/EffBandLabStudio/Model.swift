import Foundation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

struct StudioError: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { self.errorDescription = text }
}

struct SoundProfile: Identifiable, Sendable {
    let id: Int32
    let name: String
    let blurb: String

    static let all = (0..<ebl_profile_count()).map {
        SoundProfile(id: $0, name: String(cString: ebl_profile_name($0)),
                     blurb: String(cString: ebl_profile_blurb($0)))
    }
}

/// One portable DSP stage. A bypassed stage keeps its original order and
/// parameters so that saved presets can be re-enabled without conversion.
struct FXStage: Equatable, Codable, Sendable {
    let slug: String
    var bypass: Bool
    var values: [Double]

    var valid: Bool {
        guard (1...48).contains(slug.utf8.count),
              slug.utf8.first.map(Self.isLetter) == true,
              slug.utf8.allSatisfy({ Self.isLetter($0) || (48...57).contains($0) }),
              values.count == Int(EBL_FX_STRIDE) else { return false }
        // Use the same opcode, parameter, padding and mix limits as the DSP.
        return ebl_fx_valid(values, 1) != 0
    }

    private static func isLetter(_ byte: UInt8) -> Bool {
        (65...90).contains(byte) || (97...122).contains(byte)
    }

    @MainActor var title: String { BandLabImport.effectLabel(slug) }
}

struct Controls: Equatable, Codable, Sendable {
    var profile: Int32 = 0
    var intensity = 50.0
    var autoGain = true
    var inputGain = -4.5
    var low = 0.0
    var mid = 0.0
    var high = 0.0
    var eqEnabled = true
    var ceiling = -1.0
    var matchAmount = 70.0
    var fx: [FXStage]? = nil

    var activeFX: [FXStage] { fx?.filter { !$0.bypass } ?? [] }
    var presetVersion: Int { fx == nil ? 1 : 2 }
    // The optional fx member adds three required object members per row.
    var fxMembers: Int { fx.map { 1 + 3 * $0.count } ?? 0 }

    var selection: SoundProfile { SoundProfile.all[Int(profile)] }

    /// Validate file and preference values before they can index a profile or
    /// enter a fader. Keep fractional adjustments at their original precision.
    var validForPreset: Bool {
        SoundProfile.all.indices.contains(Int(profile)) &&
        (0...100).contains(intensity) && (-20...20).contains(inputGain) &&
        (-6...6).contains(low) && (-6...6).contains(mid) && (-6...6).contains(high) &&
        (-6...0).contains(ceiling) && (0...100).contains(matchAmount) &&
        (fx.map { (1...Int(EBL_FX_MAX_STAGES)).contains($0.count) && $0.allSatisfy(\.valid) } ?? true)
    }

    var settings: ebl_settings {
        var s = ebl_settings()
        ebl_settings_default(&s)
        s.profile = profile
        s.intensity = intensity
        s.auto_gain = autoGain ? 1 : 0
        s.input_gain_db = inputGain
        s.low_db = low
        s.mid_db = mid
        s.high_db = high
        s.eq_bypass = eqEnabled ? 0 : 1
        s.ceiling_db = ceiling
        return s
    }

    /// A stream cannot look ahead for the peak of a changing effect chain.
    /// Freeze the dry source's measured gain for all rates and both paths.
    func resolved(for track: Track) -> ebl_settings {
        var s = settings
        if autoGain {
            s.auto_gain = 0
            s.input_gain_db = track.autoGain
        }
        return s
    }
}

enum Display {
    static func percent(_ value: Double) -> String {
        value.formatted(.number.precision(.fractionLength(0...3))) + "%"
    }

    static func time(_ seconds: Double, fraction: Bool = false) -> String {
        guard seconds.isFinite else { return "0:00" }
        let t = Int(max(0, seconds) * 10)
        let stamp = String(format: "%d:%02d", t / 600, t / 10 % 60)
        return fraction ? stamp + ".\(t % 10)" : stamp
    }

    static func number(_ value: Double, signed: Bool = false) -> String {
        guard value.isFinite, value > -119 else { return "−∞" }
        let shown = abs(value) < 0.05 ? 0 : value
        return (signed && shown > 0 ? "+" : "") + String(format: "%.1f", shown).replacingOccurrences(of: "-", with: "−")
    }

    static func rate(_ sampleRate: Double) -> String {
        let s = String(format: "%.3f", sampleRate / 1000)
        return s.replacingOccurrences(of: #"\.?0+$"#, with: "", options: .regularExpression) + " kHz"
    }
}

struct Measurement: Sendable {
    var stats: ebl_stats
    var mins: [Float]
    var maxs: [Float]

    static let buckets = 2400

    init() {
        stats = ebl_stats()
        mins = .init(repeating: 0, count: Self.buckets)
        maxs = .init(repeating: 0, count: Self.buckets)
    }

    init(_ audio: StereoPCM) {
        self.init()
        ebl_analyze(audio.handle, &stats)
        ebl_peaks(audio.handle, Int32(Self.buckets), &mins, &maxs)
    }
}

struct ToneCurve: Sendable {
    static func upperFrequency(_ rate: Double) -> Double { min(20_000, rate * 0.49) }
    static func values(_ settings: ebl_settings, rate: Double, count: Int = 128) -> [Double] {
        guard count >= 2 else { return [] }
        var s = settings
        let ratio = upperFrequency(rate) / 20
        let frequencies = (0..<count).map { 20.0 * pow(ratio, Double($0) / Double(count - 1)) }
        var db = [Double](repeating: 0, count: count)
        ebl_profile_curve(s.profile, &s, rate, frequencies, &db, Int32(count))
        return db
    }
}

struct Mix: Sendable {
    var settings: ebl_settings
    var measurement: Measurement
    var effects: EffectInput?
    // While playing, a new rack goes directly to the audio callback. Keep
    // the export recipe even before background measurements are available.
    var unmeasured: FXRoute?
    var pausedMatch: String?
}

enum FXBus: String, CaseIterable, Identifiable, Sendable {
    case track = "Track", master = "Master"
    var id: Self { self }
    static let capacity = Int(EBL_FX_MAX_STAGES)
}

struct FXRoute: Equatable, Sendable {
    let track: [FXStage]
    let master: [FXStage]
    let layers: [StudioLayer]
    var stages: [FXStage] { track + master }

    init(inserts: [FXStage], controls: Controls, layers: [StudioLayer] = []) throws {
        guard inserts.count <= Int(EBL_FX_MAX_STAGES), inserts.allSatisfy(\.valid),
              controls.validForPreset else { throw StudioError("Check the mastering controls and effects.") }
        if !layers.isEmpty { try Arrangement.validate(layers) }
        self.layers = layers
        // A selected rack in a layer project already belongs to that layer.
        track = layers.isEmpty ? inserts.filter { !$0.bypass } : []
        master = controls.activeFX
    }
}

/// A finished mix retains its exact pre-master signal for export. Subsequent
/// fader edits may reuse it only while the dry source and enabled rows match.
final class EffectInput: Sendable {
    let source: StereoPCM
    let route: FXRoute
    var stages: [FXStage] { route.stages }
    let audio: StereoPCM
    let layerSum: StereoPCM?
    let layerMeasurement: Measurement?

    init(source: StereoPCM, route: FXRoute) throws {
        self.source = source
        self.route = route
        let input: StereoPCM
        if route.layers.isEmpty {
            input = try route.track.isEmpty ? source : source.applyingFX(route.track)
            layerSum = nil
            layerMeasurement = nil
        } else {
            input = try route.layers.summed(rate: source.rate, frames: source.frames, inserts: true)
            layerSum = input
            layerMeasurement = Measurement(input)
        }
        try Task.checkCancellation()
        audio = try route.master.isEmpty ? input : input.applyingFX(route.master)
    }
}

struct Track: Sendable {
    let title: String
    let channels: Int
    let codec: String?
    let audio: StereoPCM
    let source: Measurement
    let player: Preview
    let autoGain: Double
    let sampleSeed: SampleSeed?
    var duration: Double { audio.duration }
    var rate: Double { audio.rate }

    init(_ audio: StereoPCM, title: String, channels: Int, codec: String? = nil, sampleSeed: SampleSeed? = nil,
         projectGain: Double? = nil) throws {
        self.title = title
        self.channels = channels
        self.codec = codec
        self.audio = audio
        self.sampleSeed = sampleSeed
        source = Measurement(audio)
        autoGain = projectGain ?? ebl_auto_gain_db(audio.handle)
        player = try Preview(audio)
    }
}

struct Reference: Sendable {
    let title: String
    let audio: StereoPCM
    var channels: Int = 2
}

