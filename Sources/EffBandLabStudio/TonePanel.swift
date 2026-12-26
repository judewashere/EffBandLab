import SwiftUI

struct TonePlot: View {
    let values: [Double]
    let topHz: Double
    let compact: Bool
    var body: some View {
        Canvas { c, s in
            let rect = CGRect(x: 8, y: 10, width: max(1, s.width - 47), height: max(1, s.height - 31))
            let span = max(6, ceil((values.map(abs).max() ?? 0) / 3.0) * 3.0)
            func label(_ string: String) -> Text {
                Text(string).font(.system(size: 10, design: .monospaced)).foregroundColor(Ink.sub)
            }
            let grid = compact || rect.width < 350 ? [20, 100, 1000, 10000] : [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]
            for hz in grid where Double(hz) <= topHz {
                let t = log10(Double(hz) / 20) / log10(topHz / 20)
                let x = rect.minX + t * rect.width
                c.fill(Path(CGRect(x: x, y: rect.minY, width: 0.7, height: rect.height)), with: .color(Ink.border))
                let name = hz < 1000 ? "\(hz)" : "\(hz / 1000)k"
                c.draw(label(name), at: .init(x: x, y: rect.maxY + 12), anchor: hz == 20 ? .leading : .center)
            }
            for k in -1...1 {
                let y = rect.midY - Double(k) * rect.height / 2
                c.fill(Path(CGRect(x: rect.minX, y: y, width: rect.width, height: k == 0 ? 1 : 0.6)),
                       with: .color(k == 0 ? Ink.sub.opacity(0.5) : Ink.border))
                c.draw(label(k == 1 ? "+\(Int(span))" : "\(k * Int(span))"),
                       at: .init(x: s.width - 7, y: y), anchor: .trailing)
            }
            var line = Path()
            for (i, db) in values.enumerated() {
                let pt = CGPoint(x: rect.minX + Double(i) * rect.width / Double(values.count - 1),
                                 y: rect.midY - db * rect.height / (span * 2))
                if i == 0 { line.move(to: pt) } else { line.addLine(to: pt) }
            }
            var shade = line
            shade.addLine(to: .init(x: rect.maxX, y: rect.maxY))
            shade.addLine(to: .init(x: rect.minX, y: rect.maxY))
            shade.closeSubpath()
            c.fill(shade, with: .linearGradient(Gradient(colors: [Ink.fire.opacity(0.34), Ink.fire.opacity(0.015)]),
                                                startPoint: .init(x: 0, y: rect.minY),
                                                endPoint: .init(x: 0, y: rect.maxY)))
            c.stroke(line, with: .color(Ink.fire), style: .init(lineWidth: 2, lineJoin: .round))
        }
        .accessibilityLabel("Combined EQ response from 20 hertz to \(Int(topHz)) hertz")
        .help("Mastering EQ in dB, including the profile and any reference correction. Earlier effects, dynamics and gain are excluded.")
    }
}

struct TonePanel: View {
    @Bindable var studio: Studio
    var compact = false

