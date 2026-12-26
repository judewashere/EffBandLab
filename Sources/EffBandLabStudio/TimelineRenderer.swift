import Foundation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

struct TimelineJoin: Sendable {
    let left: TimelineClip
    let right: TimelineClip
    let range: Range<Int>
    let throughZero: Bool

    /// Use real material on either side of the cut, at the same project time.
    /// Reserve half of each clip for the other join so two fades never overlap.
    init?(_ left: TimelineClip, _ right: TimelineClip, sources: [TimelineSource], fade: Int) {
        guard fade > 0, left.end == right.start,
              left.source != right.source || left.from + left.count != right.from else { return nil }
        let availableBefore = min(left.count / 2, right.from - sources[right.source].trim)
        let availableAfter = min(right.count / 2, sources[left.source].audio.frames - left.from - left.count)
        let throughZero = availableBefore + availableAfter == 0
        let beforeLimit = throughZero ? left.count / 2 : availableBefore
        let afterLimit = throughZero ? right.count / 2 : availableAfter
        let count = min(fade, beforeLimit + afterLimit)
        guard count > 0 else { return nil }
        let before = min(beforeLimit, max(count / 2, count - afterLimit))
        let start = right.start - before
        self.left = left
        self.right = right
        self.range = start..<(start + count)
        self.throughZero = throughZero
    }
}

struct TimelineSequence: Sendable {
    let sources: [TimelineSource]
    let clips: [TimelineClip]
    let fade: Int

    var joins: [TimelineJoin] {
        zip(clips, clips.dropFirst()).compactMap { TimelineJoin($0, $1, sources: sources, fade: fade) }
    }

    func solo(_ source: Int, range: Range<Int>) throws -> Self {
        guard sources.indices.contains(source), !range.isEmpty,
              range.lowerBound >= sources[source].start, range.upperBound <= sources[source].end else {
            throw StudioError("Select a range within this take.")
        }
        return Self(sources: sources, clips: [sources[source].clip(range, index: source)], fade: 0)
    }
}

struct TimelineRender: Sendable {
    let audio: StereoPCM
    let offset: Int
}

