import SwiftUI

struct LiveTools: View {
    let studio: Studio
    var compact = false

    var body: some View {
        HStack(spacing: 6) {
            let count = studio.arrangement.layers.count
            tool("Layers", symbol: "square.3.layers.3d", count: count > 1 ? count : nil,
                 tint: Color(rgb: 0xE4C17A)) { studio.showLayers = true }
                .accessibilityIdentifier("layers.open")
                .accessibilityValue("\(count) layers")
            ForEach(FXBus.allCases) { bus in
                let stages = studio.stages(on: bus)
                let active = stages.filter { !$0.bypass }.count
                tool(bus.rawValue + " FX", symbol: bus == .track ? "waveform" : "slider.horizontal.3",
                     count: stages.isEmpty ? nil : active, tint: bus == .track ? Ink.cool : Ink.fire) {
                    studio.rack = bus
                }
                .accessibilityIdentifier(bus == .track ? "fx.track" : "fx.master")
                .accessibilityValue("\(active) enabled, \(stages.count) total")
            }
            tool("Sampler", symbol: "pianokeys", count: nil, tint: Ink.mint) {
                studio.presentSampler()
            }.accessibilityIdentifier("sampler.open")
        }
    }

    private func tool(_ title: String, symbol: String, count: Int?, tint: Color,
                      action: @escaping () -> Void) -> some View {
        Button(action: action) {
            let layout = compact ? AnyLayout(VStackLayout(spacing: 4)) : AnyLayout(HStackLayout(spacing: 5))
            layout {
                if let count {
                    Text("\(count)").readout(11).foregroundStyle(Ink.background)
                        .frame(minWidth: 16, minHeight: 16).padding(.horizontal, 1)
                        .background(tint, in: Capsule())
                } else {
                    Image(systemName: symbol).foregroundStyle(tint)
                }
                Text(title).lineLimit(1).minimumScaleFactor(0.78)
            }
            .font(.system(size: 12, weight: .semibold))
            .padding(.horizontal, compact ? 3 : 8)
            .frame(maxWidth: compact ? .infinity : nil, minHeight: compact ? 52 : 34)
            .background(tint.opacity(0.09), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(tint.opacity(0.2)))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).tooltip(title)
    }
}

struct FXRackSheet: View {
    @Bindable var studio: Studio
    @State var bus: FXBus
    @State var expanded: Int?
    @State private var problem: String?
    @State private var adding = false
    @State private var choosingFile = false
    @State private var pendingImport: URL?
    @State private var link: BandLabImportSheet.Source?
    @State private var saving = false
    @State private var name = ""
    @Environment(\.dismiss) private var dismiss

    private var rows: [FXStage] { studio.stages(on: bus) }
    private var blocked: Bool { pendingImport != nil || studio.locked }
    private var tint: Color { bus == .track ? Ink.cool : Ink.fire }
    private var full: Bool { rows.count == FXBus.capacity }
    private var presets: [NamedPreset] { studio.presets.entries.filter { $0.controls.fx != nil } }

