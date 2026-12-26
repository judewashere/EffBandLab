import Foundation
#if SWIFT_PACKAGE
import EffBandLabCore
#endif

/// Input coordinates are in seconds until the source is converted to the project rate.
struct TimelineInput: Sendable {
    let title: String
    let audio: StereoPCM
    let startTime: Double
}

struct TimelineSource: Sendable {
    let inputIndex: Int
    let title: String
    let audio: StereoPCM
    let start: Int
    let trim: Int
    let peaks: [Float]
    let displayGain: CGFloat

    var end: Int { start + audio.frames - trim }
    var range: Range<Int> { start..<end }

    func clip(_ range: Range<Int>, index: Int) -> TimelineClip {
        TimelineClip(source: index, start: range.lowerBound, from: trim + range.lowerBound - start, count: range.count)
    }
}

struct TimelineClip: Identifiable, Equatable, Sendable {
    let id: UUID
    let source: Int
    var start: Int
    var from: Int
    var count: Int

    init(id: UUID = UUID(), source: Int, start: Int, from: Int, count: Int) {
        self.id = id
        self.source = source
        self.start = start
        self.from = from
        self.count = count
    }

    var end: Int { start + count }
    var range: Range<Int> { start..<end }

    fileprivate func slice(_ part: Range<Int>, keepID: Bool) -> TimelineClip {
        TimelineClip(id: keepID ? id : UUID(), source: source, start: part.lowerBound,
                     from: from + part.lowerBound - start, count: part.count)
    }
}

/// A history entry holds only frame coordinates and clip identities, never PCM.
struct TimelineRevision: Equatable, Sendable {
    var clips: [TimelineClip]
    var selected: UUID
    var fade: Int
}

struct TimelineEdits: Sendable {
    static let clipLimit = 512
    static let historyLimit = 64
    let sources: [TimelineSource]
    private let initial: TimelineRevision
    private(set) var revision: TimelineRevision
    private var past: [TimelineRevision] = []
    private var future: [TimelineRevision] = []
    var rate: Double { sources[0].audio.rate }
    var clips: [TimelineClip] { revision.clips }
    var fade: Int { revision.fade }
    var selected: TimelineClip { clips.first { $0.id == revision.selected } ?? clips[0] }
    var start: Int { clips[0].start }
    var end: Int { clips[clips.count - 1].end }
    var extent: Int { max(end, sources.map(\.end).max() ?? 0) }
    var changed: Bool { initial.clips != clips || initial.fade != fade }
    var canUndo: Bool { !past.isEmpty }
    var canRedo: Bool { !future.isEmpty }
    var sequence: TimelineSequence { TimelineSequence(sources: sources, clips: clips, fade: fade) }

    init(sources: [TimelineSource], selected index: Int) throws {
        guard sources.indices.contains(index) else { throw StudioError("Choose a source to edit.") }
        let base = sources[index]
        guard sources.allSatisfy({ s in
            s.audio.rate == base.audio.rate && s.trim >= 0 && s.trim < s.audio.frames &&
            s.start >= 0 && s.start <= StereoPCM.frameLimit - (s.audio.frames - s.trim)
        }) else { throw StudioError("Check the source lengths, start positions and sample rates.") }
        let clip = base.clip(base.range, index: index)
        let first = TimelineRevision(clips: [clip], selected: clip.id, fade: Int((base.audio.rate * 0.005).rounded()))
        self.sources = sources
        initial = first
        revision = first
    }

    mutating func select(_ id: UUID) {
        if clips.contains(where: { $0.id == id }) { revision.selected = id }
    }

    private mutating func commit(_ next: TimelineRevision) throws {
        guard next != revision else { return }
        guard !next.clips.isEmpty, next.clips.count <= Self.clipLimit else {
            throw StudioError("Keep between one and \(Self.clipLimit) clips in the edit.")
        }
        var end = 0
        for part in next.clips {
            let source = sources[part.source]
            guard part.count > 0, part.start >= end, part.start <= StereoPCM.frameLimit - part.count,
                  part.from >= source.trim, part.from <= source.audio.frames - part.count else {
                throw StudioError("That edit would extend beyond the source or project limit.")
            }
            end = part.end
        }
        if past.count == Self.historyLimit { past.removeFirst() }
        past.append(revision)
        future.removeAll(keepingCapacity: true)
        revision = next
    }

    mutating func undo() {
        guard let previous = past.popLast() else { return }
        future.append(revision)
        revision = previous
    }

    mutating func redo() {
        guard let next = future.popLast() else { return }
        past.append(revision)
        revision = next
    }

    mutating func setFade(_ frames: Int) throws {
        guard (0...Int(rate)).contains(frames) else { throw StudioError("Set a crossfade between zero and one second.") }
        var next = revision
        next.fade = frames
        try commit(next)
    }

    mutating func split(at frame: Int) throws {
        guard let i = clips.firstIndex(where: { $0.start < frame && frame < $0.end }) else {
            throw StudioError("Place the playhead inside a clip before splitting.")
        }
        let clip = clips[i]
        let left = clip.slice(clip.start..<frame, keepID: true)
        let right = clip.slice(frame..<clip.end, keepID: false)
        var next = revision
        next.clips.replaceSubrange(i...i, with: [left, right])
        next.selected = right.id
        try commit(next)
    }

    /// Cover the chosen project range only. Later material stays at its original time.
    private mutating func insert(_ new: TimelineClip, replacing id: UUID? = nil) throws {
        var kept: [TimelineClip] = []
        for current in clips where current.id != id {
            if !current.range.overlaps(new.range) { kept.append(current); continue }
            if current.start < new.start { kept.append(current.slice(current.start..<new.start, keepID: true)) }
            if current.end > new.end {
                kept.append(current.slice(new.end..<current.end, keepID: current.start >= new.start))
            }
        }
        kept.append(new)
        kept.sort { $0.start < $1.start }
        try commit(TimelineRevision(clips: kept, selected: new.id, fade: fade))
    }

    mutating func use(_ range: Range<Int>, source index: Int, alone: Bool = false) throws {
        guard sources.indices.contains(index), !range.isEmpty,
              range.lowerBound >= sources[index].start, range.upperBound <= sources[index].end else {
            throw StudioError("Choose a range entirely inside the source waveform.")
        }
        let clip = sources[index].clip(range, index: index)
        if alone { try commit(TimelineRevision(clips: [clip], selected: clip.id, fade: fade)) }
        else { try insert(clip) }
    }

    mutating func move(to frame: Int) throws {
        let clip = selected
        guard frame >= 0 && frame <= StereoPCM.frameLimit - clip.count else {
            throw StudioError("This clip would fall outside the project. Choose an earlier start.")
        }
        if frame == clip.start { return }
        var moved = clip
        moved.start = frame
        try insert(moved, replacing: clip.id)
    }

    mutating func duplicate() throws {
        let clip = selected
        guard end <= StereoPCM.frameLimit - clip.count else { throw StudioError("There is no room for another clip.") }
        try insert(TimelineClip(source: clip.source, start: end, from: clip.from, count: clip.count))
    }

    mutating func remove() throws {
        guard clips.count > 1, let i = clips.firstIndex(where: { $0.id == revision.selected }) else {
            throw StudioError("Keep at least one clip in the edit.")
        }
        var next = revision
        next.clips.remove(at: i)
        next.selected = next.clips[min(next.clips.count - 1, i)].id
        try commit(next)
    }
}
