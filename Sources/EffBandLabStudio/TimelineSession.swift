import Foundation
import Observation

/// Custom viewports keep every control in project frames, including at high zoom.
struct TimelineWindow: Equatable, Sendable {
    private(set) var total: Int
    private(set) var lower: Int
    private(set) var count: Int
    var upper: Int { lower + count }
    var range: Range<Int> { lower..<upper }
    var minimum: Int { min(total, 32) }
    var travel: Int { total - count }

    init(extent: Int) {
        total = Self.padded(extent)
        lower = 0
        count = total
    }

    private static func padded(_ extent: Int) -> Int {
        let n = min(StereoPCM.frameLimit, max(1, extent))
        return min(StereoPCM.frameLimit, n + n / 12)
    }

    mutating func resize(_ extent: Int) {
        let fit = count == total
        total = Self.padded(extent)
        count = fit ? total : min(total, count)
        pan(lower)
    }

    mutating func zoom(to span: Int, around frame: Int) {
        count = min(total, max(minimum, span))
        pan(frame - count / 2)
    }

    mutating func pan(_ frame: Int) { lower = min(travel, max(0, frame)) }

    func position(_ frame: Int, width: CGFloat) -> CGFloat {
        CGFloat(frame - lower) / CGFloat(count) * width
    }

    func frame(_ x: CGFloat, width: CGFloat) -> Int {
        guard width.isFinite, width > 0, x.isFinite else { return lower }
        return lower + Int((min(1, max(0, x / width)) * CGFloat(count)).rounded())
    }

    func snapped(_ frame: Int, tempo: TempoGrid, rate: Double) -> Int {
        let step = rate * tempo.secondsPerBeat / Double(tempo.subdivision)
        // A small clip or frame-level zoom may contain no grid point.
        return Double(count) < step ? frame : tempo.snapped(frame, rate: rate)
    }
}

@MainActor @Observable
final class TimelineSession {
    private(set) var edits: TimelineEdits
    private(set) var source: Int
    private(set) var selection: Range<Int>
    private(set) var cursor: Int
    private(set) var listening: Int?
    private(set) var auditioningSource = false
    private(set) var operation: String?
    var window: TimelineWindow
    var error: String?

    var playing: Bool { listening != nil }
    var busy: Bool { operation != nil }
    var current: TimelineSource { edits.sources[source] }
    var canSplit: Bool { edits.clips.contains { $0.start < cursor && cursor < $0.end } }
    var rate: Double { edits.rate }

    @ObservationIgnored private let output: any PreviewOutput
    @ObservationIgnored private let renderer: TimelineRenderer
    @ObservationIgnored private var player: Preview?
    @ObservationIgnored private var previewOffset = 0
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var preparingPreview = false

    init(_ edits: TimelineEdits, cursor initial: Int, renderer: TimelineRenderer = TimelineRenderer(),
         output: any PreviewOutput = AudioOutput()) {
        self.edits = edits
        source = edits.selected.source
        selection = edits.sources[edits.selected.source].range
        window = TimelineWindow(extent: edits.extent)
        cursor = min(edits.extent, max(0, initial))
        self.output = output
        self.renderer = renderer
    }

    func setCursor(_ value: Int) {
        guard !busy else { return }
        stop()
        cursor = min(window.total, max(0, value))
        if cursor < window.lower || cursor > window.upper {
            window.zoom(to: window.count, around: cursor)
        }
    }

    func select(_ clip: TimelineClip) {
        guard !busy else { return }
        edits.select(clip.id)
    }

    func selectSource(_ index: Int, full: Bool = false) {
        guard !busy, edits.sources.indices.contains(index) else { return }
        stop()
        source = index
        let overlap = selection.clamped(to: current.range)
        selection = full || overlap.isEmpty ? current.range : overlap
    }

    func setSelection(_ a: Int, _ b: Int, source index: Int) {
        guard !busy, edits.sources.indices.contains(index) else { return }
        let range = (min(a, b)..<max(a, b)).clamped(to: edits.sources[index].range)
        guard !range.isEmpty else { return }
        stop()
        source = index
        selection = range
        cursor = range.lowerBound
    }

