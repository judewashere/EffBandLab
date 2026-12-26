import SwiftUI
import UniformTypeIdentifiers

extension Controls {
    var presetSummary: String {
        let gain = autoGain ? "Auto gain" : "Input " + Display.number(inputGain, signed: true) + " dB"
        let effects = fx.map { " · FX \(activeFX.count)/\($0.count)" } ?? ""
        return "\(selection.name) · \(Display.percent(intensity)) · \(gain) · \(Display.number(ceiling)) dBTP\(effects)"
    }

    var presetToneSummary: String {
        let tone = [low, mid, high].map { Display.number($0, signed: true) }.joined(separator: " / ")
        let bands = eqEnabled ? "EQ \(tone) dB" : "EQ off"
        return "\(bands) · Match \(Display.percent(matchAmount))"
    }
}

struct PresetBrowser: View {
    @Bindable var studio: Studio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var editor: PresetEditor.Mode?
    @State private var confirmation: Confirmation?
    @State private var expandedID: UUID?
    @State private var importing = false
    @State private var bandLab: BandLabImportSheet.Source?
    @State private var appliedBandLab = false
    @State private var pendingImport: URL?
    @State private var exporting = false
    @State private var document: PresetTransfer?
    @State private var problem: String?
    private var library: PresetLibrary { studio.presets }
    private var reading: Bool { pendingImport != nil }

    private struct Confirmation {
        let preset: NamedPreset
        let deleting: Bool
        var title: String { deleting ? "Delete preset?" : "Update preset?" }
        var message: String {
            deleting ? "“\(preset.name)” will be removed from this device. Your current settings won’t change."
                     : "Replace the settings and effects in “\(preset.name)” with the current settings?"
        }
    }

