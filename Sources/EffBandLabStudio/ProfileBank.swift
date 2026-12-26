import SwiftUI

/// Miniatures are the actual preset responses, sampled on a log-frequency axis.
private struct ProfileGraphic: View {
    let id: Int32
    let chosen: Bool
    private static let traces = SoundProfile.all.map { p -> [Double] in
        var c = Controls()
        c.profile = p.id
        return ToneCurve.values(c.settings, rate: 48_000, count: 56)
    }
    var body: some View {
        Canvas { ctx, size in
            let values = Self.traces[Int(id)]
            let gainScale = max(2.5, values.map(abs).max() ?? 1)
            for i in stride(from: 0, to: values.count, by: 4) {
                let x = (CGFloat(i) + 2.0) / CGFloat(values.count) * size.width
                let db = values[i]
                let topFraction: Double = 0.48 - 0.39 * db / gainScale
                let top = size.height * CGFloat(topFraction)
                var bar = Path()
                bar.move(to: CGPoint(x: x, y: top))
                bar.addLine(to: CGPoint(x: x, y: size.height))
                ctx.stroke(bar, with: .color((chosen ? Ink.fire : Ink.sub).opacity(1.0 - 0.5 * topFraction)),
                           style: .init(lineWidth: 1.6, lineCap: .round))
            }
        }.frame(width: 40, height: 22).accessibilityHidden(true)
    }
}

struct ProfileBank: View {
    @Bindable var studio: Studio
    var compact = false
    @State private var showProfiles = false
    @State private var browsingPresets = false

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 14 : 0) {
            HStack {
                Text("Profile").eyebrow()
                Spacer()
                if compact {
                    Button { showProfiles = true } label: {
                        HStack {
                            ProfileGraphic(id: studio.controls.profile, chosen: true)
                            Text(studio.controls.selection.name).font(.headline)
                            Image(systemName: "chevron.up.chevron.down").font(.caption.bold())
                        }.frame(minHeight: 44)
                    }.buttonStyle(.plain)
                    .confirmationDialog("Mastering profile", isPresented: $showProfiles, titleVisibility: .visible) {
                        ForEach(SoundProfile.all) { p in
                            Button(p.name) { studio.controls.profile = p.id }
                        }
                        Button("Cancel", role: .cancel) {}
                    }
                } else if let stages = studio.controls.fx {
                    EffectsMenu(studio: studio, stages: stages)
                } else {
                    Text(String(format: "%02d", SoundProfile.all.count)).readout(11).foregroundStyle(Ink.faint)
                }
            }.padding(.horizontal, compact ? 0 : 12).frame(height: compact ? 40 : 42)

            presetButton.padding(.bottom, compact ? 0 : 9)
            if compact {
                if let stages = studio.controls.fx {
                    HStack {
                        Text("Effects").eyebrow()
                        Spacer()
                        EffectsMenu(studio: studio, stages: stages)
                    }
                }
                Text(studio.controls.selection.blurb).foregroundStyle(Ink.sub).font(.subheadline)
            } else {
                VStack(spacing: 4) {
                    ForEach(SoundProfile.all) { p in
                        let chosen = studio.controls.profile == p.id
                        Button {
                            studio.controls.profile = p.id
                        } label: {
                            HStack(spacing: 9) {
                                ProfileGraphic(id: p.id, chosen: chosen)
                                Text(p.name).font(.system(size: 15, weight: chosen ? .semibold : .medium))
                                    .lineLimit(1).minimumScaleFactor(0.87)
                                    .foregroundStyle(chosen ? Ink.fire : Ink.text)
                                Spacer(minLength: 0)
                                if chosen {
                                    Image(systemName: "checkmark.circle.fill")
                                        .font(.system(size: 15, weight: .medium)).foregroundStyle(Ink.fire)
                                }
                            }
                            .padding(.horizontal, 11)
                            .frame(minHeight: 42, maxHeight: .infinity)
                            .background(chosen ? Ink.fire.opacity(0.11) : .clear,
                                        in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(chosen ? Ink.fire.opacity(0.45) : .clear))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(RowButton())
                        .help(p.blurb).accessibilityHint(p.blurb)
                        .accessibilityAddTraits(chosen ? .isSelected : [])
                    }
                }
                Rule().padding(.top, 14).padding(.bottom, 11)
                Text(studio.controls.selection.blurb).font(.system(size: 13))
                    .foregroundStyle(Ink.sub).lineSpacing(2).frame(minHeight: 40, alignment: .topLeading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 12).padding(.bottom, 14)
            }
            Fader(title: "Intensity", value: $studio.controls.intensity, range: 0...100, step: 1, unit: "%", reset: 50)
                .padding(.horizontal, compact ? 0 : 12).padding(.bottom, compact ? 0 : 8)
                .help("At 0% the profile uses its lightest setting. Use \(studio.comparison) to bypass the master.")
        }.padding(compact ? 17 : 12).panel()
        .sheet(isPresented: $browsingPresets) {
            PresetBrowser(studio: studio)
                #if os(macOS)
                .frame(width: 534, height: 554)
                #else
                .presentationDetents([.large])
                #endif
        }
    }

    private var presetButton: some View {
        let current = studio.selectedPreset
        let modified = studio.presetModified
        return Button { browsingPresets = true } label: {
            HStack(spacing: 6) {
                Image(systemName: current == nil ? "bookmark" : "bookmark.fill")
                    .font(.system(size: 14, weight: .medium)).foregroundStyle(Ink.fire)
                VStack(alignment: .leading, spacing: 2) {
                    Text("My presets").font(.system(size: 13, weight: .semibold))
                        .lineLimit(1).minimumScaleFactor(0.85)
                    if let current {
                        Text(current.name).font(.caption).lineLimit(1).foregroundStyle(Ink.sub)
                    }
                }
                Spacer(minLength: 0)
                if modified {
                    Text("Edited").font(.system(size: 10, weight: .semibold)).foregroundStyle(Ink.fire)
                } else if current == nil && !studio.presets.entries.isEmpty {
                    Text("\(studio.presets.entries.count)").readout(11).foregroundStyle(Ink.sub)
                }
                Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Ink.sub)
            }
            .padding(.horizontal, 12).padding(.vertical, 4).frame(minHeight: 44)
            .background(Ink.raised, in: RoundedRectangle(cornerRadius: 10))
            .contentShape(Rectangle())
        }.buttonStyle(.plain)
            .accessibilityLabel("My presets")
            .accessibilityValue((current?.name ?? "\(studio.presets.entries.count) saved") + (modified ? ", modified" : ""))
            .help("Save, recall and share mastering presets")
    }
}

