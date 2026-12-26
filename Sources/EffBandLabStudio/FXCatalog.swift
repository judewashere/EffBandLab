import Foundation

/// UI metadata uses exactly the row units accepted by ebl_fx_valid.
/// A display multiplier changes only the editable labels (ms and percent).
struct FXParameter: Sendable {
    let name: String
    let range: ClosedRange<Double>
    let step: Double
    let unit: String
    let scale: Double
    let curve: Double
    let choices: [String]
    let zeroOption: String?

    init(_ name: String, _ range: ClosedRange<Double>, _ step: Double = 0.1, _ unit: String = " dB",
         scale: Double = 1, curve: Double = 1, choices: [String] = [], zero: String? = nil) {
        self.name = name
        self.range = range
        self.step = step
        self.unit = unit
        self.scale = scale
        self.curve = curve
        self.choices = choices
        self.zeroOption = zero
    }

    func position(_ raw: Double) -> Double {
        let t = (raw - range.lowerBound) / (range.upperBound - range.lowerBound)
        return pow(min(1, max(0, t)), 1 / curve)
    }

    func value(at position: Double) -> Double {
        let t = pow(min(1, max(0, position)), curve)
        let raw = range.lowerBound + t * (range.upperBound - range.lowerBound)
        return min(range.upperBound, max(range.lowerBound, (raw / step).rounded() * step))
    }

    func display(_ raw: Double) -> String {
        if raw == 0, let zeroOption { return zeroOption }
        if !choices.isEmpty {
            let index = Int(raw - range.lowerBound)
            if choices.indices.contains(index) { return choices[index] }
        }
        return (raw * scale).formatted(.number.precision(.fractionLength(0...3))) + unit
    }
}

struct FXKind: Sendable, Identifiable {
    let id: Int
    let name: String
    let symbol: String
    let defaults: FXStage
    let parameters: [FXParameter]

    init(_ opcode: Int, _ slug: String, _ name: String, _ symbol: String,
         _ values: [Double], _ parameters: [FXParameter], wet: Double = 1) {
        self.id = opcode
        self.name = name
        self.symbol = symbol
        let row = [Double(opcode)] + values + Array(repeating: 0, count: 9 - values.count) + [wet, 1 - wet]
        defaults = FXStage(slug: slug, bypass: false, values: row)
        self.parameters = parameters
    }

    static let blend: [FXParameter] = [percent("Wet", 2), percent("Dry", 2)]

    private static func percent(_ name: String, _ limit: Double = 1) -> FXParameter {
        .init(name, 0...limit, 0.005, "%", scale: 100)
    }
    private static func hz(_ name: String, min: Double = 0) -> FXParameter {
        .init(name, min...96_000, 1, " Hz", curve: 4)
    }
    private static func time(_ name: String, _ limit: Double = 10) -> FXParameter {
        .init(name, 0...limit, 0.0001, " ms", scale: 1_000, curve: 3)
    }
    private static func gain(_ name: String) -> FXParameter { .init(name, -36...36) }
    private static let q = FXParameter("Q", 0...30, 0.01, "", curve: 2, zero: "Default")
    private static let trim = FXParameter("Trim", -60...36)
    private static let threshold = FXParameter("Threshold", -120...24)
    private static let rate = FXParameter("Rate", 0...20, 0.01, " Hz", curve: 2)
    private static let feedback = FXParameter("Feedback", -0.95...0.95, 0.005, "%", scale: 100)
    private static let width = FXParameter("Width", 0...2, 0.005, "%", scale: 100)
    private static func band(_ hz: Int) -> FXParameter { gain("\(hz) Hz") }

