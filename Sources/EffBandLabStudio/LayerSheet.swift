import SwiftUI
import UniformTypeIdentifiers

struct LayerSheet: View {
    @Bindable var studio: Studio
    @Environment(\.dismiss) private var dismiss
    @State private var picking = false
    @State private var rack = false
    @State private var removing = false
    @State private var startField = ""

    private var project: Arrangement { studio.arrangement }
    private var blocked: Bool { studio.locked }
    private let palette: [UInt32] = [0x78CFB9, 0xF3BC71, 0x90BBFD, 0xD8A2E7, 0xD3D580, 0xF5938A, 0x8FCFDB, 0xC6B0FF]

    var body: some View {
        VStack(spacing: 0) {
            header
            Rule()
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(Array(project.layers.enumerated()), id: \.element.id) { index, layer in
                            row(layer, index: index).id(layer.id)
                        }
                        if !project.layers.isEmpty && !project.layers.contains(where: project.audible) {
                            Label("All layers are silent. Check mute and solo.", systemImage: "speaker.slash")
                                .font(.callout).foregroundStyle(Ink.fire)
                        }
                        if let layer = project.selected {
                            editor(layer)
                        }
                    }
                    .padding(15).frame(maxWidth: .infinity, alignment: .leading)
                }.scrollBounceBehavior(.basedOnSize)
                .onChange(of: project.layers.count) { old, next in
                    if next > old, let active = project.active { proxy.scrollTo(active, anchor: .top) }
                }
            }
            Rule()
            transport
        }
        .disabled(blocked)
        .overlay {
            if let operation = studio.loading {
                ZStack {
                    Color.black.opacity(0.65).ignoresSafeArea()
                    VStack(spacing: 16) {
                        ProgressView()
                        Text(operation).font(.headline)
                        Button("Cancel") { studio.cancelOperation() }.buttonStyle(ActionButton(compact: true))
                    }.padding(28).panel()
                }
            }
        }
        .background(Ink.background).foregroundStyle(Ink.text).tint(Ink.mint).preferredColorScheme(.dark)
        #if os(macOS)
        .frame(width: 610, height: 672)
        #else
        .presentationDetents([.large])
        #endif
        .interactiveDismissDisabled(blocked)
        .onChange(of: project.active, initial: true) { _, _ in updateStart() }
        .onChange(of: project.selected?.offset) { _, _ in updateStart() }
        .sheet(isPresented: $rack) { FXRackSheet(studio: studio, bus: .track) }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.audio, .zip] + ExportDocument.readableContentTypes,
                      allowsMultipleSelection: true) {
            do {
                let files = try $0.get()
                guard let first = files.first else { return }
                if files.count > 1 || first.pathExtension.lowercased() == "zip" {
                    route(.importTracks(files))
                } else { studio.arrange(.add(.file(first))) }
            }
            catch {
                if (error as? CocoaError)?.code != .userCancelled { studio.error = error.localizedDescription }
            }
        }
        .confirmationDialog("Remove this layer?", isPresented: $removing, titleVisibility: .visible) {
            Button("Remove layer", role: .destructive) { studio.arrange(.remove) }
                .accessibilityIdentifier("layers.confirmRemove")
            Button("Cancel", role: .cancel) {}
        } message: {
            if project.layers.count == 1 {
                Text("Removing “\(project.selected?.title ?? "")” leaves an empty studio. You can undo before starting a new track. Your files and backups stay unchanged.")
            } else {
                Text("Remove “\(project.selected?.title ?? "")” from the mix? The source file will stay unchanged.")
            }
        }
        .alert("Layers", isPresented: Binding(get: { studio.error != nil }, set: { if !$0 { studio.error = nil } })) {
            Button("OK") { studio.error = nil }
        } message: { Text(studio.error ?? "") }
    }

    private var header: some View {
        VStack(spacing: 9) {
            HStack(spacing: 10) {
                Text("Layers").font(.title2.bold())
                Text("\(project.layers.count)/\(Arrangement.limit)").readout().foregroundStyle(Ink.sub)
                Spacer()
                GuideButton(topic: .layers, iconOnly: true)
                Button { studio.undoRecording() } label: {
                    Image(systemName: "arrow.uturn.backward").frame(width: 36, height: 36)
                }.buttonStyle(.plain).disabled(studio.previousRecording == nil)
                    .tooltip("Undo last layer edit").accessibilityIdentifier("layers.undo")
                    .keyboardShortcut("z")
                Button("Done") { dismiss() }.buttonStyle(ActionButton(compact: true))
                    .keyboardShortcut(.cancelAction).accessibilityIdentifier("layers.done")
            }
            HStack(spacing: 8) {
                Button { picking = true } label: {
                    Label("Add audio", systemImage: "plus").frame(maxWidth: .infinity)
                }.buttonStyle(ActionButton(primary: true, compact: true))
                    .accessibilityIdentifier("layers.add")
                Button { route(.recorder) } label: {
                    Label("Record", systemImage: "record.circle").foregroundStyle(Color(rgb: 0xFF8791))
                        .frame(maxWidth: .infinity)
                }.buttonStyle(ActionButton(compact: true)).accessibilityIdentifier("layers.record")
            }.disabled(project.full)
            StemImportButton { route(.importTracks([])) }
                .disabled(project.full).accessibilityIdentifier("layers.import")
        }.padding(15).background(Ink.panel)
    }

    private func row(_ layer: StudioLayer, index: Int) -> some View {
        let selected = layer.id == project.active
        let color = Color(rgb: palette[index % palette.count])
        let audible = project.audible(layer)
        return HStack(spacing: 7) {
            Button { studio.selectLayer(layer.id) } label: {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 5) {
                        Text("\(index + 1)").readout(11).foregroundStyle(color)
                        Text(layer.title).font(.callout.weight(.semibold))
                            .truncationMode(.middle).lineLimit(1)
                        Spacer(minLength: 2)
                        if !layer.inserts.isEmpty {
                            Text("\(layer.enabled.count) FX").readout(10).foregroundStyle(color)
                        }
                    }
                    HStack(spacing: 6) {
                        Text(Display.time(layer.audio.duration, fraction: true))
                        Text("·")
                        Text(Display.number(layer.level, signed: true) + " dB")
                        if layer.offset > 0 { Text("+\(Display.time(layer.start, fraction: true))") }
                    }.readout(10).foregroundStyle(Ink.sub).lineLimit(1).minimumScaleFactor(0.8)
                    LayerLane(layer: layer, total: project.frames, progress: studio.progress, tint: color)
                        .opacity(audible ? 1 : 0.35).frame(height: 28)
                }.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Select layer \(index + 1), \(layer.title)")
            .accessibilityIdentifier("layers.select.\(index)")
            .accessibilityAddTraits(selected ? .isSelected : [])
            switchButton("M", "Mute", layer.muted, Ink.fire) { change(layer, .mute) }
                .accessibilityIdentifier("layers.mute.\(index)")
            switchButton("S", "Solo", layer.solo, Color(rgb: 0xF3BC71)) { change(layer, .solo) }
                .accessibilityIdentifier("layers.solo.\(index)")
        }
        .padding(10).background(selected ? color.opacity(0.09) : Ink.panel, in: RoundedRectangle(cornerRadius: 11))
        .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(selected ? color.opacity(0.68) : Ink.border))
    }

    private func switchButton(_ letter: String, _ title: String, _ selected: Bool, _ color: Color,
                              _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(letter).font(.system(size: 13, weight: .bold))
                .foregroundStyle(selected ? Ink.background : Ink.sub)
                .frame(width: 36, height: 42)
                .background(selected ? color : Ink.raised, in: RoundedRectangle(cornerRadius: 9))
        }
        .buttonStyle(.plain).tooltip(title).accessibilityValue(selected ? "On" : "Off")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func editor(_ layer: StudioLayer) -> some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack {
                Text(layer.title).font(.headline).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 0)
                Button { studio.arrange(.duplicate) } label: {
                    Image(systemName: "plus.square.on.square").frame(width: 36, height: 38)
                }.disabled(project.full).tooltip("Duplicate layer").accessibilityIdentifier("layers.duplicate")
                Button { removing = true } label: {
                    Image(systemName: "trash").foregroundStyle(Ink.fire).frame(width: 36, height: 38)
                }.tooltip("Remove layer").accessibilityIdentifier("layers.remove")
            }.buttonStyle(.plain)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 196), spacing: 18)], spacing: 12) {
                Fader(title: "Level", value: Binding(get: { layer.level }, set: { change(layer, .level($0)) }),
                      range: -60...12)
                Fader(title: layer.pan == 0 ? "Balance" : (layer.pan > 0 ? "Balance · R" : "Balance · L"),
                      value: Binding(get: { layer.pan * 100 }, set: { change(layer, .pan($0 / 100)) }),
                      range: -100...100, step: 1, unit: "%")
            }
            HStack(spacing: 8) {
                Button { rack = true } label: {
                    Label("Track FX", systemImage: "waveform").frame(maxWidth: .infinity)
                }.accessibilityIdentifier("layers.inserts")
                Button { route(.sampler) } label: {
                    Label("Sampler", systemImage: "pianokeys").frame(maxWidth: .infinity)
                }.accessibilityIdentifier("layers.sampler")
            }.buttonStyle(ActionButton(compact: true))
            Button { route(.timeline) } label: {
                Label("Edit timeline", systemImage: "scissors").frame(maxWidth: .infinity)
            }.buttonStyle(ActionButton(compact: true)).accessibilityIdentifier("layers.timeline")
            Rule()
            HStack {
                Text("Start frame").font(.callout.weight(.medium))
                Spacer(minLength: 0)
                Text(String(format: "%.4f s", layer.start)).readout(11).foregroundStyle(Ink.sub)
            }
            HStack(spacing: 8) {
                TextField("0", text: $startField)
                    .textFieldStyle(.plain).multilineTextAlignment(.trailing).readout(13)
                    .padding(9).background(Ink.well, in: RoundedRectangle(cornerRadius: 8))
                    .onSubmit { setStart(layer) }
                    .accessibilityLabel("Start frame").accessibilityIdentifier("layers.offset")
                    #if os(iOS)
                    .keyboardType(.numbersAndPunctuation)
                    #endif
                Button("Set") { setStart(layer) }
                    .disabled(Int(startField) == layer.offset).accessibilityIdentifier("layers.align")
                Button("Playhead") {
                    let position = studio.playing ? studio.track?.player.meters.position_seconds ?? 0 : studio.position
                    setFrame(Int((position * layer.audio.rate).rounded()), layer)
                }
            }.buttonStyle(ActionButton(compact: true))
            Text("Layer FX run before level and balance. The master rack and profile process the sum once.")
                .font(.caption).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
        }.padding(14).panel()
    }

    private var transport: some View {
        HStack(spacing: 9) {
            Button { studio.togglePlay() } label: {
                Image(systemName: studio.playing ? "pause.fill" : "play.fill")
                    .frame(width: 42, height: 42).background(Ink.fire, in: Circle()).foregroundStyle(Ink.background)
            }.buttonStyle(.plain).tooltip(studio.playing ? "Pause" : "Play")
                .disabled(!studio.playing && !studio.liveReady).keyboardShortcut(.space, modifiers: [])
            Slider(value: Binding(get: { studio.progress }, set: { studio.seek($0) }))
                .accessibilityLabel("Playhead position")
            Picker("Listen to", selection: $studio.original) {
                Text(studio.comparison).tag(true)
                Text("Master").tag(false)
            }.pickerStyle(.segmented).labelsHidden().fixedSize()
        }.padding(.horizontal, 15).padding(.vertical, 11).background(Ink.panel)
    }

    private func updateStart() { startField = String(project.selected?.offset ?? 0) }

    private func setStart(_ layer: StudioLayer) {
        guard let frame = Int(startField.trimmingCharacters(in: .whitespaces)), frame >= 0 else {
            studio.error = "Enter a nonnegative whole frame number."
            return
        }
        setFrame(frame, layer)
    }

    private func setFrame(_ frame: Int, _ layer: StudioLayer) {
        guard frame != layer.offset else { updateStart(); return }
        studio.arrange(.offset(frame))
    }

    private func change(_ layer: StudioLayer, _ change: LayerAdjustment) {
        do { try studio.changeLayer(layer.id, change) }
        catch { studio.error = error.localizedDescription }
    }

    private func route(_ tool: LayerTool) {
        studio.nextLayerTool = tool
        dismiss()
    }
}

