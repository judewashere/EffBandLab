import Foundation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

enum SampleEdge: String, CaseIterable, Identifiable, Sendable {
    case start = "In", end = "Out"
    var id: Self { self }
}

/// All coordinates refer to the immutable original. The out point is exclusive.
struct SampleEdit: Equatable, Sendable {
    let frames: Int
    var start = 0
    var end: Int
    var reversed = false
    var fadeIn = 0
    var fadeOut = 0
    var gainDB = 0.0

    init(frames: Int) {
        self.frames = frames
        end = frames
    }

    var count: Int { end - start }
    var valid: Bool {
        start >= 0 && end > start && end <= frames &&
        (0...count).contains(fadeIn) && (0...count).contains(fadeOut) && (-48...12).contains(gainDB)
    }

    func frame(_ edge: SampleEdge) -> Int { edge == .start ? start : end }

    mutating func move(_ edge: SampleEdge, to frame: Int) {
        if edge == .start { start = min(end - 1, max(0, frame)) }
        else { end = min(frames, max(start + 1, frame)) }
        fadeIn = min(fadeIn, count)
        fadeOut = min(fadeOut, count)
    }

    func index(_ offset: Int) -> Int { reversed ? end - 1 - offset : start + offset }

    func envelope(_ offset: Int) -> Float {
        var value: Float = 1
        if offset < fadeIn { value *= Float(offset) / Float(max(1, fadeIn - 1)) }
        let remaining = count - 1 - offset
        if remaining < fadeOut { value *= Float(remaining) / Float(max(1, fadeOut - 1)) }
        return value
    }

    func rendered(from source: StereoPCM) throws -> StereoPCM {
        guard valid, frames == source.frames else { throw StudioError("Check the sample’s in and out points.") }
        try Task.checkCancellation()
        if self == SampleEdit(frames: frames) { return source }
        let input = try SamplePlanes(source)
        let gain = Float(pow(10, gainDB / 20))
        var left = [Float](repeating: 0, count: count)
        var right = [Float](repeating: 0, count: count)
        for offset in 0..<count {
            if offset & 16383 == 0 { try Task.checkCancellation() }
            let i = index(offset)
            let level = envelope(offset) * gain
            left[offset] = input.left[i] * level
            right[offset] = input.right[i] * level
        }
        return try StereoPCM(left: left, right: right, rate: source.rate)
    }

    /// Prefer the nearest stereo zero crossing. At a one-sided crossing,
    /// account for both channels to avoid cutting at the other channel's peak.
    func zeroCrossing(_ edge: SampleEdge, in source: StereoPCM) throws -> Int {
        guard valid, frames == source.frames else { throw StudioError("Check the sample range.") }
        let planes = try SamplePlanes(source)
        let at = frame(edge)
        let radius = max(32, Int(source.rate * 0.012))
        let first = max(1, at - radius, edge == .end ? start + 1 : 1)
        let last = min(frames - 1, at + radius, edge == .start ? end - 1 : frames - 1)
        guard first <= last else { return at }
        var best = at
        var score = Double.infinity
        for i in first...last {
            let l = planes.left[i], r = planes.right[i]
            let pl = planes.left[i - 1], pr = planes.right[i - 1]
            let a = pl == 0 || l == 0 || pl.sign != l.sign
            let b = pr == 0 || r == 0 || pr.sign != r.sign
            guard a || b else { continue }
            let residual = edge == .start ? abs(l) + abs(r) : abs(pl) + abs(pr)
            let cost = Double(abs(i - at)) / Double(radius) + Double(residual) + (a && b ? 0 : 0.2)
            if cost < score { score = cost; best = i }
        }
        return best
    }
}

/// Keep the PCM owner alive for the entire lifetime of its channel pointers.
final class SamplePlanes: @unchecked Sendable {
    let source: StereoPCM
    let left: UnsafePointer<Float>
    let right: UnsafePointer<Float>

    init(_ source: StereoPCM) throws {
        guard let left = ebl_audio_channel(source.handle, 0), let right = ebl_audio_channel(source.handle, 1) else {
            throw StudioError("Couldn't read both sample channels.")
        }
        self.source = source
        self.left = left
        self.right = right
    }
}

struct SampleKeys: Equatable, Sendable {
    var root = 60
    var cents = 0.0
    var attack = 0.002
    var decay = 0.1
    var sustain = 0.84
    var release = 0.14
    var loop = false
    var crossfade = 0.008
    var volume = -6.0

    var valid: Bool {
        (0...127).contains(root) && (-100...100).contains(cents) &&
        (0...5).contains(attack) && (0...5).contains(decay) &&
        (0...1).contains(sustain) && (0...10).contains(release) &&
        (0...1).contains(crossfade) && (-48...0).contains(volume)
    }

    static func name(_ note: Int) -> String {
        let keys = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"]
        return keys[note % 12] + String(note / 12 - 1)
    }
}

struct SampleSeed: Sendable {
    var source: StereoPCM
    var title: String
    var channels: Int
    var edit: SampleEdit
    var keys = SampleKeys()

    init(_ track: Track) {
        source = track.audio
        title = track.title
        channels = track.channels
        edit = SampleEdit(frames: source.frames)
    }
}