    static let all: [FXKind] = [
        .init(1, "gain", "Gain", "speaker.wave.2", [0], [.init("Gain", -96...36)]),
        .init(2, "threeBandEq", "Three-band EQ", "slider.horizontal.3", [0, 0, 0, 1000, 220, 7000, 1.2, 0],
              [gain("Low"), gain("Mid"), gain("High"), hz("Mid center"), hz("Low shelf"), hz("High shelf"), q, trim]),
        .init(3, "bossGE7", "Graphic EQ", "slider.vertical.3", [0, 0, 0, 0, 0, 0, 0, 0, sqrt(2)],
              [band(100), band(200), band(400), band(800), band(1600), band(3200), band(6400), trim, q]),
        .init(4, "filter", "Filter", "line.diagonal", [1, 1000, 0, 0.707, 0],
              [.init("Shape", 1...7, 1, "", choices: ["Peak", "Low shelf", "High shelf", "High-pass",
                                                     "Low-pass", "Band-pass", "Notch"]),
               hz("Frequency", min: 5), gain("Gain"), q, trim]),
        .init(5, "compressor", "Compressor", "arrow.down.and.line.horizontal.and.arrow.up", [-20, 3, 0.01, 0.14, 6, 0],
              [threshold, .init("Ratio", 1...100, 0.1, "∶1", curve: 2),
               time("Attack"), time("Release"), .init("Knee", 0...48), .init("Makeup", -60...36)]),
        .init(6, "expGate", "Noise gate", "waveform.slash", [-48, 0.005, 0.2, 55, 0.02],
              [threshold, time("Attack"), time("Release"), .init("Range", 0...120, zero: "60 dB"), time("Hold", 2)]),
        .init(7, "deEsser", "De-esser", "waveform.path", [7000, -24, 6, 1.4],
              [hz("Frequency", min: 5), threshold, .init("Ratio", 1...100, 0.1, "∶1", curve: 2, zero: "6∶1"), q]),
        .init(8, "simpleStudioReverb", "Studio reverb", "building.columns", [1.55, 18, 7500, 1, 110, 1],
              [.init("Decay", 0.05...30, 0.01, " s", curve: 2), .init("Pre-delay", 0...500, 0.1, " ms"),
               hz("Damping"), width, hz("High-pass"), .init("Room scale", 0.5...2, 0.01, "×", zero: "1×")],
              wet: 0.18),
        .init(9, "delay", "Delay", "arrow.triangle.2.circlepath", [275, 0, 0.26, 0, 100, 6000, 1, 0],
              [.init("Left time", 0.1...4000, 0.1, " ms", curve: 2),
               .init("Right time", 0.1...4000, 0.1, " ms", curve: 2, zero: "Follow left"),
               .init("Feedback", -0.98...0.98, 0.005, "%", scale: 100), percent("Crossfeed"),
               hz("High-pass"), hz("Low-pass"), width, trim], wet: 0.2),
        .init(10, "stereoSpreader", "Stereo width", "arrow.left.and.right", [1, 1.18, 300],
              [percent("Low width", 4), percent("High width", 4), hz("Crossover")]),
        .init(11, "tapeSimulator", "Tape saturation", "flame", [6, -2, 14_500, 0.04],
              [.init("Drive", -24...48), trim, hz("Tone"), .init("Bias", -0.5...0.5, 0.005, "")]),
        .init(12, "chorus", "Chorus", "waveform.path.ecg", [0.8, 5, 16, 0.08, 110],
              [rate, .init("Depth", 0...40, 0.1, " ms"), .init("Delay", 0...100, 0.1, " ms"), feedback,
               .init("Phase", -360...360, 1, "°")], wet: 0.3),
        .init(13, "pitchShifter", "Pitch shift", "music.note", [0], [.init("Semitones", -12...12, 0.01, " st")]),
        .init(14, "tremolo", "Tremolo & auto-pan", "waveform", [4, 0.3, 0, 0],
              [rate, percent("Depth"), .init("Spread", 0...360, 1, "°"),
               .init("Mode", 0...1, 1, "", choices: ["Tremolo", "Auto-pan"])]),
        .init(15, "lofi", "Lo-fi", "square.grid.3x3", [10, 3],
              [.init("Depth", 1...24, 1, " bit"), .init("Sample hold", 1...256, 0.1, "×", curve: 2)], wet: 0.55),
        .init(16, "phaser", "Phaser", "circle.lefthalf.filled", [0.6, 0.78, 0.4],
              [rate, percent("Sweep"), feedback], wet: 0.5)
    ]
}

extension FXStage {
    var kind: FXKind? { FXKind.all.first { values.first == Double($0.id) } }
}

enum FXEdit {
    case append([FXStage])
    case set(Int, slot: Int, value: Double)
    case bypass(Int, Bool)
    case move(Int, to: Int)
    case duplicate(Int)
    case remove(Int)
    case allBypassed(Bool)
}

extension Studio {
    /// Apply each edit atomically. A rejected append (including a preset
    /// larger than the remaining slots) leaves both chains unchanged.
    @discardableResult
    func edit(_ edit: FXEdit, on bus: FXBus) throws -> Int? {
        var rows = stages(on: bus)
        var selected: Int?
        let stale = StudioError("That effect has changed. Choose it again.")
        switch edit {
        case let .append(additions):
            guard !additions.isEmpty else {
                throw StudioError("This preset has no inserts. Use My presets to apply mastering settings.")
            }
            selected = rows.count
            rows += additions
        case let .set(index, slot, value):
            guard rows.indices.contains(index), (1...11).contains(slot) else { throw stale }
            rows[index].values[slot] = value
            selected = index
        case let .bypass(index, bypass):
            guard rows.indices.contains(index) else { throw stale }
            rows[index].bypass = bypass
        case let .move(index, to):
            guard rows.indices.contains(index), rows.indices.contains(to) else { throw stale }
            rows.insert(rows.remove(at: index), at: to)
            selected = to
        case let .duplicate(index):
            guard rows.indices.contains(index) else { throw stale }
            rows.insert(rows[index], at: index + 1)
            selected = index + 1
        case let .remove(index):
            guard rows.indices.contains(index) else { throw stale }
            rows.remove(at: index)
        case let .allBypassed(value):
            for i in rows.indices { rows[i].bypass = value }
        }
        let group: String?
        if case let .set(index, slot, _) = edit { group = "fx.\(index).\(slot)" }
        else { group = nil }
        try replace(rows, on: bus, group: group)
        return selected
    }
}
