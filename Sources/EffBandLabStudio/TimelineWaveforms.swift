import SwiftUI

private struct TimelineDrag {
    let id: UUID
    let position: Int
}

struct TimelineWaveforms: View {
    @Bindable var session: TimelineSession
    let tempo: TempoGrid
    let comp: Bool
    let sources: Bool
    @State private var drag: TimelineDrag?
    private let colors: [UInt32] = [0x79D2BC, 0xA4C8FF, 0xE8B46B, 0xD5A4FA, 0xE7959C, 0xBFCD75, 0x76D3E7, 0xBBB8FA]

    private var edits: TimelineEdits { session.edits }
    private var view: TimelineWindow { session.window }
    private var playhead: Int { session.listening ?? session.cursor }
    private func tint(_ index: Int) -> Color { Color(rgb: colors[index % colors.count]) }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            if !sources {
                ruler
                cutLane
                HStack {
                    Text(comp ? "Comp" : "Edit").eyebrow()
                    Text("\(edits.clips.count) \(edits.clips.count == 1 ? "clip" : "clips")")
                    Spacer(minLength: 4)
                    if let drag { Text("Start \(drag.position)").readout(11).foregroundStyle(Ink.fire) }
                    else { Text("Drag a clip to move it") }
                }.font(.caption).foregroundStyle(Ink.sub)
            } else { lanes }
        }
    }

    private var lanes: some View {
        ForEach(edits.sources.indices, id: \.self) { index in
            let source = edits.sources[index]
            let active = session.source == index
            let color = tint(index)
            Button {
                session.selectSource(index, full: true)
            } label: {
                HStack(spacing: 7) {
                    Text("\(index + 1)").readout(11).foregroundStyle(Ink.background)
                        .frame(width: 21, height: 18).background(color, in: RoundedRectangle(cornerRadius: 5))
                    Text(source.title).font(.system(size: 12, weight: .semibold)).lineLimit(1)
                        .foregroundStyle(active ? color : Ink.text)
                    Spacer(minLength: 2)
                    if active { Image(systemName: "checkmark.circle.fill").foregroundStyle(color) }
                    Text(Display.time(Double(source.range.count) / session.rate, fraction: true))
                        .readout(10).foregroundStyle(Ink.sub)
                }.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Select all of \(source.title)")
            .accessibilityAddTraits(active ? .isSelected : [])
            .accessibilityIdentifier("timeline.source.\(index)")
            sourceLane(index, source: source, active: active, tint: color)
                .padding(.bottom, index + 1 == edits.sources.count ? 0 : 4)
        }
    }

    private var ruler: some View {
        GeometryReader { geometry in
            Canvas { context, size in
                grid(&context, size: size, ruler: true)
                drawPosition(&context, size: size, mark: true)
            }
            .contentShape(Rectangle())
            .horizontalAdjustment { x in
                let frame = view.frame(x, width: geometry.size.width)
                session.setCursor(snapped(frame))
            }
        }
        .frame(height: 29)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Playhead")
        .accessibilityValue("Frame \(playhead)")
        .accessibilityAdjustableAction { step in
            session.setCursor(session.cursor + (step == .increment ? 1 : -1))
        }
    }

    private var cutLane: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            Canvas { context, size in
                grid(&context, size: size)
                let clips = edits.clips
                for (i, clip) in clips.enumerated() where view.range.overlaps(clip.range) {
                    let color = tint(clip.source)
                    let box = rect(clip.range, size: size, inset: 3)
                    let selected = clip.id == edits.revision.selected
                    lane(&context, size: size, clip: clip, tint: color, intensity: selected ? 1 : 0.68)
                    if box.width > 32 {
                        let text = Text("\(i + 1)").font(.system(size: 10, weight: .bold, design: .monospaced))
                            .foregroundColor(Ink.background)
                        let badge = CGRect(x: box.minX + 3, y: 6, width: 24, height: 14)
                        context.fill(Path(roundedRect: badge, cornerRadius: 4), with: .color(color))
                        context.draw(text, at: CGPoint(x: badge.midX, y: badge.midY))
                    }
                    if selected {
                        context.stroke(Path(roundedRect: box.insetBy(dx: 0.8, dy: 0.8), cornerRadius: 4),
                                       with: .color(color), lineWidth: 1.6)
                    }
                }
                for join in edits.sequence.joins where view.range.overlaps(join.range) {
                    var box = rect(join.range, size: size, inset: 6)
                    if box.width < 5 { box = CGRect(x: box.midX - 2.5, y: box.minY, width: 5, height: box.height) }
                    var shape = Path()
                    shape.move(to: CGPoint(x: box.minX, y: box.minY))
                    shape.addLine(to: CGPoint(x: box.maxX, y: box.maxY))
                    shape.move(to: CGPoint(x: box.minX, y: box.maxY))
                    shape.addLine(to: CGPoint(x: box.maxX, y: box.minY))
                    context.stroke(shape, with: .color(Ink.text.opacity(0.82)), lineWidth: 1.2)
                }
                if let drag, let clip = edits.clips.first(where: { $0.id == drag.id }) {
                    let box = rect(drag.position..<(drag.position + clip.count), size: size, inset: 2)
                    context.fill(Path(roundedRect: box, cornerRadius: 5), with: .color(Ink.fire.opacity(0.28)))
                    context.stroke(Path(roundedRect: box, cornerRadius: 5), with: .color(Ink.fire), lineWidth: 2)
                }
                drawPosition(&context, size: size)
            }
            .contentShape(Rectangle())
            .simultaneousGesture(SpatialTapGesture().onEnded { value in
                let frame = view.frame(value.location.x, width: width)
                if let clip = clipsAt(frame) { session.select(clip) }
                session.setCursor(snapped(frame))
            })
            .simultaneousGesture(DragGesture(minimumDistance: 6)
                .onChanged { value in
                    guard abs(value.translation.width) > abs(value.translation.height) else { return }
                    let start = view.frame(value.startLocation.x, width: width)
                    guard let clip = clipsAt(start) else { return }
                    let delta = Int((value.translation.width / max(1, width) * CGFloat(view.count)).rounded())
                    let target = view.snapped(max(0, clip.start + delta), tempo: tempo, rate: session.rate)
                    session.stop()
                    drag = TimelineDrag(id: clip.id, position: min(StereoPCM.frameLimit - clip.count, target))
                }
                .onEnded { value in
                    defer { drag = nil }
                    guard let drag, let clip = edits.clips.first(where: { $0.id == drag.id }),
                          abs(value.translation.width) > abs(value.translation.height) else { return }
                    session.select(clip)
                    session.move(to: drag.position)
                })
        }
        .frame(height: 75).background(Ink.well).clipShape(RoundedRectangle(cornerRadius: 7))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(comp ? "Comp waveform" : "Edit waveform")
        .accessibilityValue("\(edits.clips.count) clips. Selected start \(edits.selected.start).")
        .accessibilityAdjustableAction { direction in
            session.move(to: max(0, edits.selected.start + (direction == .increment ? 1 : -1)))
        }.accessibilityIdentifier("timeline.waveform")
    }

    private func clipsAt(_ frame: Int) -> TimelineClip? {
        edits.clips.first { $0.range.contains(frame) } ?? edits.clips.last { $0.end == frame }
    }

    private func snapped(_ frame: Int) -> Int {
        min(view.total, max(0, view.snapped(frame, tempo: tempo, rate: session.rate)))
    }

    private func sourceLane(_ index: Int, source: TimelineSource, active: Bool, tint: Color) -> some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            Canvas { context, size in
                grid(&context, size: size)
                let clip = source.clip(source.range, index: index)
                lane(&context, size: size, clip: clip, tint: tint, intensity: active ? 0.91 : 0.62)
                if active, session.selection.overlaps(view.range) {
                    let box = rect(session.selection, size: size, inset: 1)
                    context.fill(Path(box), with: .color(tint.opacity(0.14)))
                    context.stroke(Path(box), with: .color(tint), lineWidth: 1.4)
                    for x in [box.minX, box.maxX] {
                        let handle = CGRect(x: x - 2, y: size.height * 0.26, width: 4, height: size.height * 0.48)
                        context.fill(Path(roundedRect: handle, cornerRadius: 2), with: .color(Ink.text))
                    }
                }
                drawPosition(&context, size: size)
            }
            .contentShape(Rectangle())
            .simultaneousGesture(SpatialTapGesture().onEnded { value in
                session.selectSource(index)
                session.setCursor(snapped(view.frame(value.location.x, width: width)))
            })
            .simultaneousGesture(DragGesture(minimumDistance: 4).onChanged { value in
                guard abs(value.translation.width) > abs(value.translation.height) else { return }
                let first = view.frame(value.startLocation.x, width: width)
                let last = view.frame(value.location.x, width: width)
                let from = snapped(first), to = snapped(last)
                session.setSelection(from == to ? first : from, from == to ? last : to, source: index)
            })
        }
        .frame(height: 46).background(Ink.well).clipShape(RoundedRectangle(cornerRadius: 5))
        .accessibilityLabel("\(source.title) waveform")
        .accessibilityHint("Use the In and Out fields to set a range.")
    }

    private func rect(_ range: Range<Int>, size: CGSize, inset: CGFloat) -> CGRect {
        let x = view.position(range.lowerBound, width: size.width)
        let y = view.position(range.upperBound, width: size.width)
        return CGRect(x: max(0, x), y: inset, width: max(1, min(y, size.width) - max(0, x)),
                      height: size.height - 2 * inset)
    }

    private func lane(_ context: inout GraphicsContext, size: CGSize, clip: TimelineClip, tint: Color, intensity: Double) {
        guard view.range.overlaps(clip.range), size.width > 0 else { return }
        let source = edits.sources[clip.source]
        let box = rect(clip.range, size: size, inset: 3)
        context.fill(Path(roundedRect: box, cornerRadius: 4), with: .color(tint.opacity(0.16 * intensity)))
        let scale = CGFloat(0.44 * box.height) * source.displayGain
        let framesPerPoint = CGFloat(view.count) / size.width
        let detail = framesPerPoint <= 32 ? try? SamplePlanes(source.audio) : nil
        let fullCount = source.audio.frames, buckets = source.peaks.count
        var path = Path()
        for x in stride(from: box.minX, to: box.maxX, by: 1.5) {
            let at = clip.from + max(0, view.frame(x, width: size.width) - clip.start)
            let first = min(clip.from + clip.count - 1, at)
            let end = min(clip.from + clip.count, first + max(1, Int((framesPerPoint * 1.5).rounded(.up))))
            var peak: Float = 0
            if let detail {
                for i in first..<end { peak = max(peak, abs(detail.left[i]), abs(detail.right[i])) }
            } else {
                let a = first * buckets / fullCount
                let b = min(buckets, (end - 1) * buckets / fullCount + 1)
                for i in a..<b { peak = max(peak, source.peaks[i]) }
            }
            let h = max(0.45, scale * CGFloat(peak))
            path.move(to: CGPoint(x: x, y: box.midY - h))
            path.addLine(to: CGPoint(x: x, y: box.midY + h))
        }
        context.stroke(path, with: .color(tint.opacity(intensity)), lineWidth: 1.15)
    }

    private func drawPosition(_ context: inout GraphicsContext, size: CGSize, mark: Bool = false) {
        let x = view.position(playhead, width: size.width)
        guard x >= 0 && x <= size.width else { return }
        let bar = CGRect(x: x - 0.75, y: mark ? 16 : 0, width: 1.5, height: mark ? 13 : size.height)
        context.fill(Path(bar), with: .color(Ink.fire))
        if mark {
            var head = Path()
            head.move(to: CGPoint(x: x - 5, y: 15))
            head.addLine(to: CGPoint(x: x + 5, y: 15))
            head.addLine(to: CGPoint(x: x, y: 23))
            context.fill(head, with: .color(Ink.fire))
        }
    }

    private func grid(_ context: inout GraphicsContext, size: CGSize, ruler: Bool = false) {
        guard ruler || tempo.showGrid else { return }
        let beat = session.rate * tempo.secondsPerBeat
        let showBeats = (tempo.showGrid || tempo.snap) && Double(view.count) >= beat / Double(tempo.subdivision)
        let interval = showBeats ? beat / Double(tempo.subdivision) : max(1, Double(view.count) * 64 / max(1, size.width))
        let spacing = size.width * interval / Double(view.count)
        let jump = max(1, Int(ceil(9 / max(0.00001, spacing))))
        let first = max(0, Int(floor(Double(view.lower) / interval)) / jump * jump)
        let end = Int(ceil(Double(view.upper) / interval))
        var previous = -100.0
        for tick in stride(from: first, through: end, by: jump) {
            let frame = Int((Double(tick) * interval).rounded())
            let x = view.position(frame, width: size.width)
            guard x >= 0 && x <= size.width else { continue }
            let whole = !showBeats || tick % tempo.subdivision == 0
            let down = showBeats && tick % (tempo.subdivision * tempo.beatsPerBar) == 0
            let top = ruler ? (whole ? 18.0 : 24.0) : 0.0
            context.fill(Path(CGRect(x: x, y: top, width: 1, height: size.height - top)),
                         with: .color(Ink.text.opacity(ruler ? 0.4 : down ? 0.2 : 0.075)))
            if ruler && whole && x - previous >= 54 && x + 42 <= size.width {
                let label = showBeats ? "\(tick / tempo.subdivision / tempo.beatsPerBar + 1).\(tick / tempo.subdivision % tempo.beatsPerBar + 1)" :
                    (Double(view.count) < session.rate ? "\(frame)" : Display.time(Double(frame) / session.rate, fraction: true))
                let text = Text(label).font(.system(size: 10, design: .monospaced)).foregroundColor(down ? Ink.mint : Ink.sub)
                context.draw(text, at: CGPoint(x: x + 2, y: 7), anchor: .leading)
                previous = x
            }
        }
    }
}
