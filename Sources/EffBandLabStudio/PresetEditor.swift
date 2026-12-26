import SwiftUI

struct PresetEditor: View {
    enum Mode: Identifiable {
        case save
        case rename(NamedPreset)
        case importFile(PresetTransfer)

        var id: String { title }
        var title: String {
            switch self {
            case .save: "Save new preset"
            case .rename: "Rename preset"
            case .importFile: "Import preset"
            }
        }
        var action: String {
            switch self {
            case .save: "Save"
            case .rename: "Rename"
            case .importFile: "Import"
            }
        }
        var original: NamedPreset? {
            if case .rename(let preset) = self { return preset }
            return nil
        }
    }

    let studio: Studio
    let mode: Mode
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var failure: String?
    @FocusState private var editing: Bool

    init(studio: Studio, mode: Mode) {
        self.studio = studio
        self.mode = mode
        let initial = switch mode {
        case .save: ""
        case .rename(let preset): preset.name
        case .importFile(let file): file.name
        }
        _name = State(initialValue: initial)
    }

    private var controls: Controls {
        switch mode {
        case .save: studio.controls
        case .rename(let preset): preset.controls
        case .importFile(let file): file.controls
        }
    }

    private var validation: String? {
        do {
            _ = try studio.presets.availableName(name, excluding: mode.original?.id, hasFX: controls.fx != nil)
            return nil
        } catch { return error.localizedDescription }
    }

    private var canSave: Bool {
        validation == nil && name.trimmingCharacters(in: NamedPreset.whitespace) != mode.original?.name
    }

    var body: some View {
        Group {
            #if os(macOS)
            form.frame(width: 420)
            #else
            ScrollView { form.frame(maxWidth: 490) }.scrollBounceBehavior(.basedOnSize)
                .presentationDetents([.medium, .large])
            #endif
        }
        .background(Ink.panel).foregroundStyle(Ink.text).tint(Ink.fire).preferredColorScheme(.dark)
        .onAppear { editing = true }
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 18) {
            VStack(alignment: .leading, spacing: 7) {
                Text(mode.title).font(.title2.bold())
                Text(controls.presetSummary).font(.subheadline).foregroundStyle(Ink.sub)
                Text(controls.presetToneSummary).font(.caption).foregroundStyle(Ink.sub)
            }.fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 7) {
                HStack {
                    Text("Preset name").eyebrow()
                    Spacer()
                    let length = name.trimmingCharacters(in: NamedPreset.whitespace).count
                    Text("\(length) / \(NamedPreset.nameLimit)").readout()
                        .foregroundStyle(length > NamedPreset.nameLimit ? Ink.fire : Ink.sub)
                }
                TextField("e.g. Late Night", text: $name)
                    .textFieldStyle(.plain).font(.body)
                    .padding(.horizontal, 12).padding(.vertical, 11)
                    .background(Ink.well, in: RoundedRectangle(cornerRadius: 9))
                    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(editing ? Ink.fire : Ink.line))
                    .focused($editing).accessibilityLabel("Preset name")
                    .onSubmit(commit).onChange(of: name) { _, _ in failure = nil }
                if let issue = failure ?? (name.isEmpty ? nil : validation) {
                    Text(issue).font(.caption).foregroundStyle(Ink.fire).fixedSize(horizontal: false, vertical: true)
                }
            }
            if case .importFile = mode {
                Text("Import adds a new preset. Recall it to apply these settings.")
                    .font(.caption).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Button("Cancel") { dismiss() }.buttonStyle(ActionButton()).keyboardShortcut(.cancelAction)
                Spacer(minLength: 4)
                Button(mode.action, action: commit).buttonStyle(ActionButton(primary: true))
                    .keyboardShortcut(.defaultAction).disabled(!canSave)
            }
        }.padding(22)
    }

    private func commit() {
        guard canSave else { return }
        do {
            switch mode {
            case .save: try studio.savePreset(name: name)
            case .rename(let preset): try studio.presets.rename(preset, to: name)
            case .importFile(let file): try studio.importPreset(name: name, settings: file.controls, apply: false)
            }
            dismiss()
        } catch { failure = error.localizedDescription }
    }
}
