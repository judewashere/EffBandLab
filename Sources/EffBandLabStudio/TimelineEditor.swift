import SwiftUI

struct TimelineEditor: View {
    @Bindable var studio: Studio

    var body: some View {
        let project = studio.arrangement
        let index = project.layers.firstIndex { $0.id == project.active } ?? 0
        let inputs = project.layers.map { TimelineInput(title: $0.title, audio: $0.audio, startTime: $0.start) }
        TimelineWorkspace(inputs: inputs, rate: project.rate, selected: index, position: studio.position,
                          comp: false, allowAdd: !project.full, tempo: $studio.tempo) { bounce, replace in
            guard let layer = project.selected else { throw StudioError("Choose a layer to edit.") }
            try await studio.commitTimeline(bounce.audio, title: replace ? layer.title : layer.title + " · Edit",
                                            replacing: replace ? layer.id : nil, offset: bounce.offset)
        }
    }
}

struct TimelineWorkspace: View {
    let inputs: [TimelineInput]
    let rate: Double
    let selected: Int
    let position: Double?
    let comp: Bool
    let allowAdd: Bool
    @Binding var tempo: TempoGrid
    let save: @MainActor (TimelineRender, Bool) async throws -> Void

    @State private var session: TimelineSession?
    @State private var failure: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Group {
            if let session {
                TimelineSurface(session: session, title: inputs.indices.contains(selected) ? inputs[selected].title : session.current.title,
                                comp: comp, allowAdd: allowAdd, omitted: inputs.count - session.edits.sources.count,
                                tempo: $tempo, save: save)
            } else {
                VStack(spacing: 18) {
                    if let failure {
                        Label(failure, systemImage: "exclamationmark.triangle")
                            .font(.headline).multilineTextAlignment(.center)
                    } else {
                        ProgressView()
                        Text("Aligning waveforms…").foregroundStyle(Ink.sub)
                    }
                    Button(failure == nil ? "Cancel" : "Close") { dismiss() }
                        .buttonStyle(ActionButton(compact: true))
                }.padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Ink.background).foregroundStyle(Ink.text).preferredColorScheme(.dark).tint(Ink.mint)
        #if os(macOS)
        .frame(width: 728, height: 682)
        #else
        .presentationDetents([.large])
        #endif
        .interactiveDismissDisabled(session?.edits.changed == true || session?.busy == true)
        .task {
            guard session == nil else { return }
            do {
                let renderer = TimelineRenderer()
                let edits = try await renderer.load(inputs, rate: rate, selected: selected)
                try Task.checkCancellation()
                let frame = position.map { Int(($0 * rate).rounded()) } ?? edits.start
                session = TimelineSession(edits, cursor: frame, renderer: renderer)
            } catch {
                if !Task.isCancelled { failure = error.localizedDescription }
            }
        }
    }
}

struct TimelineSurface: View {
    @Bindable var session: TimelineSession
    let title: String
    let comp: Bool
    let allowAdd: Bool
    let omitted: Int
    @Binding var tempo: TempoGrid
    let save: @MainActor (TimelineRender, Bool) async throws -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var discarding = false
    @State private var replacing = false

    private var edits: TimelineEdits { session.edits }
    private var selectedIndex: Int { edits.clips.firstIndex { $0.id == edits.selected.id } ?? 0 }
    private var time: Double { Double(session.listening ?? session.cursor) / session.rate }
    private var fullTime: String {
        let ms = Int((time * 1000).rounded())
        return String(format: "%d:%02d.%03d", ms / 60000, ms / 1000 % 60, ms % 1000)
    }

