import Accelerate
import SwiftUI

struct SampleWindow: Equatable, Sendable {
    let total: Int
    var start: Int
    var count: Int
    var end: Int { start + count }
    var minimum: Int { min(total, 16) }

    init(frames: Int) {
        total = frames
        start = 0
        count = frames
    }

    func x(_ frame: Int, width: CGFloat) -> CGFloat {
        CGFloat(frame - start) / CGFloat(count) * width
    }

    func frame(_ x: CGFloat, width: CGFloat) -> Int {
        guard width > 0, x.isFinite else { return start }
        return start + Int((min(1, max(0, x / width)) * CGFloat(count)).rounded())
    }

    mutating func focus(_ frame: Int, width: Int? = nil) {
        count = min(total, max(minimum, width ?? count))
        start = min(total - count, max(0, frame - count / 2))
    }
}

struct SampleDisplay: Sendable {
    let range: SampleWindow
    let points: [SIMD4<Float>]
    let viewGain: CGFloat

    /// Each bucket holds exact min/max values from each channel. The close
    /// zoom view has one bucket per frame, down to a 16-frame viewport.
    static func read(_ source: StereoPCM, range: SampleWindow, columns: Int = 1440) throws -> SampleDisplay {
        guard range.total == source.frames, range.start >= 0, range.count > 0,
              range.end <= source.frames, columns > 0 else { throw StudioError("Check the waveform range.") }
        let input = try SamplePlanes(source)
        let n = min(columns, range.count)
        var points = [SIMD4<Float>]()
        points.reserveCapacity(n)
        var peak: Float = 0
        for i in 0..<n {
            if i & 31 == 0 { try Task.checkCancellation() }
            let start = range.start + range.count * i / n
            let length = vDSP_Length(range.start + range.count * (i + 1) / n - start)
            var lMin: Float = 0, lMax: Float = 0, rMin: Float = 0, rMax: Float = 0
            vDSP_minv(input.left + start, 1, &lMin, length)
            vDSP_maxv(input.left + start, 1, &lMax, length)
            vDSP_minv(input.right + start, 1, &rMin, length)
            vDSP_maxv(input.right + start, 1, &rMax, length)
            points.append(.init(lMin, lMax, rMin, rMax))
            peak = max(peak, abs(lMin), abs(lMax), abs(rMin), abs(rMax))
        }
        // Give quiet details and over-unity overdubs visible headroom. One
        // common scale keeps the stereo balance intact. PCM is unchanged.
        return SampleDisplay(range: range, points: points, viewGain: 0.9 / max(0.01, CGFloat(peak)))
    }

    nonisolated static func load(_ source: StereoPCM, range: SampleWindow) async throws -> SampleDisplay {
        try read(source, range: range)
    }
}

struct SampleWave: View {
    let session: Sampler
    @Binding var range: SampleWindow
    @Binding var active: SampleEdge
    @State private var drag: SampleEdge?
    @State private var grabOffset: CGFloat = 0
    @State private var display: SampleDisplay?