    var body: some View {
        GeometryReader { geometry in
            let compact = geometry.size.width < 430 || typeSize.isAccessibilitySize
            let margin: CGFloat = compact ? 16 : 22
            VStack(spacing: 0) {
                header(compact: compact).padding(.horizontal, margin).padding(.vertical, 12)
                Rule()
                let content = VStack(alignment: .leading, spacing: 18) {
                    current(compact: compact)
                    if let issue = library.issue {
                        Label(issue, systemImage: "exclamationmark.triangle").foregroundStyle(Ink.fire)
                    } else if library.entries.isEmpty {
                        empty
                    } else {
                        saved(compact: compact)
                    }
                }.padding(margin).frame(maxWidth: 610).frame(maxWidth: .infinity)
                ViewThatFits(in: .vertical) {
                    if library.entries.count <= 4 {
                        content.fixedSize(horizontal: false, vertical: true)
                    }
                    ScrollView { content }.scrollBounceBehavior(.basedOnSize)
                }.frame(maxHeight: .infinity, alignment: .top).disabled(reading || studio.locked)
            }
        }
        .background(Ink.panel).foregroundStyle(Ink.text).tint(Ink.fire).preferredColorScheme(.dark)
        .sheet(item: $editor) { mode in
            PresetEditor(studio: studio, mode: mode)
        }
        .sheet(item: $bandLab, onDismiss: {
            if appliedBandLab { appliedBandLab = false; dismiss() }
        }) { source in
            BandLabImportSheet(studio: studio, source: source) { appliedBandLab = true }
        }
        .alert(confirmation?.title ?? "", isPresented: Binding(
            get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }
        ), presenting: confirmation) { action in
            Button("Cancel", role: .cancel) {}
            Button(action.deleting ? "Delete" : "Update", role: action.deleting ? .destructive : nil) {
                perform {
                    if action.deleting { try library.remove(action.preset) }
                    else { try studio.updatePreset(action.preset) }
                }
            }
        } message: { action in Text(action.message) }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.json]) { result in
            do { pendingImport = try result.get() } catch { report(error) }
        }
        .task(id: pendingImport) {
            guard let url = pendingImport else { return }
            do {
                let file = try await PresetTransfer.load(url)
                guard !Task.isCancelled, pendingImport == url else { return }
                pendingImport = nil
                switch file {
                case let .native(preset): editor = .importFile(preset)
                case let .bandLab(json): bandLab = .init(json: json)
                }
            } catch {
                guard !Task.isCancelled, pendingImport == url else { return }
                pendingImport = nil
                report(error)
            }
        }
        .fileExporter(isPresented: $exporting, document: document, contentTypes: [.json],
                      defaultFilename: document?.suggestedName ?? "Preset.effbandlab.json") { result in
            document = nil
            if case .failure(let error) = result { report(error) }
        } onCancellation: { document = nil }
        .alert("My presets", isPresented: Binding(
            get: { problem != nil }, set: { if !$0 { problem = nil } }
        )) { Button("OK") { problem = nil } } message: { Text(problem ?? "") }
    }

    private func header(compact: Bool) -> some View {
        VStack(spacing: 8) {
            HStack(spacing: 14) {
                Text("My presets").font(.title2.bold()).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if !compact { importButtons }
                GuideButton(topic: .presets, iconOnly: true)
                Button(reading ? "Cancel" : "Done") {
                    if reading { pendingImport = nil } else { dismiss() }
                }.buttonStyle(ActionButton(compact: true)).keyboardShortcut(.cancelAction)
            }
            if compact {
                HStack(spacing: 18) {
                    importButtons
                    Spacer(minLength: 0)
                }
            }
        }
    }

    private var importButtons: some View {
        Group {
            Button { bandLab = .init(json: nil) } label: {
                Label("BandLab", systemImage: "link")
                    .font(.callout.weight(.semibold)).foregroundStyle(Ink.fire)
                    .frame(minHeight: 44).contentShape(Rectangle())
            }.tooltip("Import from BandLab")
            Button { importing = true } label: {
                if reading { ProgressView().controlSize(.small) }
                else {
                    Label("Import JSON", systemImage: "square.and.arrow.down").font(.callout.weight(.medium))
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
            }
            .foregroundStyle(Ink.sub).tooltip("Import preset from JSON")
        }
        .buttonStyle(.plain)
        .disabled(reading || library.issue != nil || studio.locked)
    }

    private func current(compact: Bool) -> some View {
        let selected = studio.selectedPreset
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Current settings").eyebrow()
                        if studio.presetModified {
                            Text("Modified").font(.caption.weight(.semibold)).foregroundStyle(Ink.fire)
                        }
                    }
                    if let selected {
                        Text(selected.name).font(.headline).lineLimit(2)
                    }
                    Text(studio.controls.presetSummary).font(.body.weight(.medium))
                    Text(studio.controls.presetToneSummary).font(.subheadline).foregroundStyle(Ink.sub)
                }.fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if !compact { PresetCurve(controls: studio.controls).frame(width: 83, height: 42) }
            }
            if let stages = studio.controls.fx {
                HStack(spacing: 10) {
                    EffectsMenu(studio: studio, stages: stages)
                    Text(stages.map(\.title).joined(separator: " → "))
                        .font(.caption).foregroundStyle(Ink.sub).lineLimit(2)
                }
            }
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading))
                                                       : AnyLayout(HStackLayout(spacing: 8))
            layout {
                Button { editor = .save } label: { Label("Save as new", systemImage: "plus") }
                    .buttonStyle(ActionButton(primary: true, compact: true))
                    .disabled(library.issue != nil || studio.locked)
                if let selected, studio.presetModified {
                    Button("Update…") { confirmation = Confirmation(preset: selected, deleting: false) }
                        .buttonStyle(ActionButton(compact: true)).disabled(studio.locked)
                        .accessibilityLabel("Update \(selected.name) with current settings")
                }
            }
        }
        .padding(15).background(Ink.well, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Ink.border))
    }

    private var empty: some View {
        VStack(spacing: 12) {
            Image(systemName: "bookmark").font(.system(size: 25, weight: .medium))
                .foregroundStyle(Ink.fire).frame(width: 56, height: 56)
                .background(Ink.fire.opacity(0.10), in: Circle()).accessibilityHidden(true)
            Text("No saved presets yet").font(.headline)
            Text("Save your settings, paste a BandLab link or import a preset file.")
                .font(.subheadline).foregroundStyle(Ink.sub).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: 310)
        }.frame(maxWidth: .infinity).padding(.vertical, 26)
    }

    private func saved(compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Saved on this device").eyebrow()
                Spacer()
                Text("\(library.entries.count)").readout().foregroundStyle(Ink.sub)
            }
            LazyVStack(spacing: 8) {
                ForEach(library.entries) { preset in
                    row(preset, compact: compact)
                }
            }
            Text("Recall changes effects and mastering settings. The current track and reference stay loaded.")
                .foregroundStyle(Ink.sub).font(.caption).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func row(_ preset: NamedPreset, compact: Bool) -> some View {
        let active = studio.selectedPresetID == preset.id && !studio.presetModified
        let expanded = expandedID == preset.id
        return VStack(spacing: 0) {
            HStack(spacing: 2) {
                recallButton(preset, compact: compact, active: active)
                Button { expandedID = expanded ? nil : preset.id } label: {
                    Image(systemName: expanded ? "chevron.up" : "ellipsis")
                        .font(.headline).foregroundStyle(expanded ? Ink.fire : Ink.sub)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.buttonStyle(.plain)
                    .tooltip("More actions for \(preset.name)")
                    .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            }.padding(.trailing, 3)
            if expanded {
                Rule().padding(.horizontal, 12)
                actions(preset, compact: compact)
            }
        }
        .background(active ? Ink.fire.opacity(0.08) : Ink.raised, in: RoundedRectangle(cornerRadius: 11))
        .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(active ? Ink.fire.opacity(0.5) : Ink.border))
    }

    private func recallButton(_ preset: NamedPreset, compact: Bool, active: Bool) -> some View {
        Button {
            perform { try studio.recallPreset(preset); dismiss() }
        } label: {
            HStack(spacing: 12) {
                if !compact { PresetCurve(controls: preset.controls).frame(width: 48, height: 30) }
                VStack(alignment: .leading, spacing: 4) {
                    Text(preset.name).font(.headline).foregroundStyle(active ? Ink.fire : Ink.text)
                    Text(preset.controls.presetSummary).font(.subheadline).foregroundStyle(Ink.sub)
                }.fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if active {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Ink.fire)
                } else if !compact {
                    Text("Recall").font(.caption.bold()).foregroundStyle(Ink.sub)
                }
            }.padding(.leading, 13).padding(.vertical, 11).frame(minHeight: 56).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(studio.locked)
        .accessibilityLabel("Recall \(preset.name)")
        .accessibilityValue(preset.controls.presetSummary + ". " + preset.controls.presetToneSummary)
        .accessibilityAddTraits(active ? .isSelected : [])
        .help("Recall \(preset.name)\n\(preset.controls.presetToneSummary)")
    }

    private func actions(_ preset: NamedPreset, compact: Bool) -> some View {
        let count = typeSize.isAccessibilitySize ? 1 : compact ? 2 : 4
        let columns = Array(repeating: GridItem(.flexible(), spacing: 4), count: count)
        return LazyVGrid(columns: columns, spacing: 2) {
            action("Rename", "pencil") { editor = .rename(preset) }
            action("Update", "arrow.triangle.2.circlepath") {
                confirmation = Confirmation(preset: preset, deleting: false)
            }
            .disabled(preset.controls == studio.controls || studio.locked)
            .accessibilityHint("Replace this preset with the current settings")
            action("Export", "square.and.arrow.up") {
                perform { document = try PresetTransfer(preset); exporting = true }
            }.tooltip("Export \(preset.name) as JSON")
            action("Delete", "trash") {
                confirmation = Confirmation(preset: preset, deleting: true)
            }.foregroundStyle(Ink.fire)
        }.padding(5)
    }

    private func action(_ title: String, _ icon: String, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Label(title, systemImage: icon).font(.callout.weight(.medium))
                .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    private func perform(_ action: () throws -> Void) {
        do { try action() } catch { report(error) }
    }

    private func report(_ error: Error) {
        if error is CancellationError || (error as? CocoaError)?.code == .userCancelled { return }
        problem = error.localizedDescription
    }
}

/// A consistent 48 kHz overview of the profile and manual EQ, independent
/// of the current audio, reference and automatic gain.
private struct PresetCurve: View {
    let controls: Controls
    var body: some View {
        let values = ToneCurve.values(controls.settings, rate: 48_000, count: 48)
        Canvas { context, size in
            let span = max(4, values.map(abs).max() ?? 0)
            var line = Path()
            for (index, db) in values.enumerated() {
                let x = size.width * CGFloat(index) / CGFloat(values.count - 1)
                let y = size.height * CGFloat(0.5 - db * 0.42 / span)
                if index == 0 { line.move(to: CGPoint(x: x, y: y)) }
                else { line.addLine(to: CGPoint(x: x, y: y)) }
            }
            context.stroke(line, with: .color(Ink.fire), style: .init(lineWidth: 1.8, lineCap: .round))
            line.addLine(to: .init(x: size.width, y: size.height))
            line.addLine(to: .init(x: 0, y: size.height))
            line.closeSubpath()
            context.fill(line, with: .linearGradient(.init(colors: [Ink.fire.opacity(0.38), .clear]),
                                                      startPoint: .zero, endPoint: .init(x: 0, y: size.height)))
        }.accessibilityHidden(true)
    }
}