    var body: some View {
        GeometryReader { proxy in
            let compact = proxy.size.width < 520
            VStack(spacing: 0) {
                header
                Rule()
                ScrollView {
                    contents(compact: compact)
                }
                .scrollBounceBehavior(.basedOnSize)
                .scrollDismissesKeyboard(.interactively)
                Rule()
                footer(compact: compact)
            }
            .disabled(session.busy)
            .overlay {
                if let operation = session.operation {
                    ZStack {
                        Color.black.opacity(0.64).ignoresSafeArea()
                        VStack(spacing: 13) {
                            ProgressView()
                            Text(operation).font(.callout)
                            Button("Cancel") { session.cancel() }.buttonStyle(ActionButton(compact: true))
                        }.padding(22).panel()
                    }
                }
            }
        }
        .onDisappear { session.cancel() }
        .onChange(of: phase) { _, phase in if phase != .active { session.interrupt() } }
        .onChange(of: tempo) { _, tempo in session.monitor(tempo) }
        .task(id: session.playing) {
            while session.playing && !Task.isCancelled {
                session.poll()
                try? await Task.sleep(for: .milliseconds(33))
            }
        }
        .alert("Discard this edit?", isPresented: $discarding) {
            Button("Keep editing", role: .cancel) {}
            Button("Discard", role: .destructive) { dismiss() }
        } message: { Text("Your source audio stays unchanged.") }
        .alert("Replace the audio in “\(title)”?", isPresented: $replacing) {
            Button("Cancel", role: .cancel) {}
            Button("Replace") { apply(true) }
        } message: { Text("The layer keeps its effects, level and balance. You can undo the replacement in the studio.") }
        .alert("Timeline", isPresented: Binding(get: { session.error != nil }, set: { if !$0 { session.error = nil } })) {
            Button("OK") { session.error = nil }
        } message: { Text(session.error ?? "") }
    }

    private var header: some View {
        HStack(spacing: 8) {
            tool("xmark", "Close editor", id: "timeline.close") {
                session.stop()
                if edits.changed { discarding = true } else { dismiss() }
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(comp ? "Comp takes" : "Timeline").font(.system(size: 19, weight: .bold))
                    .accessibilityIdentifier(comp ? "comp.editor" : "timeline.editor")
                Text(title).font(.caption).lineLimit(1).truncationMode(.middle).foregroundStyle(Ink.sub)
            }
            Spacer(minLength: 2)
            tool("arrow.uturn.backward", "Undo", id: "timeline.undo") { session.undo() }
                .disabled(!edits.canUndo).keyboardShortcut("z", modifiers: [.command])
            tool("arrow.uturn.forward", "Redo", id: "timeline.redo") { session.redo() }
                .disabled(!edits.canRedo).keyboardShortcut("z", modifiers: [.command, .shift])
        }.padding(.horizontal, 13).padding(.vertical, 11)
    }

