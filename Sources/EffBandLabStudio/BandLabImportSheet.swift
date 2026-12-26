import SwiftUI

struct BandLabImportSheet: View {
    struct Source: Identifiable {
        let id = UUID()
        let json: String?
    }

    let studio: Studio
    let source: Source
    var destination: FXBus? = nil
    let onApply: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var input = ""
    @State private var tempo = "120"
    @State private var name = ""
    @State private var cachedJSON: String?
    @State private var converted: BandLabImport.Conversion?
    @State private var failure: String?
    @State private var request: UUID?
    @FocusState private var focused: Field?
    private enum Field { case input, tempo, name }

    private var busy: Bool { request != nil }
    private var local: String? { source.json ?? cachedJSON }
    private var bpm: Double? {
        let text = tempo.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        guard let value = Double(text), (20...300).contains(value) else { return nil }
        return value
    }
    private var issue: String? {
        if let failure { return failure }
        guard let converted else {
            return bpm == nil ? "Use a tempo from 20 to 300 BPM." : nil
        }
        if let destination {
            guard let rows = converted.controls.fx, !rows.isEmpty else {
                return "This preset has no inserts. Use My presets to apply mastering settings."
            }
            let free = FXBus.capacity - studio.stages(on: destination).count
            return rows.count > free ? "This preset needs \(rows.count) slots. Only \(free) are free." : nil
        }
        do {
            _ = try studio.presets.availableName(name, hasFX: converted.controls.fx != nil)
            return nil
        } catch { return error.localizedDescription }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(converted == nil ? "Import from BandLab" : "Review preset")
                    .font(.title2.bold()).fixedSize(horizontal: false, vertical: true)
                Spacer()
                Button("Cancel") { request = nil; dismiss() }
                    .buttonStyle(ActionButton(compact: true)).keyboardShortcut(.cancelAction)
            }.padding(18)
            Rule()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let converted {
                        review(converted)
                    } else {
                        entry.disabled(busy)
                        errorLabel
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading).padding(20)
            }.scrollBounceBehavior(.basedOnSize)
            Rule()
            HStack(spacing: 10) {
                if converted != nil {
                    Button("Back") { converted = nil; failure = nil; focused = .tempo }
                        .buttonStyle(ActionButton(compact: true))
                }
                if busy { ProgressView().controlSize(.small) }
                Spacer(minLength: 0)
                if let converted {
                    if let destination {
                        Button("Add to \(destination.rawValue)") { save(converted, apply: true) }
                            .disabled(issue != nil || busy || studio.locked)
                            .keyboardShortcut(.defaultAction)
                    } else {
                        Button("Save") { save(converted, apply: false) }
                            .buttonStyle(ActionButton(compact: true))
                            .disabled(issue != nil || busy || studio.locked)
                            .keyboardShortcut(.defaultAction)
                        Button("Save & apply") { save(converted, apply: true) }
                            .disabled(issue != nil || busy || studio.locked)
                    }
                } else {
                    Button(busy ? "Reading preset…" : "Review preset") { start() }
                        .disabled(busy || bpm == nil || (local == nil && input.isEmpty))
                        .keyboardShortcut(.defaultAction)
                }
            }
            .buttonStyle(ActionButton(primary: true)).padding(18)
        }
        .background(Ink.panel).foregroundStyle(Ink.text).tint(Ink.fire).preferredColorScheme(.dark)
        #if os(macOS)
        .frame(width: 490, height: 510)
        #else
        .presentationDetents([.large])
        #endif
        .onAppear {
            if source.json != nil { start() } else { focused = .input }
        }
        .task(id: request) {
            guard let id = request, let bpm else { return }
            do {
                let result = try await BandLabImport.review(input: input, localJSON: local, tempo: bpm)
                guard !Task.isCancelled, request == id else { return }
                cachedJSON = result.json
                if name.isEmpty { name = result.conversion.name }
                converted = result.conversion
            } catch {
                guard !Task.isCancelled, request == id else { return }
                failure = error.localizedDescription
            }
            request = nil
        }
    }

    @ViewBuilder private var errorLabel: some View {
        if let issue {
            Label(issue, systemImage: "exclamationmark.circle")
                .font(.callout).foregroundStyle(Ink.fire)
        }
    }

    @ViewBuilder private var entry: some View {
        if source.json == nil {
            Text("In BandLab, choose FX → My Presets → Share → Copy Link. Paste the link or the preset’s JSON here.")
                .font(.body)
            TextEditor(text: $input)
                .font(.system(.body, design: .monospaced))
                .focused($focused, equals: .input)
                .scrollContentBackground(.hidden)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
                #endif
                .frame(height: 110)
                .padding(8).background(Ink.well, in: RoundedRectangle(cornerRadius: 9))
                .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(focused == .input ? Ink.fire : Ink.line))
                .accessibilityLabel("BandLab preset link or JSON")
                .onChange(of: input) {
                    cachedJSON = nil
                    failure = nil
                    name = ""
                }
        } else {
            Label("BandLab JSON file", systemImage: "doc.text").font(.headline)
        }
        HStack {
            Text("Tempo").font(.headline)
            Spacer()
            TextField("120", text: $tempo)
                .textFieldStyle(.plain).multilineTextAlignment(.trailing)
                .focused($focused, equals: .tempo)
                #if os(iOS)
                .keyboardType(.decimalPad)
                #endif
                .frame(width: 64).padding(10)
                .background(Ink.well, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityLabel("Tempo in beats per minute")
                .onChange(of: tempo) { failure = nil }
            Text("BPM").readout().foregroundStyle(Ink.sub)
        }
        Text("Use your track’s tempo for beat-synced effects. The converted preset stores these timings.")
            .font(.callout).foregroundStyle(Ink.sub)
        if source.json == nil {
            Text("Reviewing a link requests the public preset from BandLab. Audio and pasted JSON stay on your device.")
                .font(.caption).foregroundStyle(Ink.sub)
        }
    }

    @ViewBuilder private func review(_ preset: BandLabImport.Conversion) -> some View {
        if destination != nil {
            Text(preset.name).font(.headline)
        } else {
            HStack {
                Text("Preset name").eyebrow()
                Spacer()
                Text("\(name.trimmingCharacters(in: NamedPreset.whitespace).count) / \(NamedPreset.nameLimit)")
                    .readout().foregroundStyle(Ink.sub)
            }
            TextField("Preset name", text: $name).textFieldStyle(.plain)
                .focused($focused, equals: .name)
                .padding(11).background(Ink.well, in: RoundedRectangle(cornerRadius: 9))
                .onChange(of: name) { failure = nil }
                .onSubmit { save(preset, apply: false) }
        }
        errorLabel
        VStack(alignment: .leading, spacing: 7) {
            Text(preset.controls.presetSummary).font(.headline)
            if let stages = preset.controls.fx {
                Text(stages.map { $0.title + ($0.bypass ? " (off)" : "") }.joined(separator: " → "))
                    .font(.callout).foregroundStyle(Ink.sub)
            }
        }
        ForEach(preset.notes.indices, id: \.self) { index in
            let skipped = preset.notes[index].hasPrefix("Skipped")
            Label(preset.notes[index], systemImage: skipped ? "exclamationmark.triangle" : "info.circle")
                .font(.callout).foregroundStyle(skipped ? Ink.fire : Ink.sub)
        }
        if let destination {
            Text("Adds these effects to the end of the \(destination.rawValue) rack. Your mastering settings and saved presets stay unchanged.").font(.callout)
        } else {
            Text("Save keeps your current settings. Save & apply loads the new preset in this window.").font(.callout)
        }
    }

    private func start() {
        guard !busy, bpm != nil else { return }
        failure = nil
        focused = nil
        request = UUID()
    }

    private func save(_ preset: BandLabImport.Conversion, apply: Bool) {
        guard issue == nil, !busy, !studio.locked else { return }
        do {
            if let destination {
                try studio.edit(.append(preset.controls.fx ?? []), on: destination)
            } else {
                try studio.importPreset(name: name, settings: preset.controls, apply: apply)
            }
            if apply { onApply() }
            dismiss()
        } catch { failure = error.localizedDescription }
    }
}