    var body: some View {
        VStack(spacing: 0) {
            header
            Rule()
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(bus == .track
                             ? "Track FX feed the master rack. They stay in place when you recall a master preset."
                             : "Master FX run after track inserts, before the final mastering profile and limiter.")
                            .font(.callout).foregroundStyle(Ink.sub)
                            .fixedSize(horizontal: false, vertical: true).padding(.bottom, 4)
                        if rows.isEmpty {
                            empty
                        } else {
                            ForEach(Array(rows.enumerated()), id: \.offset) { index, stage in
                                card(index, stage).id(index)
                            }
                            Label("Next · \(bus == .track ? "Master FX" : studio.controls.selection.name + " mastering")",
                                  systemImage: "arrow.down")
                                .font(.callout.weight(.medium)).foregroundStyle(Ink.sub).padding(.top, 6)
                        }
                    }.padding(16)
                }
                .scrollBounceBehavior(.basedOnSize)
                .onChange(of: expanded) { _, i in
                    if let i { withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo(i, anchor: .top) } }
                }
                .disabled(blocked)
            }
            .background(Ink.background)
            Rule()
            transport
        }
        .background(Ink.panel).foregroundStyle(Ink.text).tint(tint).preferredColorScheme(.dark)
        #if os(macOS)
        .frame(width: 570, height: 610)
        #else
        .presentationDetents([.large])
        #endif
        .onChange(of: bus) { _, _ in expanded = nil }
        .sheet(isPresented: $adding) { catalog }
        .sheet(item: $link) { source in
            BandLabImportSheet(studio: studio, source: source, destination: bus) { expanded = nil }
        }
        .fileImporter(isPresented: $choosingFile, allowedContentTypes: [.json]) { result in
            do { pendingImport = try result.get() } catch { report(error) }
        }
        .task(id: pendingImport) {
            guard let url = pendingImport else { return }
            do {
                let file = try await PresetTransfer.load(url)
                guard !Task.isCancelled, pendingImport == url else { return }
                pendingImport = nil
                switch file {
                case .native(let preset): change(.append(preset.controls.fx ?? []))
                case .bandLab(let json): link = .init(json: json)
                }
            } catch {
                guard !Task.isCancelled, pendingImport == url else { return }
                pendingImport = nil
                report(error)
            }
        }
        .alert("Save rack as preset", isPresented: $saving) {
            TextField("Preset name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                do {
                    var settings = studio.controls
                    settings.fx = rows
                    try studio.importPreset(name: name, settings: settings, apply: false)
                } catch { report(error) }
            }
        } message: {
            Text("Save this rack with the current mastering settings. Load just the effects into either rack from Import.")
        }
        .alert("Effects", isPresented: Binding(get: { problem != nil || studio.error != nil },
                                              set: { if !$0 { problem = nil; studio.error = nil } })) {
            Button("OK") { problem = nil; studio.error = nil }
        } message: { Text(problem ?? studio.error ?? "") }
    }

    private var header: some View {
        VStack(spacing: 12) {
            HStack {
                Text("Live effects").font(.title2.bold())
                Spacer()
                GuideButton(topic: .effects, iconOnly: true)
                Button(pendingImport == nil ? "Done" : "Cancel") {
                    if pendingImport != nil { pendingImport = nil } else { dismiss() }
                }.buttonStyle(ActionButton(compact: true)).keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("fx.done")
            }
            Picker("Effects rack", selection: $bus) {
                ForEach(FXBus.allCases) { b in
                    let count = studio.stages(on: b).count
                    Text("\(b.rawValue) FX · \(count)").tag(b)
                }
            }.pickerStyle(.segmented).labelsHidden().disabled(blocked)
            if bus == .track, studio.arrangement.layers.count > 1,
               let target = studio.arrangement.selected {
                Menu {
                    ForEach(Array(studio.arrangement.layers.enumerated()), id: \.element.id) { i, row in
                        Button {
                            expanded = nil
                            studio.selectLayer(row.id)
                        } label: {
                            Label("\(i + 1) · \(row.title)", systemImage: target.id == row.id ? "checkmark" : "waveform")
                        }
                    }
                } label: {
                    Label(target.title, systemImage: "square.3.layers.3d").lineLimit(1)
                }.disabled(blocked).accessibilityLabel("Insert target, \(target.title)")
            }
            HStack(spacing: 8) {
                Button { adding = true } label: { Label("Add effect", systemImage: "plus") }
                    .buttonStyle(ActionButton(primary: true, compact: true)).disabled(full)
                    .accessibilityIdentifier("fx.add")
                Menu {
                    Button { link = .init(json: nil) } label: { Label("BandLab link or JSON", systemImage: "link") }
                    Button { choosingFile = true } label: { Label("Preset file…", systemImage: "doc") }
                    if !presets.isEmpty {
                        Section("Saved effects") {
                            ForEach(presets) { preset in
                                Button(preset.name) {
                                    do {
                                        try studio.presets.checkCurrent(preset)
                                        change(.append(preset.controls.fx ?? []))
                                    } catch { report(error) }
                                }
                            }
                        }
                    }
                } label: {
                    Label("Import", systemImage: "square.and.arrow.down").font(.callout.weight(.medium))
                }.fixedSize().disabled(full)
                Spacer(minLength: 0)
                Menu {
                    let active = rows.contains { !$0.bypass }
                    Button(active ? "Bypass all" : "Enable all") { change(.allBypassed(active), keepOpen: true) }
                    Button("Save rack as preset…") { name = ""; saving = true }
                } label: {
                    Image(systemName: "ellipsis.circle").font(.title3).frame(minWidth: 30, minHeight: 34)
                }.fixedSize().disabled(rows.isEmpty).tooltip("Rack actions")
            }.disabled(blocked)
        }.padding(16)
    }

    private var empty: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Quick add").eyebrow().padding(.vertical, 6)
            ForEach(FXKind.all.filter { [2, 5, 8, 9].contains($0.id) }) { kind in
                addButton(kind)
            }
        }
    }

    private func addButton(_ kind: FXKind) -> some View {
        Button {
            adding = false
            change(.append([kind.defaults]))
        } label: {
            HStack(spacing: 10) {
                Image(systemName: kind.symbol).foregroundStyle(tint).frame(width: 22)
                Text(kind.name).font(.callout.weight(.semibold)).lineLimit(2)
                Spacer(minLength: 0)
                Image(systemName: "plus").foregroundStyle(Ink.sub).font(.caption.weight(.bold))
            }.padding(.horizontal, 12).frame(minHeight: 48)
                .background(Ink.raised, in: RoundedRectangle(cornerRadius: 10)).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier("fx.effect.\(kind.id)")
    }

    private var catalog: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Add to \(bus.rawValue)").font(.title2.bold())
                Spacer()
                Button("Cancel") { adding = false }.buttonStyle(ActionButton(compact: true)).keyboardShortcut(.cancelAction)
            }.padding(16)
            Rule()
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 192), spacing: 8)], spacing: 8) {
                    ForEach(FXKind.all) { addButton($0) }
                }.padding(16)
            }
        }
        .background(Ink.panel).foregroundStyle(Ink.text).preferredColorScheme(.dark)
        #if os(macOS)
        .frame(width: 504, height: 551)
        #endif
    }

    private var transport: some View {
        HStack(spacing: 10) {
            Button { studio.togglePlay() } label: {
                Image(systemName: studio.playing ? "pause.fill" : "play.fill")
                    .frame(width: 42, height: 42).background(Ink.fire, in: Circle()).foregroundStyle(Ink.background)
            }.buttonStyle(.plain).tooltip(studio.playing ? "Pause" : "Play")
                .keyboardShortcut(.space, modifiers: [])
                .disabled(!studio.playing && !studio.liveReady)
            Text(Display.time(studio.position, fraction: true)).readout()
            Spacer(minLength: 0)
            Picker("Listen to", selection: $studio.original) {
                Text(studio.comparison).tag(true)
                Text("Live").tag(false)
            }.pickerStyle(.segmented).labelsHidden().frame(maxWidth: 170)
        }.padding(.horizontal, 16).padding(.vertical, 12)
    }

    private func card(_ index: Int, _ stage: FXStage) -> some View {
        let open = expanded == index
        return VStack(spacing: 10) {
            HStack(spacing: 10) {
                Button { change(.bypass(index, !stage.bypass), keepOpen: true) } label: {
                    Image(systemName: "power").font(.body.weight(.semibold))
                        .foregroundStyle(stage.bypass ? Ink.sub : tint)
                        .frame(width: 40, height: 44)
                        .background(Ink.well, in: RoundedRectangle(cornerRadius: 9))
                }.buttonStyle(.plain).tooltip((stage.bypass ? "Enable " : "Bypass ") + stage.title)
                Button { expanded = open ? nil : index } label: {
                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("\(index + 1)  \(stage.title)").font(.headline).lineLimit(2)
                            Text(stage.bypass ? "Bypassed" : "Wet \(Display.percent(stage.values[10] * 100)) · Dry \(Display.percent(stage.values[11] * 100))")
                                .font(.caption).foregroundStyle(Ink.sub)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: open ? "chevron.up" : "chevron.down").font(.caption.bold())
                    }.frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain).foregroundStyle(stage.bypass ? Ink.sub : Ink.text)
            }
            if open, let kind = stage.kind {
                Rule()
                HStack(spacing: 10) {
                    action("Move up", "arrow.up") { change(.move(index, to: index - 1)) }.disabled(index == 0)
                    action("Move down", "arrow.down") { change(.move(index, to: index + 1)) }.disabled(index + 1 == rows.count)
                    Spacer(minLength: 0)
                    action("Duplicate", "plus.square.on.square") { change(.duplicate(index)) }.disabled(full)
                    action("Remove", "trash") { change(.remove(index)) }.foregroundStyle(Ink.fire)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 204), spacing: 22)], spacing: 10) {
                    ForEach(kind.parameters.indices, id: \.self) { i in
                        control(kind.parameters[i], index, stage, i + 1, kind)
                    }
                }
                Rule()
                HStack(spacing: 20) {
                    control(FXKind.blend[0], index, stage, 10, kind)
                    control(FXKind.blend[1], index, stage, 11, kind)
                }
            }
        }
        .padding(12)
        .background(Ink.panel, in: RoundedRectangle(cornerRadius: 13))
        .overlay(RoundedRectangle(cornerRadius: 13).strokeBorder(open ? tint.opacity(0.5) : Ink.border))
    }

    private func control(_ spec: FXParameter, _ index: Int, _ stage: FXStage,
                         _ slot: Int, _ kind: FXKind) -> some View {
        let raw = stage.values[slot]
        let update: (Double) -> Void = { value in
            guard rows.indices.contains(index), rows[index].kind?.id == kind.id else { return }
            change(.set(index, slot: slot, value: value), keepOpen: true)
        }
        return VStack(spacing: 3) {
            HStack(spacing: 5) {
                Text(spec.name).font(.callout.weight(.medium))
                Spacer(minLength: 0)
                if spec.choices.isEmpty {
                    Text(spec.display(raw)).readout(11).foregroundStyle(tint)
                }
            }.lineLimit(1).minimumScaleFactor(0.77)
            if spec.choices.isEmpty {
                Slider(value: Binding(get: { spec.position(raw) }, set: { update(spec.value(at: $0)) }))
                    .accessibilityLabel(spec.name).accessibilityValue(spec.display(raw))
                    .accessibilityAction(named: "Reset") { update(kind.defaults.values[slot]) }
            } else {
                Picker(spec.name, selection: Binding(get: { raw }, set: { update($0) })) {
                    ForEach(spec.choices.indices, id: \.self) { i in
                        Text(spec.choices[i]).tag(Double(i) + spec.range.lowerBound)
                    }
                }.labelsHidden().frame(maxWidth: .infinity, alignment: .leading)
            }
        }.contextMenu {
            Button("Reset \(spec.name)") { update(kind.defaults.values[slot]) }
            if let option = spec.zeroOption { Button(option) { update(0) } }
        }
    }

    private func action(_ label: String, _ symbol: String, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Image(systemName: symbol).frame(width: 42, height: 40)
                .background(Ink.raised, in: RoundedRectangle(cornerRadius: 9))
        }.buttonStyle(.plain).tooltip(label)
    }

    private func change(_ action: FXEdit, keepOpen: Bool = false) {
        do {
            let index = try studio.edit(action, on: bus)
            if !keepOpen { expanded = index }
        } catch { report(error) }
    }

    private func report(_ error: Error) {
        if (error as? CocoaError)?.code != .userCancelled { problem = error.localizedDescription }
    }
}