private struct LayerLane: View {
    let layer: StudioLayer
    let total: Int
    let progress: Double
    let tint: Color

    var body: some View {
        Canvas { context, size in
            guard total > 0 else { return }
            let scale = size.width / CGFloat(total)
            let start = scale * CGFloat(layer.offset)
            let length = max(1, scale * CGFloat(layer.audio.frames))
            let points = layer.asset.peaks
            let peak = max(0.0001, points.max() ?? 0)
            let middle = size.height / 2
            let box = CGRect(x: start, y: 0, width: length, height: size.height)
            context.fill(Path(roundedRect: box, cornerRadius: 4), with: .color(tint.opacity(0.1)))
            var wave = Path()
            for i in points.indices {
                let height = max(0.5, CGFloat(points[i] / peak) * middle)
                let x = start + length * (CGFloat(i) + 0.5) / CGFloat(points.count)
                wave.move(to: .init(x: x, y: middle - height))
                wave.addLine(to: .init(x: x, y: middle + height))
            }
            context.stroke(wave, with: .color(tint), lineWidth: max(1, length / CGFloat(points.count) * 0.76))
            let cursor = CGRect(x: size.width * progress, y: 0, width: 1.5, height: size.height)
            context.fill(Path(cursor), with: .color(Ink.text))
        }.background(Ink.well, in: RoundedRectangle(cornerRadius: 4))
    }
}
