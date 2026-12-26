import SwiftUI
import UniformTypeIdentifiers

public struct StudioView: View {
    @State private var studio = Studio()
    @State private var targeted = false
    @Environment(\.scenePhase) private var phase

    public init() {}
    init(studio: Studio) { _studio = State(initialValue: studio) }

    public var body: some View {
        @Bindable var bindings = studio
        GeometryReader { geo in
            let compact = geo.size.width < 840
            let margin: CGFloat = compact ? 14 : 22
            VStack(spacing: 0) {
                StudioHeader(studio: studio, compact: compact, narrow: geo.size.width < 1090,
                             tiny: geo.size.width < 379)
                    .padding(.horizontal, margin).frame(height: compact ? 62 : 66)
                Rule()
                let surface = Workspace(studio: studio, size: geo.size, compact: compact, margin: margin)
                ViewThatFits(in: .vertical) {
                    surface.fixedSize(horizontal: false, vertical: true)
                    ScrollView { surface }.scrollBounceBehavior(.basedOnSize)
                }.frame(maxHeight: .infinity, alignment: .top)

            }
            .disabled(studio.locked)
        }
        .foregroundStyle(Ink.text).tint(Ink.fire)
        .background(Ink.background.ignoresSafeArea())
        .preferredColorScheme(.dark)
        .overlay { if targeted { RoundedRectangle(cornerRadius: 14).strokeBorder(Ink.fire, lineWidth: 3).padding(5) } }
        .overlay { if studio.loading != nil || studio.exporting != nil { LoadingOverlay(studio: studio) } }
        .overlay(alignment: .bottom) {
            if let notice = studio.notice {
                Label(notice, systemImage: "checkmark.circle.fill")
                    .font(.subheadline.weight(.semibold)).lineLimit(2).foregroundStyle(Ink.mint)
                    .padding(14).background(.ultraThickMaterial, in: Capsule()).padding(20)
                    .onTapGesture { studio.notice = nil }
            }
        }
        .dropDestination(for: URL.self) { items, _ in
            guard !studio.locked, items.count == 1, let file = items.first, file.isFileURL else { return false }
            studio.load(file)
            return true
        } isTargeted: { targeted = $0 }
        .onOpenURL { if $0.isFileURL { studio.load($0) } }
        .fileImporter(isPresented: $bindings.showImport, allowedContentTypes: [.audio] + ExportDocument.readableContentTypes) {
            studio.picked($0)
        }
        .confirmationDialog("Replace all layers?", isPresented: Binding(
            get: { studio.pendingReplacement != nil }, set: { if !$0 { studio.pendingReplacement = nil } }),
            titleVisibility: .visible, presenting: studio.pendingReplacement) { source in
            Button("Replace mix", role: .destructive) { studio.load(source, replaceLayers: true) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Opening another track clears this arrangement. To keep it, add audio in Layers.")
        }
        .fileExporter(isPresented: $bindings.showingSave, document: studio.document,
                      contentTypes: [studio.document?.file.format.type ?? .wav],
                      defaultFilename: studio.filename) { result in
            studio.saved(result)
        } onCancellation: { studio.document = nil }
        .sheet(isPresented: $bindings.showOptions, onDismiss: {
            if studio.exportAfterDismiss {
                studio.exportAfterDismiss = false
                studio.export()
            }
        }) { ExportSheet(studio: studio) }
        .sheet(item: $bindings.recording) { recording in
            RecordingSheet(studio: studio, session: recording)
        }
        .sheet(item: $bindings.rack) { bus in
            FXRackSheet(studio: studio, bus: bus)
        }
        .sheet(item: $bindings.sampler) { session in
            SamplerSheet(studio: studio, session: session)
        }
        .sheet(item: $bindings.backups) { session in
            BackupSheet(studio: studio, session: session)
        }
        .sheet(isPresented: $bindings.showLayers, onDismiss: {
            let next = studio.nextLayerTool
            studio.nextLayerTool = nil
            switch next {
            case .sampler: studio.presentSampler()
            case .recorder: studio.presentRecording()
            case nil: break
            }
        }) { LayerSheet(studio: studio) }
        .alert("EffBandLab", isPresented: Binding(get: { studio.error != nil }, set: { if !$0 { studio.error = nil } })) {
            Button("OK") { studio.error = nil }
        } message: { Text(studio.error ?? "") }
        .task(id: studio.playing) {
            while studio.playing && !Task.isCancelled {
                studio.refresh()
                do { try await Task.sleep(for: .milliseconds(40)) } catch { return }
            }
        }
        .onChange(of: phase) { _, value in
            if value == .background {
                studio.recording?.interrupt()
                studio.sampler?.interrupt()
                studio.stop()
            }
        }
        .onDisappear { studio.stop() }
    }
}

struct Workspace: View {
    @Bindable var studio: Studio
    let size: CGSize
    let compact: Bool
    let margin: CGFloat
    var body: some View {
        if compact {
            VStack(spacing: 12) {
                TrackDeck(studio: studio, compact: true)
                    .frame(height: studio.track == nil ? 240 : 318)
                if studio.track != nil { LiveTools(studio: studio, compact: true) }
                AnalysisStrip(studio: studio, compact: true)
                ProfileBank(studio: studio, compact: true)
                TonePanel(studio: studio, compact: true)
                ReferenceStrip(studio: studio, compact: true)
            }
            .frame(maxWidth: 610).padding(margin).frame(maxWidth: .infinity)
        } else {
            let height = max(665, size.height - 67 - 2 * margin)
            HStack(alignment: .top, spacing: 18) {
                ProfileBank(studio: studio)
                    .frame(width: min(282, max(210, size.width * 0.227)), height: height)
                VStack(spacing: 14) {
                    TrackDeck(studio: studio).layoutPriority(1)
                    AnalysisStrip(studio: studio)
                    TonePanel(studio: studio).frame(height: min(295, 237 + (height - 665) * 0.2))
                    ReferenceStrip(studio: studio)
                }
                .frame(height: height)
            }.padding(margin).frame(maxWidth: 1570).frame(maxWidth: .infinity)
        }
    }
}

private struct StudioHeader: View {
    @Bindable var studio: Studio
    let compact: Bool
    let narrow: Bool
    let tiny: Bool
    var body: some View {
        HStack(spacing: compact ? 8 : 12) {
            BrandMark()
            if !tiny || studio.track == nil {
                Text("EffBandLab").font(.system(size: compact ? 18 : 22, weight: .bold, design: .rounded))
                    .tracking(-0.7).lineLimit(1).minimumScaleFactor(0.8)
            }
            if !compact {
                Rectangle().fill(Ink.line).frame(width: 1, height: 20).padding(.horizontal, 4)
                if studio.track != nil { LiveTools(studio: studio) }
                else { Text("Mastering").foregroundStyle(Ink.sub).font(.system(size: 15, weight: .medium)) }
            }
            Spacer(minLength: 0)
            Button { studio.presentBackups() } label: {
                if narrow && (studio.track != nil || tiny) {
                    Image(systemName: "archivebox").font(.system(size: 17, weight: .medium))
                        .frame(width: compact ? 40 : 34, height: 44).contentShape(Rectangle())
                } else {
                    Label("Backups", systemImage: "archivebox").font(.system(size: 13, weight: .semibold))
                        .frame(minHeight: 44)
                }
            }
            .buttonStyle(.plain).foregroundStyle(Ink.mint)
            .tooltip("Project backups").accessibilityIdentifier("backup.open").keyboardShortcut("s")
            Button { studio.reset() } label: {
                if compact || (narrow && studio.track != nil) { Image(systemName: "arrow.counterclockwise").frame(width: 36, height: 44) }
                else { Label("Reset", systemImage: "arrow.counterclockwise").font(.system(size: 13, weight: .medium)) }
            }
            .buttonStyle(.plain).foregroundStyle(Ink.sub)
            .tooltip("Reset processing settings")
            .disabled(studio.controls == Controls() && studio.inserts.isEmpty && studio.reference == nil && studio.selectedPreset == nil)
            .padding(.trailing, compact ? 0 : 6)
            if studio.track != nil {
                Button { studio.pick() } label: {
                    if narrow { Image(systemName: "folder").frame(width: 22) }
                    else { Label("Open audio", systemImage: "folder") }
                }.buttonStyle(ActionButton(compact: narrow)).keyboardShortcut("o").tooltip("Open audio")
            }
            Button { studio.presentExportOptions() } label: {
                if compact || (narrow && studio.track != nil) {
                    Image(systemName: "square.and.arrow.up").font(.system(size: 16, weight: .semibold)).frame(width: 24)
                }
                else { Label("Export master", systemImage: "square.and.arrow.up") }
            }
            .buttonStyle(ActionButton(primary: true, compact: narrow))
            .keyboardShortcut("e").tooltip("Export master").disabled(!studio.ready)
        }
    }
}

private struct LoadingOverlay: View {
    let studio: Studio
    var body: some View {
        ZStack {
            Color.black.opacity(0.56).ignoresSafeArea()
            VStack(spacing: 20) {
                Text(studio.loading ?? "Rendering master").font(.headline).foregroundStyle(Ink.text)
                if let progress = studio.exporting {
                    ProgressView(value: progress).tint(Ink.fire)
                } else { ProgressView().controlSize(.small) }
                Button("Cancel") { studio.cancelOperation() }.buttonStyle(ActionButton(compact: true))
            }.padding(25).frame(width: 270).panel()
        }
    }
}

struct ExportSheet: View {
    @Bindable var studio: Studio
    @State private var showingLicenses = false
    @Environment(\.dynamicTypeSize) private var typeSize
    private var sourceRate: Double { studio.track?.rate ?? 48_000 }
    private var sourceFrames: Int { studio.track?.audio.frames ?? 0 }
    private var automaticRate: Double {
        studio.format.recommendedRate(source: sourceRate, frames: sourceFrames)
    }
    private var chosenRate: Double { studio.exportRate > 0 ? studio.exportRate : automaticRate }
    private var rateFits: Bool { studio.format.fits(chosenRate, source: sourceRate, frames: sourceFrames) }
    private var columnCount: Int {
        #if os(macOS)
        return 4
        #else
        return typeSize.isAccessibilitySize ? 1 : 2
        #endif
    }
    private func choose(_ format: ExportFormat) {
        if !format.selectableRates(source: sourceRate).contains(studio.exportRate) ||
           !format.fits(studio.exportRate, source: sourceRate, frames: sourceFrames) ||
           studio.exportRate == format.recommendedRate(source: sourceRate, frames: sourceFrames) {
            studio.exportRate = 0
        }
        studio.format = format
    }
    private var explanation: String {
        if !rateFits {
            return "This track is too long at the available rates. Choose a lossless format at the source rate or a shorter track."
        }
        let name = "\(studio.controls.selection.name) at \(Display.percent(studio.controls.intensity)) intensity"
        let label = ".\(studio.format.ext) · \(Display.rate(chosenRate)) · Stereo"
        return "\(label) · \(name)\nOriginal and Match level affect playback only." +
            (studio.format.isLossy ? " Lossy encoding can raise peaks." : "")
    }
    var body: some View {
        Group {
            #if os(macOS)
            content.frame(width: 516)
            #else
            ScrollView { content.frame(maxWidth: 520) }
                .scrollBounceBehavior(.basedOnSize)
                .presentationDetents([.large])
            #endif
        }
        .background(Ink.panel)
        .foregroundStyle(Ink.text).tint(Ink.fire).preferredColorScheme(.dark)
        .sheet(isPresented: $showingLicenses) { CodecLicenses() }
    }

