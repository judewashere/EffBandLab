import Foundation
import os

/// All project positions are integer samples. Round from an absolute beat
/// index every time, including count-in, to avoid accumulated tempo drift.
struct TempoGrid: Equatable, Sendable {
    var bpm = 120.0
    var beatsPerBar = 4
    var subdivision = 1
    var snap = true
    var showGrid = false
    var click = false
    var countInBars = 0
    var level = 0.32

    var countBeats: Int { beatsPerBar * countInBars }
    var secondsPerBeat: Double { 60 / bpm }

    func beatFrame(_ beat: Int, rate: Double) -> Int {
        Int((Double(beat) * rate * 60 / bpm).rounded())
    }

    func snapped(_ frame: Int, rate: Double) -> Int {
        guard snap, rate > 0 else { return frame }
        let step = rate * secondsPerBeat / Double(subdivision)
        return Int(((Double(frame) / step).rounded() * step).rounded())
    }

    func position(_ time: Double) -> String {
        let n = Int(floor(max(0, time) / secondsPerBeat + 1e-8))
        return "\(n / beatsPerBar + 1).\(n % beatsPerBar + 1)"
    }

    /// Values that travel with a project. Monitoring preferences stay local.
    struct Settings: Equatable, Sendable, Codable {
        let bpm, beats, division: Int
        let snap: Bool
        let countIn: Int
        var valid: Bool {
            (30...300).contains(bpm) && (1...12).contains(beats) && [1, 2, 4].contains(division)
                && [0, 1, 2, 4].contains(countIn)
        }
    }
    var settings: Settings {
        Settings(bpm: Int(bpm), beats: beatsPerBar, division: subdivision, snap: snap, countIn: countInBars)
    }

    mutating func use(_ settings: Settings) {
        guard settings.valid else { return }
        bpm = Double(settings.bpm)
        beatsPerBar = settings.beats
        subdivision = settings.division
        snap = settings.snap
        countInBars = settings.countIn
    }

    /// Add a short decaying pulse only to the stereo monitor. No allocations
    /// or persistent oscillator state. A seek starts at the exact beat phase.
    func addClicks(_ left: UnsafeMutablePointer<Float>, _ right: UnsafeMutablePointer<Float>,
                   from frame: Int, frames: Int, rate: Double) {
        guard frames > 0, level > 0 else { return }
        let length = Int(rate * 0.025)
        let first = Int(floor(Double(frame) / (rate * secondsPerBeat)))
        var beat = first
        var edge = beatFrame(first, rate: rate)
        while edge < frame + frames {
            let start = max(edge, frame)
            let stop = min(edge + length, frame + frames)
            if start < stop {
                let accent = beat % beatsPerBar == 0
                let frequency = (accent ? 1700.0 : 1050.0) * 2 * Double.pi
                let gain = level * (accent ? 1 : 0.72)
                for i in start..<stop {
                    let seconds = Double(i - edge) / rate
                    let pulse = Float(gain * sin(seconds * frequency) * exp(-290 * seconds))
                    left[i - frame] += pulse
                    right[i - frame] += pulse
                }
            }
            beat += 1
            edge = beatFrame(beat, rate: rate)
        }
    }
}

/// Audio callback only reads via a try-lock. On a concurrent UI change one
/// block uses the previous parameters instead of waiting for the control.
final class BeatMonitor: @unchecked Sendable {
    struct Value: Sendable {
        var tempo = TempoGrid()
        var offset = 0
    }
    private let next = OSAllocatedUnfairLock(initialState: Value())
    private var current = Value()
    func set(_ value: TempoGrid, offset: Int = 0) { next.withLock { $0 = Value(tempo: value, offset: offset) } }
    func read() -> Value {
        if let update = next.withLockIfAvailable({ $0 }) { current = update }
        return current
    }
}