struct EffectsMenu: View {
    let studio: Studio
    let stages: [FXStage]
    @State private var removing = false

    var body: some View {
        let count = stages.filter { !$0.bypass }.count
        Menu {
            Button("Enable all") { studio.setFXEnabled(true) }.disabled(count == stages.count)
            Button("Bypass all") { studio.setFXEnabled(false) }.disabled(count == 0)
            Divider()
            ForEach(stages.indices, id: \.self) { i in
                Toggle("\(i + 1). \(stages[i].title)", isOn: Binding(
                    get: { !stages[i].bypass },
                    set: { studio.setFXEnabled($0, at: i) }
                ))
            }
            Divider()
            Button("Remove effects…", role: .destructive) { removing = true }
        } label: {
            Text("FX \(count)/\(stages.count)").font(.callout.weight(.semibold)).monospacedDigit()
                .foregroundStyle(count > 0 ? Ink.fire : Ink.sub)
                .frame(minHeight: 34)
        }
        #if os(macOS)
        .menuStyle(.borderlessButton).fixedSize()
        #endif
        .disabled(studio.locked)
        .accessibilityLabel("Effects")
        .accessibilityValue("\(count) of \(stages.count) enabled")
        .help("Enable or bypass effects before mastering")
        .alert("Remove effects?", isPresented: $removing) {
            Button("Cancel", role: .cancel) {}
            Button("Remove", role: .destructive) {
                if !studio.locked && studio.controls.fx == stages { studio.controls.fx = nil }
            }
        } message: {
            Text("This clears the current effect chain. Your saved presets stay unchanged.")
        }
    }
}

private struct RowButton: ButtonStyle {
    @State private var hovering = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.background(
            Color.white.opacity(configuration.isPressed ? 0.085 : (hovering ? 0.045 : 0)),
            in: RoundedRectangle(cornerRadius: 10)
        ).onHover { hovering = $0 }
    }
}