    func contents(compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 9) {
                navigation(compact: compact)
                TimelineWaveforms(session: session, tempo: tempo, comp: comp, sources: false)
                clipTools(compact: compact)
                if edits.sequence.joins.contains(where: \.throughZero) {
                    Text("Where no audio overlaps a cut, the two edges fade through silence.")
                        .font(.caption).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
                }
            }.padding(12).panel()
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text(comp ? "Take lanes" : "Source layers").eyebrow()
                    Spacer()
                    Button("Keep only range") { session.keepSelection() }
                        .buttonStyle(.plain).font(.caption.weight(.semibold)).foregroundStyle(Ink.mint)
                        .accessibilityIdentifier("timeline.crop")
                }
                Text("Drag across a dry waveform. “Use range” replaces that section. “Keep only range” trims the edit to the selection.")
                    .font(.caption).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
                if omitted > 0 {
                    Text("\(omitted) take(s) ended before frame zero and remain in Recordings.")
                        .font(.caption).foregroundStyle(Ink.fire).fixedSize(horizontal: false, vertical: true)
                }
                TimelineWaveforms(session: session, tempo: tempo, comp: comp, sources: true)
                rangeTools(compact: compact)
            }.padding(12).panel()
            Text("Frame numbers use the project rate of \(Display.rate(session.rate)). The out point is exclusive. Moving over another clip replaces the covered range. Gaps stay silent.")
                .font(.caption).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 3)
        }
        .padding(compact ? 10 : 14).frame(maxWidth: .infinity, alignment: .leading)
    }

    private func navigation(compact: Bool) -> some View {
        VStack(spacing: 6) {
            HStack(spacing: 6) {
                Text(fullTime).readout(compact ? 14 : 17).foregroundStyle(Ink.fire)
                if !compact {
                    Text("Bar \(tempo.position(time))").readout(11).foregroundStyle(Ink.sub)
                    Text("·  \(Int(tempo.bpm)) BPM").font(.caption).foregroundStyle(Ink.sub)
                }
                Spacer(minLength: 1)
                tempoMenu
                tool("minus.magnifyingglass", "Zoom out", id: "timeline.zoomOut") {
                    session.window.zoom(to: session.window.count * 2, around: session.cursor)
                }.disabled(session.window.travel == 0)
                tool("plus.magnifyingglass", "Zoom in", id: "timeline.zoomIn") {
                    session.window.zoom(to: session.window.count / 2, around: session.cursor)
                }.disabled(session.window.count <= session.window.minimum)
                if !compact || session.window.travel > 0 {
                    tool("arrow.left.and.right", "Fit all", id: "timeline.fit") {
                        session.window.zoom(to: session.window.total, around: session.cursor)
                    }.disabled(session.window.travel == 0)
                }
            }
            if session.window.travel > 0 {
                Slider(value: Binding(get: { Double(session.window.lower) },
                                      set: { session.window.pan(Int($0.rounded())) }),
                       in: 0...Double(max(1, session.window.travel)))
                    .accessibilityLabel("Scroll timeline")
            }
        }
    }

    private var tempoMenu: some View {
        Menu {
            Text("\(Int(tempo.bpm)) BPM · \(tempo.beatsPerBar) beats per bar")
            Toggle("Snap to grid", isOn: $tempo.snap)
            Toggle("Show grid", isOn: $tempo.showGrid)
            Toggle("Preview metronome", isOn: $tempo.click)
            Picker("Grid spacing", selection: $tempo.subdivision) {
                Text("Beat").tag(1)
                Text("Half beat").tag(2)
                Text("Quarter beat").tag(4)
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "grid")
                Text(tempo.snap ? "Snap" : "Grid").font(.caption.weight(.semibold))
            }.foregroundStyle(tempo.snap ? Ink.mint : Ink.sub)
                .padding(.horizontal, 8).frame(minHeight: 34)
                .background(tempo.snap ? Ink.mint.opacity(0.12) : Ink.raised, in: RoundedRectangle(cornerRadius: 9))
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel("Grid and snap").accessibilityIdentifier("timeline.grid")
    }

    private func clipTools(compact: Bool) -> some View {
        VStack(spacing: 9) {
            HStack(spacing: 6) {
                TimelineFrameField(title: "Playhead", value: session.cursor, id: "timeline.cursor", maximum: session.window.total,
                                   set: session.setCursor)
                TimelineFrameField(title: "Clip start", value: edits.selected.start, id: "timeline.move",
                                   maximum: StereoPCM.frameLimit - edits.selected.count, set: session.move)
                if !compact { fadePicker }
            }
            HStack(spacing: 6) {
                Menu {
                    ForEach(Array(edits.clips.enumerated()), id: \.element.id) { i, clip in
                        Button("\(i + 1) · \(edits.sources[clip.source].title) · \(clip.start)") {
                            session.select(clip)
                            session.setCursor(clip.start)
                        }
                    }
                } label: {
                    Text("Clip \(selectedIndex + 1)").font(.callout.weight(.medium)).lineLimit(1)
                }.menuStyle(.borderlessButton).fixedSize()
                Spacer(minLength: 2)
                Button { session.split() } label: {
                    Label("Split", systemImage: "scissors")
                }.buttonStyle(ActionButton(compact: true)).disabled(!session.canSplit)
                    .accessibilityIdentifier("timeline.split")
                tool("arrow.right.to.line", "Move to playhead", id: "timeline.moveToCursor") {
                    session.move(to: session.cursor)
                }.disabled(session.cursor == edits.selected.start)
                tool("plus.square.on.square", "Duplicate at end", id: "timeline.duplicate") { session.duplicate() }
                tool("trash", "Remove clip", id: "timeline.remove") { session.remove() }.disabled(edits.clips.count == 1)
            }
            if compact { fadePicker }
        }
    }

    private var fadePicker: some View {
        HStack(spacing: 5) {
            Text("Crossfade").font(.caption).foregroundStyle(Ink.sub)
            Menu {
                ForEach([0, 1, 2, 5, 10, 20, 50, 100, 250, 500, 1000], id: \.self) { ms in
                    Button(ms == 0 ? "Off" : "\(ms) ms") { session.fade(Int((session.rate * Double(ms) / 1000).rounded())) }
                }
            } label: {
                let ms = Int((Double(edits.fade) * 1000 / session.rate).rounded())
                Text(ms == 0 ? "Off" : "\(ms) ms").readout(12)
            }.menuStyle(.borderlessButton).fixedSize().accessibilityIdentifier("timeline.crossfade")
        }.padding(.horizontal, 10).frame(minHeight: 38).background(Ink.well, in: RoundedRectangle(cornerRadius: 8))
    }

    private func rangeTools(compact: Bool) -> some View {
        let layout = compact ? AnyLayout(VStackLayout(spacing: 9)) : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            HStack(spacing: 6) {
                TimelineFrameField(title: "In", value: session.selection.lowerBound, id: "timeline.in", maximum: session.current.end) {
                    session.setEdge(.start, to: $0)
                }
                TimelineFrameField(title: "Out", value: session.selection.upperBound, id: "timeline.out", maximum: session.current.end) {
                    session.setEdge(.end, to: $0)
                }
            }
            HStack(spacing: 6) {
                Button(session.auditioningSource ? "Stop" : "Hear range") { session.preview(sourceOnly: true, tempo: tempo) }
                    .accessibilityIdentifier("timeline.audition")
                Button("Use range") { session.useSelection() }.accessibilityIdentifier("timeline.use")
            }.buttonStyle(ActionButton(compact: true))
        }
    }

    private func footer(compact: Bool) -> some View {
        HStack(spacing: 8) {
            Button { if session.playing { session.stop() } else { session.preview(tempo: tempo) } } label: {
                Image(systemName: session.playing ? "stop.fill" : "play.fill")
                    .font(.system(size: 16, weight: .medium)).frame(width: 42, height: 42)
                    .foregroundStyle(Ink.background).background(Ink.mint, in: Circle())
            }.buttonStyle(.plain).keyboardShortcut(.space, modifiers: [])
                .tooltip(session.playing ? "Stop preview" : "Preview edit from playhead")
                .accessibilityIdentifier("timeline.play")
            if !compact || comp {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Dry preview").font(.caption.weight(.semibold))
                    Text(Display.time(Double(edits.end - edits.start) / session.rate, fraction: true))
                        .readout(11).foregroundStyle(Ink.sub)
                }
            }
            Spacer(minLength: 1)
            if comp {
                Button("Save comp") { apply(false) }.buttonStyle(ActionButton(primary: true, compact: true))
                    .accessibilityIdentifier("comp.save")
            } else {
                Button("Replace") { session.stop(); replacing = true }
                    .buttonStyle(ActionButton(compact: true)).accessibilityIdentifier("timeline.replace")
                Button("Add layer") { apply(false) }.buttonStyle(ActionButton(primary: true, compact: true))
                    .disabled(!allowAdd).accessibilityIdentifier("timeline.add")
            }
        }.padding(.horizontal, 14).padding(.vertical, 10).background(Ink.panel)
    }

    private func tool(_ symbol: String, _ title: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 13, weight: .semibold))
                .frame(width: 34, height: 34).background(Ink.raised, in: RoundedRectangle(cornerRadius: 9))
                #if os(iOS)
                .padding(.vertical, 5)
                #endif
                .contentShape(Rectangle())
        }.buttonStyle(.plain).tooltip(title).accessibilityIdentifier(id)
    }

    private func apply(_ replacing: Bool) {
        session.commit { bounce in
            try await save(bounce, replacing)
            dismiss()
        }
    }
}

