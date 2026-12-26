import SwiftUI

struct SessionTools: View {
    @Bindable var studio: Studio
    var compact = false

    var body: some View {
        HStack(spacing: compact ? 8 : 12) {
            Button { studio.presentTimeline() } label: {
                HStack(spacing: 5) {
                    Image(systemName: "scissors").foregroundStyle(Ink.mint)
                    Text("Timeline").lineLimit(1).minimumScaleFactor(0.82)
                }.frame(minHeight: 40).contentShape(Rectangle())
            }
            .tooltip("Edit timeline").accessibilityIdentifier("studio.timeline")
            Spacer(minLength: 0)
            TempoButton(tempo: $studio.tempo)
            if studio.tempo.showGrid || studio.tempo.click {
                Text(studio.tempo.position(studio.position)).readout(11).foregroundStyle(Ink.mint)
                    .accessibilityLabel("Bar and beat")
            }
            Spacer(minLength: 0)
            toggle("Metronome", symbol: "metronome", selected: $studio.tempo.click, id: "tempo.click")
            toggle("Show beat grid", symbol: "grid", selected: $studio.tempo.showGrid, id: "tempo.grid")
        }
        .buttonStyle(.plain)
        .font(.system(size: 13, weight: .semibold))
    }

    private func toggle(_ name: String, symbol: String, selected: Binding<Bool>, id: String) -> some View {
        Button { selected.wrappedValue.toggle() } label: {
            Image(systemName: symbol).font(.system(size: 16, weight: .medium))
                .foregroundStyle(selected.wrappedValue ? Ink.background : Ink.sub)
                .frame(width: 34, height: 32)
                .background(selected.wrappedValue ? Ink.mint : Ink.raised, in: RoundedRectangle(cornerRadius: 9))
                .frame(minWidth: 39, minHeight: 42).contentShape(Rectangle())
        }
        .tooltip(name).accessibilityIdentifier(id)
        .accessibilityValue(selected.wrappedValue ? "On" : "Off")
        .accessibilityAddTraits(selected.wrappedValue ? .isSelected : [])
    }
}

struct TempoButton: View {
    @Binding var tempo: TempoGrid
    var recording = false
    @State private var open = false

    var body: some View {
        Button { open = true } label: {
            HStack(spacing: recording ? 10 : 4) {
                if recording { Image(systemName: "metronome").foregroundStyle(Ink.mint) }
                Text("\(Int(tempo.bpm)) BPM").monospacedDigit().lineLimit(1).minimumScaleFactor(0.82)
                if recording {
                    Spacer(minLength: 2)
                    Text(tempo.countInBars == 0 ? "Count-in off" : "Count-in · \(tempo.countBeats) beats")
                        .foregroundStyle(Ink.sub)
                }
                Image(systemName: recording ? "chevron.right" : "chevron.down").font(.caption.bold())
            }
            .font(.system(size: recording ? 14 : 13, weight: .semibold))
            .padding(.horizontal, recording ? 12 : 1)
            .frame(minHeight: 44)
            .background(recording ? Ink.raised : Color.clear, in: RoundedRectangle(cornerRadius: 10))
            .contentShape(Rectangle())
        }.buttonStyle(.plain)
            .tooltip("Tempo, metronome and count-in").accessibilityIdentifier("tempo.open")
            .accessibilityValue("\(Int(tempo.bpm)) BPM, \(tempo.beatsPerBar) beats per bar")
            .sheet(isPresented: $open) { TempoPanel(tempo: $tempo) }
    }
}