/// Conversion, peaks and bouncing run off the main actor. The editor stores
/// project-rate PCM once per source and retains only coordinates for undo.
actor TimelineRenderer {
    func load(_ inputs: [TimelineInput], rate: Double, selected: Int) throws -> TimelineEdits {
        guard (8000...384000).contains(rate), inputs.indices.contains(selected) else {
            throw StudioError("Choose a valid source and project sample rate.")
        }
        var sources: [TimelineSource] = []
        var conversions: [ObjectIdentifier: StereoPCM] = [:]
        var convertedFrames = 0
        for (index, input) in inputs.enumerated() {
            try Task.checkCancellation()
            let start = (input.startTime * rate).rounded()
            let count = max(1, (input.audio.duration * rate).rounded())
            guard abs(start) <= Double(StereoPCM.frameLimit), count <= Double(StereoPCM.frameLimit),
                  start + count <= Double(StereoPCM.frameLimit) else {
                throw StudioError("This cut would extend beyond the project’s length limit.")
            }
            // Discard only an unusable pre-roll, and retain the underlying take.
            if start + count <= 0 { continue }
            let audio: StereoPCM
            if rate == input.audio.rate { audio = input.audio }
            else if let cached = conversions[ObjectIdentifier(input.audio)] { audio = cached }
            else {
                convertedFrames += Int(count)
                guard convertedFrames <= 2 * StereoPCM.frameLimit else {
                    throw StudioError("Convert fewer takes at a time to fit this device’s memory.")
                }
                let raw = ebl_audio_resample_with_progress(input.audio.handle, rate, { _, _ in
                    Task.isCancelled ? 0 : 1
                }, nil)
                guard let raw else {
                    try Task.checkCancellation()
                    throw StudioError("Couldn’t convert this take to the project sample rate.")
                }
                audio = try StereoPCM(taking: raw)
                conversions[ObjectIdentifier(input.audio)] = audio
            }
            let size = min(8192, audio.frames)
            var lows = [Float](repeating: 0, count: size)
            var peaks = [Float](repeating: 0, count: size)
            ebl_peaks(audio.handle, Int32(size), &lows, &peaks)
            for i in 0..<size { peaks[i] = max(abs(lows[i]), abs(peaks[i])) }
            sources.append(TimelineSource(inputIndex: index, title: input.title, audio: audio,
                                          start: max(0, Int(start)), trim: max(0, -Int(start)), peaks: peaks,
                                          displayGain: 1 / CGFloat(max(0.005, peaks.max() ?? 1))))
        }
        try Task.checkCancellation()
        guard !sources.isEmpty else { throw StudioError("These takes end before the start of the project.") }
        return try TimelineEdits(sources: sources, selected: sources.firstIndex { $0.inputIndex == selected } ?? 0)
    }

    func render(_ sequence: TimelineSequence, from cursor: Int? = nil) throws -> TimelineRender {
        try Task.checkCancellation()
        guard let first = sequence.clips.first, let last = sequence.clips.last,
              let rate = sequence.sources.first?.audio.rate, first.start >= 0, last.end <= StereoPCM.frameLimit else {
            throw StudioError("Choose a valid clip range.")
        }
        let start = cursor.map { $0 < last.end ? max(first.start, $0) : first.start } ?? first.start
        let window = start..<last.end
        let count = window.count
        guard count > 0, count <= StereoPCM.frameLimit else { throw StudioError("This edit is too long to render.") }
        // An unchanged or moved whole file needs no duplicate buffer.
        if sequence.clips.count == 1, first.start == start, first.from == 0,
           first.count == sequence.sources[first.source].audio.frames {
            return TimelineRender(audio: sequence.sources[first.source].audio, offset: start)
        }
        let planes = try sequence.sources.map { try SamplePlanes($0.audio) }
        var left = [Float](repeating: 0, count: count)
        var right = [Float](repeating: 0, count: count)
        try left.withUnsafeMutableBufferPointer { l in
            try right.withUnsafeMutableBufferPointer { r in
                guard let destinationL = l.baseAddress, let destinationR = r.baseAddress else {
                    throw StudioError("Couldn’t allocate the edited audio.")
                }
                for part in sequence.clips {
                    let range = part.range.clamped(to: window)
                    let src = planes[part.source]
                    for position in stride(from: range.lowerBound, to: range.upperBound, by: 65536) {
                        try Task.checkCancellation()
                        let frames = min(65536, range.upperBound - position)
                        let read = part.from + position - part.start
                        (destinationL + (position - start)).update(from: src.left + read, count: frames)
                        (destinationR + (position - start)).update(from: src.right + read, count: frames)
                    }
                }
            }
        }
        for join in sequence.joins {
            let a = planes[join.left.source], b = planes[join.right.source]
            let boundary = join.right.start
            for frame in join.range.clamped(to: window) {
                if frame & 4095 == 0 { try Task.checkCancellation() }
                let out = frame - start
                if join.throughZero {
                    // End-to-end files may have no source material to overlap.
                    // Use a pair of short edge fades without shortening the edit.
                    let before = frame < boundary
                    let distance = before ? boundary - 1 - frame : frame - boundary
                    let length = before ? boundary - join.range.lowerBound : join.range.upperBound - boundary
                    let gain = Self.rising(distance, length)
                    left[out] *= gain
                    right[out] *= gain
                } else {
                    let i = join.left.from + frame - join.left.start
                    let j = join.right.from + frame - join.right.start
                    let weight = Self.rising(frame - join.range.lowerBound, join.range.count)
                    left[out] = (1 - weight) * a.left[i] + weight * b.left[j]
                    right[out] = (1 - weight) * a.right[i] + weight * b.right[j]
                }
            }
        }
        try Task.checkCancellation()
        return try TimelineRender(audio: StereoPCM(left: left, right: right, rate: rate), offset: start)
    }

    private static func rising(_ index: Int, _ count: Int) -> Float {
        guard count > 1 else { return 0.5 }
        return Float(0.5 - 0.5 * cos(.pi * Double(index) / Double(count - 1)))
    }
}
