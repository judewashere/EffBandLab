import AVFoundation
import Foundation
import Observation

@MainActor protocol SamplerOutput: PreviewOutput {
    func start(rate: Double, render: @escaping AVAudioSourceNodeRenderBlock) throws
}
extension AudioOutput: SamplerOutput {}

@MainActor @Observable
final class Sampler: Identifiable {
    let source: StereoPCM
    let title: String
    let channels: Int
    let overview: SampleDisplay?
    private(set) var edit: SampleEdit
    var keys: SampleKeys
    private(set) var cursor: Int?
    private(set) var voices = 0
    private(set) var held = Set<Int>()
    private(set) var previewing = false
    private(set) var recording = false
    private(set) var elapsed = 0.0
    private(set) var performance: Track?
    private(set) var reviewing = false
    private(set) var busy = false
    private(set) var canUndo = false
    private(set) var canRedo = false
    var error: String?

    @ObservationIgnored private let output: any SamplerOutput
    @ObservationIgnored private var dsp: SamplerDSP?
    @ObservationIgnored private var recorder: RecordingBuffer?
    @ObservationIgnored private let worker = StudioWorker()
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var undoStack = [SampleEdit]()
    @ObservationIgnored private var redoStack = [SampleEdit]()
    @ObservationIgnored private var lastGroup: String?
    @ObservationIgnored private var lastChange = ContinuousClock.now
    @ObservationIgnored private var lastKey = ContinuousClock.now

    init(seed: SampleSeed, output: any SamplerOutput = AudioOutput()) {
        source = seed.source
        title = seed.title
        channels = seed.channels
        edit = seed.edit
        keys = seed.keys
        // Short samples can be drawn immediately. Keep long recordings off
        // the main actor and page their exact peaks in from SampleWave.
        let n = seed.source.frames
        overview = n <= 1_000_000 ? try? SampleDisplay.read(seed.source, range: SampleWindow(frames: n)) : nil
        self.output = output
    }

    var recordingLimit: Double {
        Double(RecordingBuffer.frameBudget(rate: source.rate, channels: 2)) / source.rate
    }

    func edit(group: String? = nil, _ body: (inout SampleEdit) -> Void) {
        guard !busy, performance == nil else { return }
        var next = edit
        body(&next)
        guard next.valid, next.frames == source.frames, next != edit else { return }
        let now = ContinuousClock.now
        if group == nil || group != lastGroup || now - lastChange > .milliseconds(450) {
            undoStack.append(edit)
            if undoStack.count > 80 { undoStack.removeFirst() }
        }
        lastChange = now
        lastGroup = group
        redoStack.removeAll()
        update(next)
    }

    private func update(_ value: SampleEdit) {
        if previewing { stopKeys() }
        edit = value
        canUndo = !undoStack.isEmpty
        canRedo = !redoStack.isEmpty
    }

    func undo() {
        guard !busy, performance == nil, let value = undoStack.popLast() else { return }
        lastGroup = nil
        redoStack.append(edit)
        update(value)
    }

    func redo() {
        guard !busy, performance == nil, let value = redoStack.popLast() else { return }
        lastGroup = nil
        undoStack.append(edit)
        update(value)
    }

    func snap(_ edge: SampleEdge) {
        do {
            let frame = try edit.zeroCrossing(edge, in: source)
            edit { $0.move(edge, to: frame) }
        } catch { self.error = error.localizedDescription }
    }

    private func startGraph() throws -> SamplerDSP {
        if let dsp, output.running { return dsp }
        let next = try SamplerDSP(source: source, recorder: recorder)
        try output.start(rate: source.rate, render: next.makeRenderBlock())
        dsp = next
        return next
    }

    func down(_ note: Int, velocity: Double = 1) {
        guard (0...127).contains(note), !busy, performance == nil, !held.contains(note),
              (0...1).contains(velocity), velocity > 0, keys.valid else { return }
        do {
            let synth = try startGraph()
            if previewing { synth.silence(); previewing = false }
            lastKey = .now
            held.insert(note)
            synth.play(note, edit: edit, keys: keys, velocity: velocity)
        } catch {
            interrupt()
            self.error = error.localizedDescription
        }
    }