struct TempoPanel: View {
    @Binding var tempo: TempoGrid
    @State private var taps: [Double] = []
    @State private var bpmText = ""
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Label("Tempo & grid", systemImage: "metronome").font(.title2.bold())
                    .lineLimit(1).minimumScaleFactor(0.75)
                Spacer(minLength: 2)
                GuideButton(topic: .tempo, iconOnly: true)
                Button("Done") { commitTempo(); dismiss() }
                    .buttonStyle(ActionButton(compact: true)).keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("tempo.done")
            }.padding(18)
            Rule()
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    HStack(spacing: 10) {
                        adjust(-1, label: "Decrease tempo")
                        TextField("BPM", text: $bpmText)
                            .font(.system(size: 24, weight: .semibold, design: .rounded)).monospacedDigit()
                            .textFieldStyle(.plain).multilineTextAlignment(.center).frame(width: 61)
                            .focused($focused).onSubmit { commitTempo() }
                            .accessibilityIdentifier("tempo.bpm").accessibilityLabel("Tempo in beats per minute")
                            #if os(iOS)
                            .keyboardType(.numberPad)
                            #endif
                            .onChange(of: bpmText) { _, value in
                                if let n = Int(value), (30...300).contains(n) { tempo.bpm = Double(n) }
                            }
                            .onChange(of: focused) { _, editing in if !editing { commitTempo() } }
                        adjust(1, label: "Increase tempo")
                        Spacer(minLength: 0)
                        Button(taps.isEmpty ? "Tap tempo" : "Tap again", action: tap)
                            .buttonStyle(ActionButton(compact: true)).accessibilityIdentifier("tempo.tap")
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Slider(value: $tempo.bpm, in: 30...300, step: 1)
                            .accessibilityLabel("Tempo").accessibilityValue("\(Int(tempo.bpm)) BPM")
                        Text("30–300 BPM. Tempo changes the grid and click. Audio keeps its original speed.")
                            .font(.caption).foregroundStyle(Ink.sub)
                    }
                    Stepper("\(tempo.beatsPerBar) beats per bar", value: $tempo.beatsPerBar, in: 1...12)
                        .accessibilityIdentifier("tempo.meter")
                    VStack(alignment: .leading, spacing: 9) {
                        Text("Count-in before recording").font(.headline)
                        Picker("Count-in", selection: $tempo.countInBars) {
                            Text("Off").tag(0)
                            Text("1 bar").tag(1)
                            Text("2 bars").tag(2)
                            Text("4 bars").tag(4)
                        }.labelsHidden().pickerStyle(.segmented).accessibilityIdentifier("tempo.countIn")
                    }
                    Toggle("Metronome during playback and recording", isOn: $tempo.click)
                    HStack {
                        Image(systemName: "speaker.wave.2")
                        Slider(value: $tempo.level, in: 0.02...0.75, step: 0.01)
                            .accessibilityLabel("Click volume")
                        Text("\(Int((tempo.level * 100).rounded()))%").readout().frame(width: 42)
                    }
                    Text("The first beat is accented. Count-in works even with the metronome off. Use headphones when recording. The click is excluded from exports.")
                        .font(.caption).foregroundStyle(Ink.sub)
                    Rule()
                    Toggle("Show beat grid on waveform", isOn: $tempo.showGrid)
                    Toggle("Snap edits to grid", isOn: $tempo.snap)
                    Picker("Grid steps per beat", selection: $tempo.subdivision) {
                        Text("Beat").tag(1)
                        Text("½ beat").tag(2)
                        Text("¼ beat").tag(4)
                    }.pickerStyle(.segmented).labelsHidden().accessibilityIdentifier("tempo.division")
                    Text("Snap applies to timeline edits and seeking on the visible grid. Turn snap off for free placement.")
                        .font(.caption).foregroundStyle(Ink.sub)
                }
                .toggleStyle(.switch).padding(20).frame(maxWidth: 520)
            }.scrollBounceBehavior(.basedOnSize).scrollDismissesKeyboard(.interactively)
        }
        #if os(macOS)
        .frame(width: 464, height: 664)
        #endif
        .background(Ink.background.ignoresSafeArea())
        .lineLimit(nil).minimumScaleFactor(1)
        .foregroundStyle(Ink.text).tint(Ink.fire).preferredColorScheme(.dark)
        .onAppear { bpmText = String(Int(tempo.bpm)) }
        .onChange(of: tempo.bpm) { _, value in bpmText = String(Int(value)) }
    }

    private func adjust(_ by: Double, label: String) -> some View {
        Button {
            focused = false
            tempo.bpm = min(300, max(30, tempo.bpm + by))
        } label: {
            Image(systemName: by < 0 ? "minus" : "plus").frame(width: 38, height: 42)
                .background(Ink.raised, in: RoundedRectangle(cornerRadius: 10))
        }.buttonStyle(.plain).tooltip(label)
    }

    private func commitTempo() {
        if let n = Int(bpmText) { tempo.bpm = Double(min(300, max(30, n))) }
        bpmText = String(Int(tempo.bpm))
    }

    private func tap() {
        focused = false
        let now = ProcessInfo.processInfo.systemUptime
        if let last = taps.last, now - last > 2.1 { taps.removeAll() }
        taps.append(now)
        if taps.count > 8 { taps.removeFirst() }
        if taps.count >= 2, let start = taps.first, now > start {
            tempo.bpm = min(300, max(30, (60 * Double(taps.count - 1) / (now - start)).rounded()))
        }
    }
}