    private func formatButton(_ kind: ExportFormat) -> some View {
        let selected = studio.format == kind
        return Button { choose(kind) } label: {
            VStack(spacing: 4) {
                Text(kind.ext.uppercased()).font(.headline)
                    .foregroundStyle(selected ? Ink.fire : Ink.text)
                Text(kind.optionDetail).font(.caption)
                    .foregroundStyle(selected ? Ink.text : Ink.sub)
                    .lineLimit(1).minimumScaleFactor(0.85)
            }
            .padding(.horizontal, 4).padding(.vertical, 9)
            .frame(maxWidth: .infinity, minHeight: 56)
            .background(selected ? Ink.fire.opacity(0.11) : Ink.well, in: RoundedRectangle(cornerRadius: 9))
            .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(selected ? Ink.fire : Ink.line,
                                                                      lineWidth: selected ? 1.5 : 1))
            .contentShape(Rectangle())
        }.buttonStyle(.plain)
            .accessibilityLabel(kind.rawValue)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .tooltip(kind.rawValue)
    }
    private var rates: some View {
        let available = studio.format.selectableRates(source: sourceRate)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Sample rate").font(.subheadline.bold())
                Spacer()
                Text((chosenRate == sourceRate ? "Source · " : "Convert to ") + Display.rate(chosenRate))
                    .font(.caption).foregroundStyle(Ink.sub)
            }
            HStack(spacing: 2) {
                ForEach(available, id: \.self) { rate in
                    let display = Display.rate(rate)
                    let selected = chosenRate == rate
                    let fits = studio.format.fits(rate, source: sourceRate, frames: sourceFrames)
                    Button { studio.exportRate = rate == automaticRate ? 0 : rate } label: {
                        Text(display.replacingOccurrences(of: " kHz", with: ""))
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .lineLimit(1).minimumScaleFactor(0.75)
                            .foregroundStyle(selected ? Ink.text : Ink.sub)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(selected ? Ink.raised : .clear, in: RoundedRectangle(cornerRadius: 7))
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain)
                        .disabled(!fits)
                        .opacity(fits ? 1 : 0.42)
                        .tooltip(fits ? display : "This rate exceeds the track memory limit.")
                        .accessibilityLabel(display)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }.padding(4).background(Ink.well, in: RoundedRectangle(cornerRadius: 10))
        }
    }
    private var content: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Export master").font(.title2.bold())
                    Text(studio.track?.title ?? "").font(.subheadline)
                        .lineLimit(1).truncationMode(.middle).foregroundStyle(Ink.sub)
                }
                Spacer()
                Button { showingLicenses = true } label: {
                    Image(systemName: "info.circle").font(.title3).frame(width: 44, height: 44)
                }.buttonStyle(.plain).tooltip("Credits and licenses")
            }
            Rule()
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("Format").font(.subheadline.bold())
                    Spacer()
                    Text(studio.format.rawValue).font(.caption).foregroundStyle(Ink.sub)
                }
                Grid(horizontalSpacing: 7, verticalSpacing: 7) {
                    ForEach(0..<(ExportFormat.available.count / columnCount), id: \.self) { row in
                        GridRow {
                            ForEach(0..<columnCount, id: \.self) { column in
                                formatButton(ExportFormat.available[row * columnCount + column])
                            }
                        }
                    }
                }
            }
            rates
            Text(explanation)
                .font(.callout).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
            HStack {
                Button("Cancel") { studio.showOptions = false }.buttonStyle(ActionButton()).keyboardShortcut(.cancelAction)
                Spacer()
                Button("Save as…") {
                    studio.exportAfterDismiss = true
                    studio.showOptions = false
                }.buttonStyle(ActionButton(primary: true)).keyboardShortcut(.defaultAction).disabled(!rateFits)
            }
        }.padding(22)
    }
}

private struct CodecLicenses: View {
    @Environment(\.dismiss) private var dismiss
    @State private var notices = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Credits and licenses").font(.headline)
                Spacer()
                Button("Done") { dismiss() }.buttonStyle(ActionButton(compact: true))
                    .keyboardShortcut(.cancelAction)
            }
            Rule()
            ScrollView {
                Text(verbatim: notices).font(.callout).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(20)
        #if os(macOS)
        .frame(width: 600, height: 480)
        #endif
        .foregroundStyle(Ink.text).tint(Ink.fire).preferredColorScheme(.dark)
        .task {
            guard let url = CompressedWriter.resources.url(forResource: "ThirdPartyNotices",
                                                           withExtension: "txt", subdirectory: "Codecs"),
                  let contents = try? String(contentsOf: url, encoding: .utf8) else {
                notices = "The codec notices are missing from this copy of the app."
                return
            }
            notices = contents
        }
    }
}
