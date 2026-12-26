import SwiftUI

struct SamplerSheet: View {
    let studio: Studio
    @Bindable var session: Sampler
    @State private var range: SampleWindow
    @State private var active = SampleEdge.start
    @State private var page = 0
    @State private var discard = false
    @State private var leave = false
    @State private var atPlayhead = false
    @State private var input: String?
    @FocusState private var editing: SampleEdge?
    @Environment(\.scenePhase) private var phase

    init(studio: Studio, session: Sampler) {
        self.studio = studio
        self.session = session
        _range = State(initialValue: SampleWindow(frames: session.source.frames))
    }

    private var edit: SampleEdit { session.edit }
    private var rate: Double { session.source.rate }
    private var appliedTitle: String {
        if studio.arrangement.mixed { return "Replace layer" }
        return session.performance == nil ? "Use slice" : "Use take"
    }
    private var canClose: Bool { session.performance == nil && !session.recording && !session.busy }

    private func frameLimits(_ edge: SampleEdge) -> ClosedRange<Int> {
        edge == .start ? 0...(edit.end - 1) : (edit.start + 1)...edit.frames
    }

    private var invalidFrame: Bool {
        guard let edge = editing, let input else { return false }
        guard let n = Int(input) else { return true }
        return !frameLimits(edge).contains(n)
    }

