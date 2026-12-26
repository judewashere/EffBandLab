import AVFoundation
import Foundation
import os

/// Windowed-sinc, fraction-indexed pitch interpolation. Each semitone above
/// unity selects a lower cutoff before decimation. Prepared off the callback.
private final class SampleKernels: @unchecked Sendable {
    static let shared = SampleKernels()
    static let taps = 16
    static let phases = 128
    let data: UnsafeMutablePointer<Float>

    private init() {
        let taps = Self.taps, phases = Self.phases
        data = .allocate(capacity: 49 * taps * phases)
        for band in 0...48 {
            let cutoff = exp2(-Double(band) / 12)
            for phase in 0..<phases {
                let base = (band * phases + phase) * taps
                var total: Float = 0
                for tap in 0..<taps {
                    let x = Double(tap - 7) - Double(phase) / Double(phases)
                    let w = 0.42 + 0.5 * cos(.pi * x / 8) + 0.08 * cos(.pi * x / 4)
                    let h = x == 0 ? cutoff : sin(.pi * cutoff * x) / (.pi * x)
                    let coefficient = Float(w * h)
                    data[base + tap] = coefficient
                    total += coefficient
                }
                for tap in 0..<taps { data[base + tap] /= total }
            }
        }
    }
    deinit { data.deallocate() }
}

private struct SampleVoice {
    var note = -1
    var edit = SampleEdit(frames: 1)
    var active = false
    var serial = 0
    var speed = 1.0
    var band = 0
    var position = 0.0
    var amplitude: Float = 1
    var loop = false
    var overlap = 0
    var age = 0
    var attack = 0
    var decay = 0
    var sustain: Float = 1
    var release = 0
    var releasing = -1
    var releaseLevel: Float = 0

    init() {}

    init(note: Int, edit: SampleEdit, keys: SampleKeys, rate: Double, velocity: Double) {
        self.note = note
        self.edit = edit
        active = true
        amplitude = Float(pow(10, edit.gainDB / 20))
        guard note >= 0 else { return }   // Exact slice audition, without the key envelope.
        let pitch = Double(note - keys.root) + keys.cents / 100
        speed = exp2(pitch / 12)
        band = min(48, max(0, Int(ceil(pitch))))
        amplitude *= Float(velocity * pow(10, keys.volume / 20))
        loop = keys.loop
        if loop { overlap = min(edit.count / 2, Int((keys.crossfade * rate).rounded())) }
        attack = Int((keys.attack * rate).rounded())
        decay = Int((keys.decay * rate).rounded())
        sustain = Float(keys.sustain)
        release = Int((keys.release * rate).rounded())
    }

    func level() -> Float {
        if age < attack { return Float(age) / Float(attack) }
        if age < attack + decay { return 1 + (sustain - 1) * Float(age - attack) / Float(decay) }
        return sustain
    }

    mutating func advance() {
        age += 1
        if releasing >= 0 {
            releasing -= 1
            if releasing <= 0 { active = false }
        }
        position += speed
        if position >= Double(edit.count) {
            if loop {
                position = Double(overlap) + (position - Double(edit.count))
                    .truncatingRemainder(dividingBy: Double(edit.count - overlap))
            } else { active = false }
        }
    }
}

/// A single audio-thread consumer owns every voice. Producers only modify a
/// bounded mailbox. If a producer holds it, the callback keeps playing and
/// picks up the commands at the next block, without waiting.
final class SamplerDSP: @unchecked Sendable {
    static let polyphony = 16
    private static let limit = 64
    private enum Command {
        case start(SampleVoice)
        case release(Int)
        case silence
    }
    struct Status: Sendable {
        var voices = 0
        var cursor: Int?
        var preview = false
    }
    private struct Mailbox: @unchecked Sendable {
        let commands: UnsafeMutablePointer<Command>
        var count = 0
        var status = Status()
    }

    private let mailbox: OSAllocatedUnfairLock<Mailbox>
    private let incoming: UnsafeMutablePointer<Command>
    private let local: UnsafeMutablePointer<Command>
    private let voices: UnsafeMutablePointer<SampleVoice>
    private let kernels: SampleKernels
    private let planes: SamplePlanes
    private let rate: Double
    private let frames: Int
    private let recorder: RecordingBuffer?
    private var started = false
    private var serial = 0

    init(source: StereoPCM, recorder: RecordingBuffer? = nil) throws {
        planes = try SamplePlanes(source)
        rate = source.rate
        frames = source.frames
        self.recorder = recorder
        kernels = .shared
        incoming = .allocate(capacity: Self.limit)
        incoming.initialize(repeating: .silence, count: Self.limit)
        local = .allocate(capacity: Self.limit)
        local.initialize(repeating: .silence, count: Self.limit)
        voices = .allocate(capacity: Self.polyphony)
        voices.initialize(repeating: SampleVoice(), count: Self.polyphony)
        mailbox = OSAllocatedUnfairLock(initialState: Mailbox(commands: incoming))
    }

    deinit {
        incoming.deinitialize(count: Self.limit)
        incoming.deallocate()
        local.deinitialize(count: Self.limit)
        local.deallocate()
        voices.deinitialize(count: Self.polyphony)
        voices.deallocate()
    }

    var status: Status { mailbox.withLock { $0.status } }

    private func enqueue(_ command: Command) {
        mailbox.withLock { state in
            // In the event of an input storm the oldest commands are
            // discarded as a group. Never leave a held key sounding forever.
            if state.count == Self.limit {
                state.count = 1
                state.commands[0] = .silence
            }
            state.commands[state.count] = command
            state.count += 1
        }
    }

