import SwiftUI

/// A static noise envelope at the outer edges of the drop target. It never
/// appears underneath a loaded waveform or substitutes for measured data.
struct SignalArt: View {
    var body: some View {
        Canvas { c, s in
            for side in 0...1 {
                let w = s.width * (s.width < 500 ? 0.19 : 0.32)
                let count = max(12, Int(w / 3.2))
                for i in 0..<count {
                    let t = Double(i) / Double(count)
                    let x = side == 0 ? w * t : s.width - w * t
                    let peak = 0.16 + 0.84 * exp(-20 * pow(t - 0.20, 2)) + 0.43 * exp(-92 * pow(t - 0.57, 2))
                    let energy = max(0, 1 - t * t) * peak * s.height * 0.37
                    let j = Double(i + side * 118)
                    let top = energy * (0.60 + 0.26 * sin(j * 0.63) + 0.19 * cos(j * 1.42))
                    let bottom = energy * (0.60 + 0.31 * sin(j * 0.65 + 0.4) + 0.14 * cos(j * 1.89))
                    var line = Path()
                    line.move(to: .init(x: x, y: s.height * 0.5 - top))
                    line.addLine(to: .init(x: x, y: s.height * 0.5 + bottom))
                    c.stroke(line, with: .color(Ink.fire.opacity(0.85 * (1 - pow(t, 1.4)))),
                             style: .init(lineWidth: 1.6, lineCap: .round))
                }
            }
        }.accessibilityHidden(true)
    }
}

struct EmptyTrack: View {
    let studio: Studio
    var compact = false
    var body: some View {
        ZStack {
            SignalArt()
            VStack(spacing: compact ? 5 : 7) {
                Text(compact ? "Choose a track" : "Drop a track here")
                    .font(.system(size: compact ? 23 : 27, weight: .semibold, design: .rounded))
                    .tracking(-0.6).foregroundStyle(Ink.text)
                if studio.previousRecording?.removedSettings != nil {
                    Button { studio.undoRecording() } label: {
                        Label("Undo removal", systemImage: "arrow.uturn.backward")
                            .font(.subheadline.weight(.semibold)).foregroundStyle(Ink.mint)
                            .padding(.horizontal, 16).frame(minHeight: 44).background(Ink.raised, in: Capsule())
                    }
                    .buttonStyle(.plain).keyboardShortcut("z")
                    .accessibilityHint("Restores the removed layer and its mix settings")
                    .accessibilityIdentifier("layers.undoRemoval")
                } else {
                    Text("WAV, AIFF, FLAC, M4A or MP3")
                        .foregroundStyle(Ink.sub).font(.system(size: 13))
                }
                HStack(spacing: 10) {
                    Button { studio.pick() } label: { Label("Open audio", systemImage: "folder") }
                        .buttonStyle(ActionButton(primary: true)).keyboardShortcut("o")
                    RecordButton(studio: studio)
                }.padding(.top, 6)
                StemImportButton { studio.presentStemImport() }
                    .accessibilityIdentifier("stems.import")
                HStack(spacing: 12) {
                    Button { studio.load(.vocalDemo) } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "mic.fill").foregroundStyle(Ink.fire)
                            Text("Try vocal demo").foregroundStyle(Ink.text)
                        }.frame(minHeight: compact ? 44 : 30).contentShape(Rectangle())
                    }.help("Load 24 seconds of spoken word and stereo surf")
                    Rectangle().fill(Ink.line).frame(width: 1, height: 14)
                    Button { studio.load(.testSignal) } label: {
                        Text("Test signal").foregroundStyle(Ink.sub)
                            .frame(minHeight: compact ? 44 : 30).contentShape(Rectangle())
                    }.help("Load 12 seconds of filtered stereo noise")
                }.buttonStyle(.plain).font(.system(size: 13, weight: .medium))
            }
        }
        .background(Ink.well)
        .clipShape(RoundedRectangle(cornerRadius: Ink.corner, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Ink.corner, style: .continuous)
            .strokeBorder(Ink.line, style: StrokeStyle(lineWidth: 1, dash: [6, 5])))
        .frame(minHeight: 202, maxHeight: .infinity)
    }
}

struct Waveform: View {
    let studio: Studio
    let track: Track
    let measurement: Measurement
    var compact = false