    var body: some View {
        GeometryReader { geometry in
            let compact = geometry.size.width < 520
            let short = geometry.size.height < 520
            VStack(spacing: 0) {
                header(inline: geometry.size.width >= 620)
                if geometry.size.width < 620 { placement }
                Rule()
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if let take = session.performance {
                            review(take)
                        } else {
                            zoomBar
                            SampleWave(session: session, range: $range, active: $active)
                                .frame(height: compact ? min(138, max(96, geometry.size.height * 0.18)) : 128)
                            rangeBar
                            Picker("Edit", selection: $page) {
                                Text("Slice").tag(0)
                                Text("Fades").tag(1)
                                Text("Keys").tag(2)
                                Text("ADSR").tag(3)
                            }.pickerStyle(.segmented).labelsHidden()
                            controls
                            if short { keyboard(compact: true) }
                        }
                        if studio.reference != nil && !studio.arrangement.mixed {
                            Label("Replacing this track clears the reference. Adding a layer keeps it.", systemImage: "info.circle")
                                .font(.caption).foregroundStyle(Ink.sub)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.vertical, 12)
                }.scrollBounceBehavior(.basedOnSize)
                    .disabled(session.busy)
                if session.performance == nil && !short {
                    Rule()
                    keyboard(compact: compact).padding(.horizontal, 16).padding(.top, 9).padding(.bottom, 13)
                        .background(Ink.panel).disabled(session.busy)
                }
            }
        }
        .foregroundStyle(Ink.text).tint(Ink.mint).background(Ink.background).preferredColorScheme(.dark)
        #if os(macOS)
        .frame(width: 676, height: 680)
        #else
        .presentationDetents([.large])
        #endif
        .interactiveDismissDisabled(!canClose)
        .alert("Sampler", isPresented: Binding(get: { session.error != nil }, set: { if !$0 { session.error = nil } })) {
            Button("OK") { session.error = nil }
        } message: { Text(session.error ?? "") }
        .confirmationDialog("Discard this performance?", isPresented: $discard, titleVisibility: .visible) {
            Button("Discard take", role: .destructive) {
                if leave { studio.sampler = nil }
                else { session.discardPerformance() }
            }
            Button("Cancel", role: .cancel) {}
        }
        .task {
            while !Task.isCancelled {
                session.poll()
                do { try await Task.sleep(for: .milliseconds(35)) } catch { return }
            }
        }
        .onChange(of: phase) { _, value in if value != .active { session.interrupt() } }
        .onChange(of: editing) { _, edge in
            input = nil
            if let edge { show(edge) }
        }
        .onDisappear {
            if studio.sampler === session { session.interrupt() }
            else { session.close() }
        }
    }

    private func header(inline: Bool) -> some View {
        HStack(spacing: 10) {
            Button("Cancel") {
                if canClose { studio.sampler = nil }
                else { leave = true; discard = true }
            }
            .buttonStyle(.plain).foregroundStyle(Ink.sub).frame(minHeight: 44)
            .keyboardShortcut(.cancelAction).disabled(session.busy).accessibilityIdentifier("sampler.cancel")
            Spacer(minLength: 0)
            VStack(spacing: 3) {
                Text("Sampler").font(.headline)
                Text(session.title).font(.caption).foregroundStyle(Ink.sub).lineLimit(1).truncationMode(.middle)
            }
            Spacer(minLength: 0)
            if !session.recording && !session.busy {
                GuideButton(topic: .sampler, iconOnly: true, beforeOpening: { session.interrupt() })
            }
            if inline { placement.fixedSize() }
            if session.busy { ProgressView().controlSize(.small) }
            else {
                Button(appliedTitle) { editing = nil; session.apply(in: studio) }
                    .buttonStyle(ActionButton(primary: true, compact: true))
                    .disabled(session.recording || invalidFrame).accessibilityIdentifier("sampler.apply")
            }
        }.padding(.horizontal, 16).frame(height: 61).background(Ink.panel)
    }

    private var placement: some View {
        HStack(spacing: 8) {
            Button {
                editing = nil
                session.apply(in: studio, asLayer: true, atPlayhead: atPlayhead)
            } label: {
                Label("Add as layer", systemImage: "plus.square.on.square")
                    .font(.callout.weight(.semibold)).lineLimit(1)
                    .frame(minHeight: 40).contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(Ink.mint)
            .disabled(session.busy || session.recording || invalidFrame || studio.arrangement.full)
            .accessibilityIdentifier("sampler.layer")
            Spacer(minLength: 0)
            if studio.arrangement.full {
                Text("8 layers full").font(.caption).foregroundStyle(Ink.sub)
            } else if studio.position > 0 {
                Picker("New layer starts at", selection: $atPlayhead) {
                    Text("Start").tag(false)
                    Text(Display.time(studio.position, fraction: true)).tag(true)
                }.pickerStyle(.segmented).labelsHidden().frame(maxWidth: 180)
            } else {
                Text("At start").font(.caption).foregroundStyle(Ink.sub)
            }
        }.padding(.horizontal, 16).padding(.bottom, 4).background(Ink.panel)
    }

    private var zoomBar: some View {
        HStack(spacing: 4) {
            icon("Undo edit", "arrow.uturn.backward") { session.undo(); show(active) }
                .disabled(!session.canUndo).keyboardShortcut("z")
            icon("Redo edit", "arrow.uturn.forward") { session.redo(); show(active) }
                .disabled(!session.canRedo).keyboardShortcut("z", modifiers: [.command, .shift])
            Spacer(minLength: 0)
            Text("\(edit.count) frames").readout(11).foregroundStyle(Ink.sub).lineLimit(1).minimumScaleFactor(0.75)
            Spacer(minLength: 0)
            icon("Fit selection", "arrow.left.and.right.square") {
                range.focus(edit.start + edit.count / 2, width: edit.count + edit.count / 10)
            }
            icon("Zoom out", "minus.magnifyingglass") { zoom(range.count * 2) }.disabled(range.count >= range.total)
            icon("Zoom in", "plus.magnifyingglass") { zoom(max(range.minimum, range.count / 2)) }
                .disabled(range.count <= range.minimum)
        }
    }

    private func zoom(_ width: Int) { range.focus(edit.frame(active), width: width) }
    private func show(_ edge: SampleEdge) {
        active = edge
        let frame = edit.frame(edge)
        if frame < range.start || frame > range.end { range.focus(frame) }
    }

    private var rangeBar: some View {
        HStack(spacing: 10) {
            Text("\(range.start)").readout(10)
            if range.count < range.total {
                Slider(value: Binding(get: { Double(range.start) }, set: { range.start = Int($0.rounded()) }),
                       in: 0...Double(range.total - range.count))
                    .accessibilityLabel("Visible frame range")
                Button("Fit all") { range = SampleWindow(frames: range.total) }
                    .buttonStyle(.plain).font(.caption.weight(.semibold)).foregroundStyle(Ink.mint)
            } else {
                Spacer()
                Text("Stereo · \(Display.rate(rate))").font(.caption)
                Spacer()
            }
            Text("\(range.end)").readout(10)
        }.foregroundStyle(Ink.sub)
    }

    @ViewBuilder private var controls: some View {
        switch page {
        case 0:
            VStack(spacing: 6) {
                ForEach(SampleEdge.allCases) { edge in edgeEditor(edge) }
                if invalidFrame, let editing {
                    let allowed = frameLimits(editing)
                    Text("Enter a frame from \(allowed.lowerBound) to \(allowed.upperBound).")
                        .font(.caption.weight(.medium)).foregroundStyle(Ink.fire)
                }
                HStack(spacing: 10) {
                    Button("Select all") { session.edit { $0.move(.start, to: 0); $0.move(.end, to: $0.frames) } }
                        .buttonStyle(ActionButton(compact: true))
                    Spacer()
                    Toggle("Reverse", isOn: field(\.reversed)).toggleStyle(.switch)
                }
                Text("Drag a marker or type a frame. Out is exclusive. Tap the waveform icon to snap to a zero crossing. Audition is dry.")
                    .font(.caption).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
            }
        case 1:
            let maximum = max(1, edit.count)
            VStack(spacing: 12) {
                fade(.start, maximum: maximum)
                fade(.end, maximum: maximum)
                Fader(title: "Slice gain", value: field(\.gainDB, group: "gain"), range: -48...12)
            }
        case 2:
            VStack(spacing: 12) {
                HStack {
                    Picker("Root", selection: $session.keys.root) {
                        ForEach(24...96, id: \.self) { note in Text(SampleKeys.name(note)).tag(note) }
                    }.fixedSize()
                    Spacer()
                    Toggle("Loop", isOn: $session.keys.loop).toggleStyle(.switch)
                }
                Fader(title: "Fine pitch", value: $session.keys.cents, range: -100...100, step: 1, unit: " ct")
                Fader(title: "Key level", value: $session.keys.volume, range: -48...0, reset: -6)
                if session.keys.loop {
                    time("Loop crossfade", $session.keys.crossfade, limit: min(1, Double(edit.count / 2) / rate))
                }
                Text("Hold notes or latch a chord. Key settings affect the next note and recorded performances. Use slice keeps the sample at its original pitch.")
                    .font(.caption).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
            }
        default:
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 220), spacing: 22)], spacing: 10) {
                time("Attack", $session.keys.attack, limit: 5)
                time("Decay", $session.keys.decay, limit: 5)
                Fader(title: "Sustain", value: Binding(get: { session.keys.sustain * 100 },
                                                      set: { session.keys.sustain = $0 / 100 }),
                      range: 0...100, step: 1, unit: "%", reset: 84)
                time("Release", $session.keys.release, limit: 10)
            }
        }
    }

    private func edgeEditor(_ edge: SampleEdge) -> some View {
        let value = edit.frame(edge)
        let set: (Int) -> Void = { frame in
            editing = nil
            session.edit { $0.move(edge, to: frame) }
            show(edge)
        }
        return HStack(spacing: 7) {
            Button(edge.rawValue) { show(edge) }
                .font(.callout.bold()).buttonStyle(.plain)
                .frame(width: 31, height: 37)
                .foregroundStyle(active == edge ? Ink.fire : Ink.cool)
            // Keep incomplete digits local. For example, entering Out 2500
            // after In 1800 must not clamp the first "2" to 1801.
            TextField(edge.rawValue, text: Binding(get: {
                editing == edge ? input ?? String(value) : String(value)
            }, set: { string in
                guard editing == edge else { return }
                input = string
                if let frame = Int(string), frameLimits(edge).contains(frame) {
                    session.edit(group: "entry" + edge.rawValue) { $0.move(edge, to: frame) }
                    show(edge)
                }
            }))
                .focused($editing, equals: edge)
                .onSubmit { if !invalidFrame { editing = nil } }
                .onChange(of: value) { _, new in
                    if editing == edge, let input, Int(input) != new { self.input = nil }
                }
                .textFieldStyle(.plain).multilineTextAlignment(.trailing)
                .readout(13).padding(.horizontal, 9).frame(minHeight: 37)
                .background(Ink.well, in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(active == edge ? Ink.fire.opacity(0.6) : Ink.line))
                .accessibilityLabel("\(edge.rawValue) frame").accessibilityIdentifier("sampler.\(edge.rawValue)")
                #if os(iOS)
                .keyboardType(.numbersAndPunctuation)
                #endif
            icon("Move \(edge.rawValue) back one frame", "minus") { set(value - 1) }
            icon("Move \(edge.rawValue) forward one frame", "plus") { set(value + 1) }
            icon("Snap \(edge.rawValue) to zero crossing", "waveform") { session.snap(edge); show(edge) }
        }
    }

    private func icon(_ label: String, _ image: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: image).font(.system(size: 14, weight: .medium))
                .frame(width: 33, height: 34)
                .background(Ink.raised, in: RoundedRectangle(cornerRadius: 8))
        }.buttonStyle(.plain).tooltip(label)
    }

    private func field<T>(_ key: WritableKeyPath<SampleEdit, T>, group: String? = nil) -> Binding<T> {
        Binding(get: { session.edit[keyPath: key] }, set: { value in
            session.edit(group: group) { $0[keyPath: key] = value }
        })
    }

    private func fade(_ edge: SampleEdge, maximum: Int) -> some View {
        let key: WritableKeyPath<SampleEdit, Int> = edge == .start ? \.fadeIn : \.fadeOut
        let binding = field(key, group: "fade" + edge.rawValue)
        let name = edge == .start ? "Fade in" : "Fade out"
        return VStack(spacing: 5) {
            HStack {
                Text(name).font(.callout.weight(.medium))
                Spacer()
                TextField(name, value: Binding(get: { binding.wrappedValue },
                                               set: { binding.wrappedValue = min(maximum, max(0, $0)) }),
                          format: .number.grouping(.never))
                    .multilineTextAlignment(.trailing).textFieldStyle(.plain).readout(12)
                    .padding(7).frame(width: 90).background(Ink.well, in: RoundedRectangle(cornerRadius: 7))
                    .accessibilityLabel(name + " frames")
                Text("frames").font(.caption).foregroundStyle(Ink.sub)
            }
            Slider(value: Binding(get: { sqrt(Double(binding.wrappedValue) / Double(maximum)) },
                                  set: { binding.wrappedValue = Int(($0 * $0 * Double(maximum)).rounded()) }))
                .accessibilityLabel(name)
        }
    }

    @ViewBuilder private func time(_ name: String, _ value: Binding<Double>, limit: Double) -> some View {
        if limit > 0 {
            let current = min(limit, value.wrappedValue)
            VStack(spacing: 4) {
                HStack {
                    Text(name).font(.callout.weight(.medium))
                    Spacer()
                    Text(String(format: "%.2f ms", current * 1000)).readout(11).foregroundStyle(Ink.mint)
                }
                Slider(value: Binding(get: { pow(current / limit, 1.0 / 3) },
                                      set: { value.wrappedValue = min(limit, $0 * $0 * $0 * limit) }))
                    .accessibilityLabel(name)
            }
        }
    }

    private func keyboard(compact: Bool) -> some View {
        VStack(spacing: 6) {
            HStack(spacing: 8) {
                if session.recording {
                    Image(systemName: "record.circle.fill").foregroundStyle(Color.red)
                    Text(session.elapsed == 0 ? "Play to start" : Display.time(session.elapsed, fraction: true) + " / " + Display.time(session.recordingLimit))
                        .readout(12).minimumScaleFactor(0.7).lineLimit(1)
                    Spacer()
                    Button("Stop take") { session.finishPerformance() }
                        .buttonStyle(ActionButton(primary: true, compact: true))
                        .accessibilityIdentifier("sampler.stopRecording")
                } else {
                    Button { session.preview() } label: {
                        Label(session.previewing ? "Stop slice" : "Play slice",
                              systemImage: session.previewing ? "stop.fill" : "play.fill")
                    }.buttonStyle(ActionButton(compact: true)).accessibilityIdentifier("sampler.play")
                    Spacer(minLength: 1)
                    if !compact {
                        Text("Dry audition · \(String(format: "%.3f s", Double(edit.count) / rate))")
                            .font(.caption).foregroundStyle(Ink.sub)
                        Spacer(minLength: 1)
                    }
                    Button { session.recordKeys() } label: {
                        Label("Record keys", systemImage: "record.circle").foregroundStyle(Color(rgb: 0xFF8791))
                    }.buttonStyle(ActionButton(compact: true)).accessibilityIdentifier("sampler.record")
                }
            }
            SamplerKeyboard(session: session, compact: compact)
        }
    }

    private func review(_ take: Track) -> some View {
        VStack(alignment: .leading, spacing: 15) {
            Label("Keyboard performance", systemImage: "pianokeys").font(.title3.bold())
            Text("\(take.audio.frames) frames · \(Display.time(take.duration, fraction: true)) · \(Display.rate(take.rate))")
                .readout().foregroundStyle(Ink.sub)
            Canvas { context, size in
                var drawing = Path()
                let mid = size.height / 2
                for i in take.source.mins.indices {
                    let x = CGFloat(i) * size.width / CGFloat(take.source.mins.count)
                    drawing.move(to: CGPoint(x: x, y: mid - mid * CGFloat(take.source.mins[i])))
                    drawing.addLine(to: CGPoint(x: x, y: mid - mid * CGFloat(take.source.maxs[i])))
                }
                context.stroke(drawing, with: .color(Ink.mint), lineWidth: 1.25)
            }.frame(height: 138).background(Ink.well).clipShape(RoundedRectangle(cornerRadius: 10))
            HStack {
                Button(session.reviewing ? "Stop" : "Play take") { session.review() }
                    .buttonStyle(ActionButton(compact: true))
                Spacer()
                Button("Discard take") { leave = false; discard = true }
                    .buttonStyle(.plain).foregroundStyle(Ink.fire)
            }
            Text("Use take loads this dry performance into the track. Reopen Sampler to edit it or export the master with both racks.")
                .font(.callout).foregroundStyle(Ink.sub)
        }
    }
}
