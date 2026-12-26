import SwiftUI

struct BackupSheet: View {
    let studio: Studio
    @Bindable var session: BackupSession
    @Environment(\.dismiss) private var dismiss
    @State private var choosing = false
    @State private var replacing = false
    @State private var clearing = false
    @State private var rotating = false

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(session.preview == nil ? "Project backups" : "Review backup")
                    .font(.title2.bold()).lineLimit(1).minimumScaleFactor(0.8)
                Spacer(minLength: 8)
                GuideButton(topic: .backups, iconOnly: true)
                Button("Done") { dismiss() }.buttonStyle(ActionButton(compact: true))
                    .accessibilityIdentifier("backup.done").keyboardShortcut(.cancelAction)
            }.padding(16).background(Ink.panel)
            Rule()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let project = session.preview { review(project) }
                    else {
                        if let note = session.note {
                            Label(note, systemImage: "checkmark.circle.fill").font(.callout)
                                .foregroundStyle(Ink.mint).accessibilityIdentifier("backup.success")
                        }
                        portable
                        local
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(16)
            }.scrollBounceBehavior(.basedOnSize)
        }
        .disabled(session.busy)
        .overlay {
            if let status = session.operation {
                ZStack {
                    Color.black.opacity(0.58).ignoresSafeArea()
                    VStack(spacing: 14) {
                        ProgressView()
                        Text(status).font(.headline)
                        Button("Cancel") { session.cancel() }.buttonStyle(ActionButton(compact: true))
                    }.padding(28).panel()
                }
            }
        }
        .background(Ink.background).foregroundStyle(Ink.text).tint(Ink.mint).preferredColorScheme(.dark)
        #if os(macOS)
        .frame(width: 518, height: 670)
        #else
        .presentationDetents([.large])
        #endif
        .interactiveDismissDisabled(session.busy)
        .fileImporter(isPresented: $choosing, allowedContentTypes: [ProjectFile.type]) {
            do { session.open(try $0.get()) } catch { session.report(error) }
        }
        .fileExporter(isPresented: $session.saving, item: session.export, contentTypes: [ProjectFile.type],
                      defaultFilename: session.export?.name) { result in
            session.exported(result)
        } onCancellation: { session.exported(nil) }
        .confirmationDialog("Replace this project?", isPresented: $replacing, titleVisibility: .visible) {
            Button("Replace current project", role: .destructive) { session.restore(in: studio) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This replaces the open audio, mix and undo history. Save a separate backup first if you want to keep them.")
        }
        .confirmationDialog("Clear snapshots on this device?", isPresented: $clearing, titleVisibility: .visible) {
            Button("Clear local snapshots", role: .destructive) { session.clear() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This permanently removes all local snapshots. The open project and files you saved separately will stay unchanged.")
        }
        .confirmationDialog("Replace the oldest snapshot?", isPresented: $rotating, titleVisibility: .visible) {
            Button("Save new snapshot", role: .destructive) { session.snapshot() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The latest snapshot will stay available as Previous. Save to Files instead to keep both local copies.")
        }
        .alert("Project backups", isPresented: Binding(get: { session.error != nil }, set: { if !$0 { session.error = nil } })) {
            Button("OK") { session.error = nil }
        } message: { Text(session.error ?? "") }
    }

    private func detail(_ text: String) -> some View {
        Text(text).font(.callout).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
    }

    private func summary(_ project: ProjectBackup) -> some View {
        let state = project.arrangement
        let size = ByteCountFormatter.string(fromByteCount: project.estimatedBytes, countStyle: .file)
        return HStack(spacing: 12) {
            Image(systemName: "waveform").font(.title3).frame(width: 42, height: 42)
                .foregroundStyle(Ink.mint).background(Ink.mint.opacity(0.1), in: RoundedRectangle(cornerRadius: 11))
            VStack(alignment: .leading, spacing: 4) {
                Text(project.name).font(.headline).lineLimit(1).truncationMode(.middle)
                let count = state.layers.count
                let duration = Double(state.frames) / state.rate
                let span = duration < 1 ? "\(max(1, Int((duration * 1000).rounded()))) ms" : Display.time(duration, fraction: true)
                Text("\(count) \(count == 1 ? "layer" : "layers") · \(span) · ~\(size)").readout(11)
                    .lineLimit(1).minimumScaleFactor(0.8).foregroundStyle(Ink.sub)
            }
            Spacer(minLength: 0)
        }
    }

    private var portable: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Project file · .eblproj").eyebrow()
            if let project = session.current {
                summary(project)
                detail("Includes layer audio, recordings, mix settings and any reference track. Web trims keep the full source. Apply edits first. Undo history isn’t saved.")
                Button { session.saveFile() } label: {
                    Label("Save project backup", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
                }.buttonStyle(ActionButton(primary: true)).accessibilityIdentifier("backup.save")
            } else {
                detail("Open a backup from Files to restore your audio, layers, effects and mastering settings.")
            }
            Button { choosing = true } label: {
                Label("Restore project from Files", systemImage: "folder").frame(maxWidth: .infinity)
            }.buttonStyle(ActionButton(primary: session.current == nil)).accessibilityIdentifier("backup.restore")
            detail("Keep a copy outside this device so you can recover your music if the device is lost.")
        }.padding(16).panel()
    }

    private var local: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("On this device").eyebrow()
                Spacer()
                if !session.snapshots.isEmpty {
                    Button("Clear…") { clearing = true }
                        .buttonStyle(.plain).foregroundStyle(Ink.fire).font(.callout.weight(.medium))
                        .accessibilityLabel("Clear snapshots").accessibilityIdentifier("backup.clear")
                }
            }
            detail("Save a snapshot whenever you want a restore point. The latest two are shared across projects on this device.")
            if session.current != nil {
                Button {
                    if session.snapshots.count == 2 { rotating = true }
                    else { session.snapshot() }
                } label: {
                    Label("Save snapshot", systemImage: "clock.arrow.circlepath").frame(maxWidth: .infinity)
                }.buttonStyle(ActionButton()).accessibilityIdentifier("backup.snapshot")
            }
            if session.snapshots.isEmpty {
                if session.current == nil { detail("No local snapshots yet.") }
            } else {
                ForEach(Array(session.snapshots.enumerated()), id: \.element.id) { i, snapshot in
                    snapshotButton(snapshot, current: i == 0)
                }
            }
        }.padding(16).panel()
    }

    private func snapshotButton(_ snapshot: LocalSnapshot, current: Bool) -> some View {
        Button { session.open(snapshot) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(current ? "Latest snapshot" : "Previous snapshot").font(.callout.weight(.semibold))
                    Text(snapshot.date.formatted(date: .abbreviated, time: .shortened))
                        .font(.caption).foregroundStyle(Ink.sub)
                }
                Spacer(minLength: 4)
                Text(ByteCountFormatter.string(fromByteCount: snapshot.bytes, countStyle: .file))
                    .readout(10).foregroundStyle(Ink.sub)
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(Ink.mint)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier(current ? "backup.current" : "backup.previous")
    }

    private func review(_ project: ProjectBackup) -> some View {
        VStack(alignment: .leading, spacing: 13) {
            summary(project)
            Rule()
            let settings = project.controls
            Text("\(settings.selection.name) · \(Display.percent(settings.intensity)) · \(Display.rate(project.arrangement.rate))")
                .font(.callout.weight(.semibold))
            if project.tempo != TempoGrid().settings {
                let grid = project.tempo
                Label("\(grid.bpm) BPM · \(grid.beats) beats per bar · \(grid.countIn) count-in bars", systemImage: "metronome")
                    .font(.callout).foregroundStyle(Ink.mint)
            }
            ForEach(Array(project.arrangement.layers.enumerated()), id: \.element.id) { i, row in
                HStack {
                    Text("\(i + 1)").readout().foregroundStyle(Ink.mint)
                    Text(row.title).font(.callout).lineLimit(1).truncationMode(.middle)
                    Spacer()
                    Text("\(row.inserts.count) FX").readout(11).foregroundStyle(Ink.sub)
                }
            }
            if let ref = project.reference {
                Label(ref.title, systemImage: "link").font(.callout).lineLimit(1).foregroundStyle(Ink.cool)
            }
            if project.boundedPlayback {
                Label("This file contains unusually loud samples. Playback limits them to ±64. Unedited sources keep their original values in backups.",
                      systemImage: "exclamationmark.triangle")
                    .font(.callout).foregroundStyle(Ink.fire).fixedSize(horizontal: false, vertical: true)
            }
            Rule()
            if session.current != nil {
                detail("Restoring replaces your current audio, settings and undo history. Go back to save a copy first.")
            } else {
                detail("The backup and its audio passed validation. Restoring keeps the backup file unchanged.")
            }
            Button {
                if session.current != nil { replacing = true }
                else { session.restore(in: studio) }
            } label: {
                Text("Restore project").frame(maxWidth: .infinity)
            }.buttonStyle(ActionButton(primary: true)).accessibilityIdentifier("backup.confirm")
            Button { session.goBack() } label: {
                Text("Go back").frame(maxWidth: .infinity)
            }.buttonStyle(ActionButton()).accessibilityIdentifier("backup.back")
        }.padding(16).panel()
    }
}