    func play(_ note: Int, edit: SampleEdit, keys: SampleKeys, velocity: Double = 1) {
        guard (0...127).contains(note), keys.valid, edit.valid, edit.frames == frames,
              (0...1).contains(velocity), velocity > 0 else { return }
        enqueue(.start(SampleVoice(note: note, edit: edit, keys: keys, rate: rate, velocity: velocity)))
    }

    func audition(_ edit: SampleEdit) {
        guard edit.valid, edit.frames == frames, recorder == nil else { return }
        enqueue(.silence)
        enqueue(.start(SampleVoice(note: -1, edit: edit, keys: .init(), rate: rate, velocity: 1)))
    }

    func release(_ note: Int) { enqueue(.release(note)) }
    func silence() { enqueue(.silence) }

    private func drain() {
        let count = mailbox.withLockIfAvailable { state -> Int in
            let count = state.count
            if count > 0 {
                local.update(from: state.commands, count: count)
                state.count = 0
            }
            return count
        } ?? 0
        for i in 0..<count {
            switch local[i] {
            case .start(var voice):
                var slot = 0
                for j in 0..<Self.polyphony {
                    if !voices[j].active { slot = j; break }
                    if voices[j].serial < voices[slot].serial { slot = j }
                }
                serial &+= 1
                voice.serial = serial
                voices[slot] = voice
                started = true
            case .release(let note):
                for j in 0..<Self.polyphony where voices[j].active && voices[j].note == note && voices[j].releasing < 0 {
                    voices[j].releaseLevel = voices[j].level()
                    voices[j].releasing = voices[j].release
                    if voices[j].release == 0 { voices[j].active = false }
                }
            case .silence:
                for j in 0..<Self.polyphony { voices[j].active = false }
            }
        }
    }

    @inline(__always)
    private func sample(_ voice: SampleVoice, _ position: Double) -> SIMD2<Float> {
        let edit = voice.edit
        let whole = min(Int(position), edit.count - 1)
        if voice.speed == 1 {
            let i = edit.index(whole)
            return SIMD2(planes.left[i], planes.right[i]) * edit.envelope(whole)
        }
        let phase = min(SampleKernels.phases - 1, Int((position - Double(whole)) * Double(SampleKernels.phases)))
        let base = (voice.band * SampleKernels.phases + phase) * SampleKernels.taps
        var value = SIMD2<Float>.zero
        for tap in 0..<SampleKernels.taps {
            // Edge extension is confined to the selection. A loud transient
            // outside the edit cannot bleed in through the sinc window.
            let offset = min(edit.count - 1, max(0, whole + tap - 7))
            let i = edit.index(offset)
            value += SIMD2(planes.left[i], planes.right[i]) * (kernels.data[base + tap] * edit.envelope(offset))
        }
        return value
    }

    func render(_ left: UnsafeMutablePointer<Float>, _ right: UnsafeMutablePointer<Float>, count: Int) {
        guard count > 0 && count <= Int(Int32.max) else { return }
        left.update(repeating: 0, count: count)
        right.update(repeating: 0, count: count)
        drain()
        var status = Status()
        var newest = -1
        for i in 0..<Self.polyphony where voices[i].active {
            var voice = voices[i]
            let overlapStart = Double(voice.edit.count - voice.overlap)
            for frame in 0..<count {
                var pair = sample(voice, voice.position)
                if voice.overlap > 0 && voice.position >= overlapStart {
                    let offset = voice.position - overlapStart
                    let blend = Float(offset / Double(voice.overlap))
                    pair += (sample(voice, offset) - pair) * blend
                }
                let envelope = voice.releasing > 0
                    ? voice.releaseLevel * Float(voice.releasing) / Float(voice.release) : voice.level()
                let level = envelope * voice.amplitude
                left[frame] += pair.x * level
                right[frame] += pair.y * level
                voice.advance()
                if !voice.active { break }
            }
            voices[i] = voice
            if voice.active {
                status.voices += 1
                if voice.note < 0 { status.preview = true }
                if voice.serial > newest {
                    newest = voice.serial
                    status.cursor = voice.edit.index(Int(voice.position))
                }
            }
        }
        if started, let recorder {
            recorder.pushPerformance(left, right, frames: Int32(count))
        }
        // Limit only the device monitor. The performance keeps its float
        // headroom for the normal mastering stage after the user accepts it.
        for i in 0..<count {
            left[i] = max(-1, min(1, left[i]))
            right[i] = max(-1, min(1, right[i]))
        }
        _ = mailbox.withLockIfAvailableUnchecked { $0.status = status }
    }

    func makeRenderBlock() -> AVAudioSourceNodeRenderBlock {
        { [self] silence, _, count, list in
            let buffers = UnsafeMutableAudioBufferListPointer(list)
            guard count <= UInt32.max / 4, buffers.count == 2,
                  buffers[0].mNumberChannels == 1, buffers[1].mNumberChannels == 1,
                  buffers[0].mDataByteSize >= count * 4, buffers[1].mDataByteSize >= count * 4,
                  let left = buffers[0].mData, let right = buffers[1].mData else { return kAudio_ParamError }
            silence.pointee = false
            render(left.assumingMemoryBound(to: Float.self), right.assumingMemoryBound(to: Float.self), count: Int(count))
            return noErr
        }
    }
}