    func up(_ note: Int) {
        guard held.remove(note) != nil else { return }
        dsp?.release(note)
    }

    func stopKeys() {
        held.removeAll()
        dsp?.silence()
        previewing = false
        cursor = nil
        voices = 0
    }

    func preview() {
        guard !busy, performance == nil, !recording else { return }
        if previewing { stopKeys(); return }
        do {
            stopKeys()
            let synth = try startGraph()
            previewing = true
            lastKey = .now
            synth.audition(edit)
        } catch {
            stopGraph()
            self.error = error.localizedDescription
        }
    }

    func poll() {
        guard !busy else { return }
        if reviewing, let performance {
            if !output.running || performance.player.meters.playing == 0 { stopGraph() }
            return
        }
        guard let dsp else { return }
        guard output.running else { interrupt(); return }
        let status = dsp.status
        voices = status.voices
        cursor = status.cursor
        let idle = ContinuousClock.now - lastKey
        if idle > .milliseconds(180) { previewing = status.preview }
        if let recorder {
            elapsed = Double(recorder.frames) / recorder.rate
            if recorder.frames == recorder.capacity { finishPerformance() }
        } else if status.voices == 0 && held.isEmpty && idle > .seconds(3) {
            stopGraph()
        }
    }

    private func stopGraph() {
        stopKeys()
        performance?.player.play(false)
        reviewing = false
        output.stop()
        dsp = nil
    }

    func recordKeys() {
        guard !busy, !recording, performance == nil else { return }
        stopGraph()
        do {
            recorder = try RecordingBuffer(rate: source.rate, channels: 2)
            elapsed = 0
            recording = true
            // Wait for the first key before starting the output graph. The
            // recorder also waits for that command at the block boundary.
        } catch { self.error = error.localizedDescription }
    }

    func finishPerformance() {
        guard recording, let buffer = recorder else { return }
        stopGraph()  // Quiesce the only writer before reading or freeing PCM.
        recording = false
        recorder = nil
        guard buffer.frames > 0 else { return }
        busy = true
        task = Task {
            defer { busy = false }
            do {
                let track = try await worker.performance(buffer, title: title)
                try Task.checkCancellation()
                performance = track
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
    }

    func review() {
        guard !busy, let performance else { return }
        if reviewing { stopGraph(); return }
        do {
            performance.player.seek(0)
            try output.start(performance.player)
            performance.player.play(true)
            reviewing = true
        } catch {
            stopGraph()
            self.error = error.localizedDescription
        }
    }

    func discardPerformance() {
        guard !busy else { return }
        stopGraph()
        performance = nil
        elapsed = 0
    }

    func apply(in studio: Studio, asLayer: Bool = false, atPlayhead: Bool = false) {
        guard !recording, !busy, studio.sampler === self else { return }
        stopGraph()
        busy = true
        task = Task {
            defer { busy = false }
            do {
                try await studio.applySample(self, asLayer: asLayer, atPlayhead: atPlayhead)
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
    }

    func interrupt() {
        if recording { finishPerformance() }
        else { stopGraph() }
    }

    func close() {
        task?.cancel()
        stopGraph()
        recorder = nil
        recording = false
    }

    func waitForIdle() async { await task?.value }
}

extension StudioWorker {
    func sample(_ seed: SampleSeed) throws -> Track {
        let audio = try seed.edit.rendered(from: seed.source)
        try Task.checkCancellation()
        return try Track(audio, title: seed.title, channels: seed.channels, codec: "Sample", sampleSeed: seed)
    }

    func performance(_ buffer: RecordingBuffer, title: String) throws -> Track {
        try Task.checkCancellation()
        let audio = try buffer.finish()
        try Task.checkCancellation()
        return try Track(audio, title: title + " · Keys", channels: 2, codec: "Keys")
    }
}