    func setEdge(_ edge: SampleEdge, to position: Int) {
        let a = edge == .start ? position : selection.lowerBound
        let b = edge == .end ? position : selection.upperBound
        guard a >= current.start, a < b, b <= current.end else {
            error = "Enter an in point before the out point within frames \(current.start)–\(current.end)."
            return
        }
        setSelection(a, b, source: source)
    }

    private func perform(focus: Bool = true, _ apply: (inout TimelineEdits) throws -> Void) {
        guard !busy else { return }
        stop()
        do {
            try apply(&edits)
            window.resize(edits.extent)
            if focus { setCursor(edits.selected.start) }
        } catch { self.error = error.localizedDescription }
    }

    func undo() { perform { $0.undo() } }
    func redo() { perform { $0.redo() } }
    func split() {
        let position = cursor
        perform { try $0.split(at: position) }
    }
    func move(to frame: Int) { perform { try $0.move(to: frame) } }
    func duplicate() { perform { try $0.duplicate() } }
    func remove() { perform { try $0.remove() } }
    func fade(_ frames: Int) { perform(focus: false) { try $0.setFade(frames) } }

    func useSelection() {
        let area = selection, index = source
        perform { try $0.use(area, source: index) }
    }

    func keepSelection() {
        let area = selection, index = source
        perform { try $0.use(area, source: index, alone: true) }
    }

    func preview(sourceOnly: Bool = false, tempo: TempoGrid = TempoGrid()) {
        guard !busy else { return }
        if playing && sourceOnly == auditioningSource { stop(); return }
        stop() // A prior preview may still be draining its output device.
        let sequence = edits.sequence
        let position = cursor, index = source, area = selection
        run("Preparing audio…", preview: true) {
            let cut = try sourceOnly ? sequence.solo(index, range: area) : sequence
            let bounce = try await self.renderer.render(cut, from: sourceOnly ? nil : position)
            try Task.checkCancellation()
            let player = try Preview(bounce.audio)
            player.beats.set(tempo, offset: bounce.offset)
            self.player = player
            try self.output.start(player)
            self.previewOffset = bounce.offset
            self.auditioningSource = sourceOnly
            self.listening = bounce.offset
            player.play(true)
        }
    }

    func poll() {
        guard let player else { return }
        let reading = player.meters
        if !output.running || reading.playing == 0 {
            player.play(false)
            output.fadeThenStop()
            self.player = nil
            listening = nil
            auditioningSource = false
            return
        }
        listening = previewOffset + Int((reading.position_seconds * rate).rounded())
    }

    func monitor(_ tempo: TempoGrid) { player?.beats.set(tempo, offset: previewOffset) }

    func interrupt() {
        if preparingPreview { cancel() }
        else { stop() }
    }

    func stop() {
        if player != nil || output.running {
            player?.play(false)
            output.stop()
        }
        player = nil
        listening = nil
        auditioningSource = false
    }

    func commit(_ save: @escaping @MainActor (TimelineRender) async throws -> Void) {
        guard !busy else { return }
        stop()
        let sequence = edits.sequence
        run("Rendering dry audio…") {
            let bounce = try await self.renderer.render(sequence)
            try Task.checkCancellation()
            try await save(bounce)
        }
    }

    private func run(_ title: String, preview: Bool = false, _ body: @escaping @MainActor () async throws -> Void) {
        generation &+= 1
        let id = generation
        operation = title
        preparingPreview = preview
        task = Task {
            defer {
                if id == generation {
                    preparingPreview = false
                    operation = nil
                    task = nil
                }
            }
            do { try await body() }
            catch {
                guard !Task.isCancelled, id == generation else { return }
                stop()
                self.error = error.localizedDescription
            }
        }
    }

    func cancel() {
        generation &+= 1
        task?.cancel()
        task = nil
        preparingPreview = false
        operation = nil
        stop()
    }

    func waitForIdle() async { await task?.value }
}