    var body: some View {
        VStack(spacing: compact ? 16 : 13) {
            HStack {
                Text("Tone").eyebrow()
                Spacer()
                Button {
                    studio.controls.eqEnabled.toggle()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "power").foregroundStyle(studio.controls.eqEnabled ? Ink.fire : Ink.sub)
                        Text(studio.controls.eqEnabled ? "EQ on" : "EQ off")
                    }
                    .font(.system(size: 12, weight: .medium))
                    .frame(minHeight: compact ? 34 : 22)
                }
                .buttonStyle(.plain)
                .tooltip("Toggle the three manual EQ bands")
            }
            if compact {
                plot.frame(height: 116)
                equalizer
                Rule()
                gain
            } else {
                HStack(alignment: .center, spacing: 23) {
                    plot.frame(minHeight: 80, maxHeight: .infinity)
                    gain.frame(minWidth: 172, maxWidth: 226)
                }
                Rule()
                equalizer
            }
        }.padding(.horizontal, compact ? 16 : 20).padding(.vertical, 16).panel()
    }

    private var plot: some View {
        let rate = studio.track?.rate ?? 48_000
        return TonePlot(values: ToneCurve.values(studio.curveSettings, rate: rate),
                        topHz: ToneCurve.upperFrequency(rate), compact: compact)
            .padding(5).background(Ink.well, in: RoundedRectangle(cornerRadius: 8))
    }

    private var equalizer: some View {
        let layout = compact ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 22))
        return layout {
            Fader(title: "Low", value: $studio.controls.low, range: -6...6).help("120 Hz shelf")
            Fader(title: "Mid", value: $studio.controls.mid, range: -6...6).help("1 kHz bell")
            Fader(title: "High", value: $studio.controls.high, range: -6...6).help("6 kHz shelf")
        }
        .disabled(!studio.controls.eqEnabled)
        .opacity(studio.controls.eqEnabled ? 1 : 0.4)
    }

    private var gain: some View {
        VStack(alignment: .leading, spacing: compact ? 10 : 6) {
            HStack {
                Button {
                    studio.controls.autoGain.toggle()
                } label: {
                    HStack(spacing: 8) {
                        Text("Auto gain").font(.system(size: 12, weight: .medium)).foregroundStyle(Ink.sub)
                        Capsule().fill(studio.controls.autoGain ? Ink.fire : Ink.line)
                            .frame(width: 31, height: 18)
                            .overlay(alignment: studio.controls.autoGain ? .trailing : .leading) {
                                Circle().fill(studio.controls.autoGain ? Ink.background : Ink.text)
                                    .frame(width: 14, height: 14).padding(2)
                            }
                    }.contentShape(Rectangle()).frame(minHeight: compact ? 38 : 20)
                }.buttonStyle(.plain)
                    .accessibilityValue(studio.controls.autoGain ? "On" : "Off")
                    .help("Set input gain from the source peak.")
                Spacer()
            }
            Fader(title: "Input", value: studio.controls.autoGain ? .constant(studio.currentAutoGain ?? -4.5) : $studio.controls.inputGain, range: -20...20, reset: -4.5,
                  disabledText: studio.controls.autoGain ? (studio.currentAutoGain.map { Display.number($0, signed: true) + " dB" } ?? "Auto") : nil)
            Fader(title: "Ceiling", value: $studio.controls.ceiling, range: -6...0, unit: " dBTP", reset: -1)
        }
    }
}

struct ReferenceStrip: View {
    @Bindable var studio: Studio
    var compact = false
    @State private var explaining = false
    var body: some View {
        let layout = compact && studio.reference != nil ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 18))
        layout {
            HStack(spacing: 10) {
                Image(systemName: "waveform.badge.plus").foregroundStyle(studio.reference == nil ? Ink.sub : Ink.fire)
                VStack(alignment: .leading, spacing: 3) {
                    if studio.reference != nil, let reason = studio.mix?.pausedMatch {
                        Button { explaining = true } label: {
                            Label("Match paused", systemImage: "info.circle").lineLimit(1).minimumScaleFactor(0.8)
                        }
                        .buttonStyle(.plain).font(.system(size: 13, weight: .semibold)).foregroundStyle(Ink.fire)
                        .alert("Reference matching paused", isPresented: $explaining) {
                            Button("OK") {}
                        } message: {
                            Text("\(reason) Your reference and amount are saved. The studio will try again after you edit the mix.")
                        }
                    } else {
                        Text("Reference").font(.system(size: 14, weight: .semibold))
                    }
                    if let ref = studio.reference {
                        Text(ref.title).foregroundStyle(Ink.sub).lineLimit(1).truncationMode(.middle).font(.caption)
                    } else if !compact {
                        Text("Match tone, width and loudness to a second track.").foregroundStyle(Ink.sub)
                            .font(.system(size: 12)).lineLimit(1).minimumScaleFactor(0.8)
                    }
                }
                Spacer(minLength: 0)
                if studio.reference != nil {
                    Button { studio.clearReference() } label: {
                        Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(Ink.sub)
                    }.buttonStyle(.plain).tooltip("Remove reference")
                }
            }
            if studio.reference != nil {
                Fader(title: "Amount", value: $studio.controls.matchAmount, range: 0...100, step: 1, unit: "%", reset: 70)
                    .frame(maxWidth: compact ? .infinity : 180)
            }
            Button(studio.reference == nil ? (compact ? "Add" : "Add reference") : "Replace") { studio.pick(reference: true) }
                .buttonStyle(ActionButton(compact: !compact)).disabled(studio.track == nil)
                .accessibilityLabel(studio.reference == nil ? "Add reference" : "Replace reference")
                .help("Both files must contain at least three seconds of audio.")
        }
        .padding(.horizontal, compact ? 16 : 20)
        .padding(.vertical, 11)
        .panel()
    }
}
