import SwiftUI
import UniformTypeIdentifiers

struct StemImportButton: View {
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: "square.and.arrow.down.on.square")
                Text("Import BandLab tracks").lineLimit(1).minimumScaleFactor(0.85)
                Image(systemName: "chevron.right").font(.caption2.bold())
            }.font(.system(size: 13, weight: .semibold)).foregroundStyle(Ink.mint)
                .padding(.horizontal, 14).frame(minHeight: 34)
                .background(Ink.mint.opacity(0.09), in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Ink.mint.opacity(0.18)))
                #if os(iOS)
                .frame(minHeight: 44)
                #endif
                .contentShape(Rectangle())
        }.buttonStyle(.plain).help("Bring in a stems ZIP or several audio files")
    }
}

struct StemImportSheet: View {
    let studio: Studio
    @Bindable var session: StemImport
    @State private var picking = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Text("Import BandLab tracks").font(.title2.bold()).lineLimit(2).minimumScaleFactor(0.8)
                Spacer(minLength: 0)
                if !session.busy { GuideButton(topic: .bandLabProject, iconOnly: true) }
                Button(session.busy ? "Stop" : "Cancel") {
                    if session.busy { session.cancel() }
                    else { dismiss() }
                }.buttonStyle(ActionButton(compact: true)).keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("stems.cancel")
            }.padding(16).background(Ink.panel)
            Rule()
            if let status = session.operation {
                Spacer()
                VStack(spacing: 14) {
                    Text(status).font(.headline)
                    if let value = session.fraction { ProgressView(value: value) }
                    else { ProgressView() }
                    Text("Your mix stays in place until all selected files are ready.")
                        .font(.callout).foregroundStyle(Ink.sub).multilineTextAlignment(.center)
                }.padding(20).frame(maxWidth: 380)
                Spacer()
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        if let error = session.error {
                            Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Ink.fire)
                                .font(.callout).fixedSize(horizontal: false, vertical: true)
                        }
                        if let catalog = session.catalog { selection(catalog) }
                        else { introduction }
                    }.padding(18).frame(maxWidth: 600, alignment: .leading).frame(maxWidth: .infinity)
                }.scrollBounceBehavior(.basedOnSize)
                Rule()
                actions.padding(16).background(Ink.panel)
            }
        }
        .interactiveDismissDisabled(session.busy)
        #if os(macOS)
        .frame(width: 542, height: 610)
        #endif
        .background(Ink.background.ignoresSafeArea())
        .foregroundStyle(Ink.text).tint(Ink.mint).preferredColorScheme(.dark)
        .fileImporter(isPresented: $picking, allowedContentTypes: [.zip, .audio] + ExportDocument.readableContentTypes,
                      allowsMultipleSelection: true) { result in
            do { session.choose(try result.get()) }
            catch { session.report(error) }
        }
    }

    private var introduction: some View {
        VStack(alignment: .leading, spacing: 18) {
            VStack(alignment: .leading, spacing: 10) {
                Image(systemName: "waveform.badge.plus").font(.title).foregroundStyle(Ink.mint)
                Text("One ZIP or several audio files").font(.title3.bold())
                Text("Choose exported tracks from Files or the Finder. Each becomes a separate layer starting at zero. Keep leading silence so the parts stay in sync.")
                    .foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
                Text("\(session.capacity) of \(Arrangement.limit) layers available").font(.subheadline.bold()).foregroundStyle(Ink.mint)
            }.frame(maxWidth: .infinity, alignment: .leading).padding(16).panel()
            Text("Get tracks from BandLab").eyebrow()
            instruction("On the web", "In Library, find the song and open ⋯. Choose Download Stems and WAV. You can select the downloaded ZIP directly.")
            instruction("On your phone", "In Studio, open Mix View. Use ⋯ on each track to export WAV or M4A audio. Save the files together and select them in one go.")
            Label("Convert MIDI instruments to audio first. Song links and automation history cannot be imported. For one mixdown, choose Open audio.", systemImage: "info.circle")
                .font(.callout).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func instruction(_ title: String, _ body: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).font(.headline)
            Text(body).font(.callout).foregroundStyle(Ink.sub)
        }.fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func selection(_ catalog: StemCatalog) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(catalog.title ?? "Selected files").font(.title3.bold()).lineLimit(2).truncationMode(.middle)
            Text("\(catalog.parts.count) tracks found · \(session.capacity) free layers")
                .font(.callout).foregroundStyle(Ink.sub)
            Text("All selected audio starts at frame zero. The original files stay untouched.")
                .font(.callout).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
            if let archive = catalog.reader, archive.skippedAudio > 0 {
                let count = archive.skippedAudio
                Label("Skipped \(count) unavailable audio \(count == 1 ? "file" : "files"). Empty, encrypted, unsupported or oversized files can’t be added. Extract those parts separately or export again as WAV.",
                      systemImage: "exclamationmark.triangle")
                    .font(.callout).foregroundStyle(Ink.fire).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("stems.skipped")
            }
            if session.original.hasSolo {
                Label("Solo is active. Turn it off in Layers to hear the new tracks.", systemImage: "speaker.slash")
                    .font(.callout).foregroundStyle(Ink.fire)
            }
            if catalog.parts.count > session.capacity {
                Text("Uncheck a track to make room for another, or combine related tracks into fewer stems before exporting.")
                    .font(.callout).foregroundStyle(Ink.fire)
            }
            if catalog.parts.contains(where: { $0.processed != nil }) {
                Text("Dry and processed versions are paired. Choose one per track to avoid doubling the sound.")
                    .font(.callout).foregroundStyle(Ink.cool)
            }
        }
        HStack(spacing: 16) {
            Text("Tracks").eyebrow()
            Spacer()
            Button(catalog.parts.count > session.capacity ? "First \(session.capacity)" : "All") { session.selectDefault() }
                .accessibilityIdentifier("stems.first")
            Button("None") { session.deselectAll() }.accessibilityIdentifier("stems.clear")
        }.buttonStyle(.plain).font(.subheadline.bold()).foregroundStyle(Ink.mint)
        LazyVStack(spacing: 8) {
            ForEach(catalog.parts) { part in
                let chosen = session.selected.contains(part.id)
                let source = part.file(processed: session.processed.contains(part.id))
                VStack(alignment: .leading, spacing: 10) {
                    Button { session.toggle(part.id) } label: {
                        HStack(spacing: 10) {
                            Image(systemName: chosen ? "checkmark.circle.fill" : "circle").font(.title3)
                                .foregroundStyle(chosen ? Ink.mint : Ink.sub)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(part.title).font(.headline).lineLimit(2).truncationMode(.middle)
                                Text(source.path).font(.caption).lineLimit(2).truncationMode(.middle).foregroundStyle(Ink.sub)
                            }
                            Spacer(minLength: 3)
                            if let bytes = source.size {
                                Text(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file))
                                    .font(.caption).foregroundStyle(Ink.sub).fixedSize()
                            }
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityIdentifier("stems.part.\(part.id)")
                        .accessibilityAddTraits(chosen ? .isSelected : [])
                        .disabled(!chosen && session.selected.count >= session.capacity)
                    if part.processed != nil {
                        Picker("Version", selection: Binding(get: { session.processed.contains(part.id) },
                                                             set: { session.useProcessed($0, for: part.id) })) {
                            Text("Dry").tag(false)
                            Text("Processed").tag(true)
                        }.pickerStyle(.segmented).labelsHidden().disabled(!chosen)
                    }
                }.padding(12).panel()
            }
        }
    }

    @ViewBuilder private var actions: some View {
        if session.catalog == nil {
            Button { picking = true } label: {
                Label("Choose files or ZIP", systemImage: "folder").frame(maxWidth: .infinity)
            }.buttonStyle(ActionButton(primary: true)).accessibilityIdentifier("stems.choose")
        } else {
            HStack(spacing: 7) {
                Button("Choose again") { picking = true }.buttonStyle(ActionButton(compact: true))
                    .accessibilityIdentifier("stems.choose")
                Spacer(minLength: 0)
                Button("Import \(session.selected.count) \(session.selected.count == 1 ? "track" : "tracks")") {
                    session.commit(in: studio)
                }.buttonStyle(ActionButton(primary: true, compact: true)).disabled(!session.canCommit)
                    .accessibilityIdentifier("stems.commit")
            }
        }
    }
}