    var body: some View {
        let edit = session.edit
        let cursor = session.cursor
        let ready = (display?.range == range ? display : session.overview)
        Canvas { context, size in
            let x1 = range.x(edit.start, width: size.width)
            let x2 = range.x(edit.end, width: size.width)
            let start = min(size.width, max(0, x1))
            let end = min(size.width, max(0, x2))
            let box = CGRect(x: start, y: 0, width: end - start, height: size.height)
            context.fill(Path(box), with: .color(Ink.cool.opacity(0.12)))
            if let ready, ready.range == range {
                waveform(ready, context: &context, size: size, selected: box)
            }
            for edge in SampleEdge.allCases {
                let isStart = edge == .start
                let fade = isStart != edit.reversed ? edit.fadeIn : edit.fadeOut
                if fade > 0 {
                    let from = isStart ? x1 : x2
                    let to = range.x(isStart ? edit.start + fade : edit.end - fade, width: size.width)
                    var line = Path()
                    line.move(to: .init(x: from, y: size.height))
                    line.addLine(to: .init(x: to, y: 0))
                    context.stroke(line, with: .color(Ink.mint), lineWidth: 1.5)
                }
            }
            if let cursor {
                let x = range.x(cursor, width: size.width)
                context.fill(Path(CGRect(x: x, y: 0, width: 1, height: size.height)), with: .color(Ink.text))
            }
            for edge in SampleEdge.allCases {
                let start = edge == .start
                let x = start ? x1 : x2
                let color = edge == active ? Ink.fire : Ink.cool
                guard x >= 0 && x <= size.width else { continue }
                context.fill(Path(CGRect(x: min(size.width - 2, x), y: 0, width: 2, height: size.height)), with: .color(color))
                let tag = CGRect(x: min(size.width - 28, max(0, x - (start ? 0 : 28))),
                                 y: start ? 0 : size.height - 17, width: 28, height: 17)
                context.fill(Path(roundedRect: tag, cornerRadius: 3), with: .color(color))
                context.draw(Text(edge.rawValue.uppercased()).font(.system(size: 10, weight: .heavy))
                    .foregroundStyle(Ink.background), at: CGPoint(x: tag.midX, y: tag.midY))
            }
        }
        .background(Ink.well)
        .overlay { if ready?.range != range { ProgressView().controlSize(.small) } }
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .overlay {
            GeometryReader { geometry in
                Color.clear.contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 0).onChanged { gesture in
                        let width = geometry.size.width
                        if drag == nil {
                            let x = gesture.startLocation.x
                            let a = abs(range.x(edit.start, width: width) - x)
                            let b = abs(range.x(edit.end, width: width) - x)
                            let hit = min(a, b) < 20
                            if hit {
                                if a < 20 && b < 20 { active = gesture.startLocation.y < geometry.size.height / 2 ? .start : .end }
                                else { active = a < b ? .start : .end }
                            }
                            grabOffset = hit ? x - range.x(edit.frame(active), width: width) : 0
                            drag = active
                        }
                        let frame = range.frame(gesture.location.x - grabOffset, width: width)
                        session.edit(group: active.rawValue) { $0.move(active, to: frame) }
                    }.onEnded { _ in drag = nil })
            }
        }
        .accessibilityLabel("Stereo waveform, frames \(range.start) to \(range.end)")
        .accessibilityValue("In \(edit.start), out \(edit.end)")
        .task(id: range) {
            let target = range
            if session.overview?.range == target { return }
            do {
                let next = try await SampleDisplay.load(session.source, range: target)
                if !Task.isCancelled && target == range { display = next }
            } catch {
                if !Task.isCancelled { session.error = error.localizedDescription }
            }
        }
    }

    private func waveform(_ display: SampleDisplay, context: inout GraphicsContext, size: CGSize, selected: CGRect) {
        let points = display.points
        let width = size.width / CGFloat(points.count)
        let height = size.height / 4
        let exact = points.count == display.range.count
        var drawing = Path()
        for side in 0...1 {
            let center = height * CGFloat(1 + 2 * side)
            context.fill(Path(CGRect(x: 0, y: center, width: size.width, height: 1)), with: .color(Ink.line))
            for i in points.indices {
                let value = points[i]
                let x = (CGFloat(i) + 0.5) * width
                let a = CGFloat(value[side * 2]) * display.viewGain
                let b = CGFloat(value[side * 2 + 1]) * display.viewGain
                let p = CGPoint(x: x, y: center - a * height)
                if exact {
                    if i == 0 { drawing.move(to: p) } else { drawing.addLine(to: p) }
                    if width >= 5 {
                        context.fill(Path(ellipseIn: CGRect(x: p.x - 1.5, y: p.y - 1.5, width: 3, height: 3)),
                                     with: .color(Ink.text))
                    }
                } else {
                    drawing.move(to: p)
                    drawing.addLine(to: CGPoint(x: x, y: center - b * height))
                }
            }
        }
        let lineWidth = exact ? 1.25 : max(1, width)
        context.stroke(drawing, with: .color(Ink.faint.opacity(0.47)), lineWidth: lineWidth)
        var active = context
        active.clip(to: Path(selected))
        active.stroke(drawing, with: .color(Ink.cool), lineWidth: lineWidth)
    }
}