    var body: some View {
        VStack(spacing: 6) {
            GeometryReader { proxy in
                let phase = studio.progress
                let original = studio.original
                let tempo = studio.tempo
                Canvas { c, s in
                    let mid = s.height / 2
                    let n = measurement.mins.count
                    let steps = min(n, max(1, Int(s.width / 2.4)))
                    let spacing = s.width / CGFloat(steps)
                    for i in 0...4 {
                        let y = s.height * Double(i) / 4.0
                        c.fill(Path(CGRect(x: 0, y: y, width: s.width, height: 1)),
                               with: .color(i == 2 ? Ink.line : Ink.border))
                    }
                    let accent = original ? Ink.cool : Ink.fire
                    let split = s.width * phase
                    // Reduce each screen column by its extrema, preserving short transients.
                    var before = Path(), after = Path()
                    for i in 0..<steps {
                        let x = (CGFloat(i) + 0.5) * spacing
                        let range = (i * n / steps)..<((i + 1) * n / steps)
                        let peak = max(0, CGFloat(measurement.maxs[range].max() ?? 0))
                        let trough = max(0, -CGFloat(measurement.mins[range].min() ?? 0))
                        let p1 = CGPoint(x: x, y: mid - min(mid, max(0.6, peak * mid)))
                        let p2 = CGPoint(x: x, y: mid + min(mid, max(0.6, trough * mid)))
                        if x <= split { before.move(to: p1); before.addLine(to: p2) }
                        else { after.move(to: p1); after.addLine(to: p2) }
                    }
                    let style = StrokeStyle(lineWidth: max(1, spacing - 0.6), lineCap: .round)
                    c.stroke(before, with: .color(accent.opacity(0.40)), style: style)
                    c.stroke(after, with: .color(accent), style: style)
                    if tempo.showGrid && s.width >= 1 && track.duration > 0 {
                        let step = s.width * tempo.secondsPerBeat / track.duration
                        let bar = step * Double(tempo.beatsPerBar)
                        // Thin down to whole bars at long durations, then
                        // integer multiples of a bar rather than drawing
                        // thousands of subpixel lines on each refresh.
                        let divisions = step / Double(tempo.subdivision) >= 8 ? tempo.subdivision : 1
                        let stride = step >= 6 ? step / Double(divisions) : bar * max(1, ceil(8 / bar))
                        let marks = min(Int(s.width), Int(s.width / stride))
                        for i in 0...max(0, marks) {
                            let x = Double(i) * stride
                            let strong = step < 6 || i % (tempo.beatsPerBar * divisions) == 0
                            c.fill(Path(CGRect(x: x, y: 0, width: 1, height: s.height)),
                                   with: .color(Ink.text.opacity(strong ? 0.4 : 0.16)))
                            c.fill(Path(CGRect(x: x, y: 0, width: 1.5, height: strong ? 9 : 4)),
                                   with: .color(Ink.mint))
                        }
                    }
                    c.fill(Path(CGRect(x: split - 0.75, y: 0, width: 1.5, height: s.height)), with: .color(Ink.text))
                    var marker = Path()
                    marker.move(to: CGPoint(x: split - 5, y: 0))
                    marker.addLine(to: CGPoint(x: split + 5, y: 0))
                    marker.addLine(to: CGPoint(x: split, y: 7))
                    marker.closeSubpath()
                    c.fill(marker, with: .color(Ink.text))
                }
                .contentShape(Rectangle())
                .horizontalAdjustment { x in
                    let fraction = min(1, max(0, x / max(1, proxy.size.width)))
                    if tempo.showGrid && tempo.snap && fraction < 1 {
                        let frames = Double(track.audio.frames)
                        let frame = tempo.snapped(Int((fraction * frames).rounded()), rate: track.rate)
                        studio.seek(min(1, Double(frame) / frames))
                    } else { studio.seek(fraction) }
                }
            }
            HStack(spacing: 0) {
                let n = compact ? 3 : 6
                ForEach(0...n, id: \.self) { i in
                    if i > 0 { Spacer(minLength: 0) }
                    Text(Display.time(track.duration * Double(i) / Double(n), fraction: track.duration < 10))
                        .readout(10).foregroundStyle(Ink.sub)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Playback position")
        .accessibilityValue("\(Display.time(studio.position)) of \(Display.time(track.duration))")
        .accessibilityAdjustableAction { direction in studio.skip(direction == .increment ? 5 : -5) }
        #if os(macOS)
        .focusable()
        .onMoveCommand { direction in
            if direction == .left { studio.skip(-5) }
            if direction == .right { studio.skip(5) }
        }
        #endif
    }
}