private struct TimelineFrameField: View {
    let title: String
    let value: Int
    let id: String
    let maximum: Int
    let set: (Int) -> Void
    @State private var draft: String?
    @FocusState private var focused: Bool

    private var valid: Int? {
        guard let draft, let frame = Int(draft), (0...maximum).contains(frame) else { return nil }
        return frame
    }

    var body: some View {
        HStack(spacing: 4) {
            Text(title).font(.caption).foregroundStyle(Ink.sub).lineLimit(1)
            TextField("Frame", text: Binding(get: { draft ?? String(value) }, set: { draft = $0 }))
                .textFieldStyle(.plain).focused($focused).readout(12)
                .multilineTextAlignment(.trailing).onSubmit { submit() }
                .foregroundStyle(draft == nil || valid != nil ? Ink.text : Ink.fire)
                .accessibilityLabel("\(title) frame").accessibilityIdentifier(id)
                #if os(iOS)
                .keyboardType(.numberPad)
                #endif
            if draft != nil {
                Button { submit() } label: {
                    Image(systemName: valid == nil ? "xmark.circle" : "checkmark.circle.fill")
                        .foregroundStyle(valid == nil ? Ink.fire : Ink.mint)
                }.buttonStyle(.plain).tooltip(valid == nil ? "Reset \(title)" : "Set \(title)")
            }
        }
        .padding(.horizontal, 9).frame(minWidth: 94, minHeight: 38)
        .background(Ink.well, in: RoundedRectangle(cornerRadius: 8))
        .onChange(of: value) { _, _ in draft = nil }
        .onChange(of: focused) { _, focused in if !focused && draft != nil { submit() } }
    }

    private func submit() {
        if let valid { set(valid) }
        draft = nil
        focused = false
    }
}
