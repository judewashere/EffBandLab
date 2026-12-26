import SwiftUI

struct TrackDeck: View {
    @Bindable var studio: Studio
    var compact = false
    @State private var choosingTrack = false
    @State private var confirmingUndo = false

    var body: some View {
        if let track = studio.track {
            VStack(spacing: 14) {
                HStack(spacing: 10) {
                    Button { choosingTrack = true } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text(track.title).font(.system(size: compact ? 17 : 19, weight: .semibold))
                                    .lineLimit(1).minimumScaleFactor(0.84).truncationMode(.middle)
                                Image(systemName: "chevron.down").font(.system(size: 11, weight: .bold))
                                    .foregroundStyle(Ink.sub)
                            }
                            trackDetails(track)
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).help("Choose another track or demo")
                    .accessibilityHint("Choose another track or demo")
                    .confirmationDialog("Choose a track", isPresented: $choosingTrack, titleVisibility: .visible) {
                        Button("Open audio…") { studio.pick() }
                        Button("Vocal demo · A Dream Within a Dream") { studio.load(.vocalDemo) }
                        Button("Stereo test signal") { studio.load(.testSignal) }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text("A new track keeps your settings and clears the reference.")
                    }
                    Spacer(minLength: 0)
                    if let previous = studio.previousRecording, !previous.layerUndo {
                        let undo = previous.samplerUndo ? "Undo sample" : "Undo recording"
                        Button { confirmingUndo = true } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "arrow.uturn.backward")
                                if !compact { Text(previous.samplerUndo ? "Undo sample" : "Undo take").font(.system(size: 12, weight: .semibold)) }
                            }.frame(minWidth: 38, minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(Ink.cool)
                        .tooltip(undo).accessibilityIdentifier(previous.samplerUndo ? "sampler.undo" : "record.undo")
                        .confirmationDialog(undo + "?", isPresented: $confirmingUndo, titleVisibility: .visible) {
                            Button(undo, role: .destructive) { studio.undoRecording() }
                            Button("Cancel", role: .cancel) {}
                        } message: {
                            Text("Restore “\(previous.title)” and remove the latest \(previous.samplerUndo ? "sample" : "take")? Your current mastering settings will stay in place.")
                        }
                    }
                    if studio.updating {
                        HStack(spacing: 7) {
                            ProgressView().controlSize(.small)
                            if !compact { Text(studio.reference == nil ? "Processing" : "Matching").font(.caption) }
                        }.foregroundStyle(Ink.sub)
                    }
                    StereoMeter(studio: studio).frame(width: compact ? 74 : 130)
                }
                if let waveform = studio.waveform {
                    Waveform(studio: studio, track: track, measurement: waveform, compact: compact)
                        .frame(minHeight: compact ? 98 : 96, maxHeight: .infinity)
                }
                if compact {
                    HStack(spacing: 5) { playback; Spacer(minLength: 0); time }
                    HStack { audition; Spacer(); match }
                } else {
                    HStack(spacing: 8) {
                        playback
                        time
                        Spacer(minLength: 0)
                        audition
                        match
                    }
                }
            }
            .padding(compact ? 16 : 20).panel()
        } else {
            EmptyTrack(studio: studio, compact: compact)
        }
    }

    private func trackDetails(_ track: Track) -> some View {
        let detail = [track.codec, Display.rate(track.rate), track.channels == 1 ? "Mono" : "Stereo"]
            .compactMap { $0 }.joined(separator: " · ")
        let full = detail + " · " + Display.time(track.duration, fraction: true)
        return ViewThatFits(in: .horizontal) {
            Text(full).fixedSize(horizontal: true, vertical: false)
            Text(detail).fixedSize(horizontal: true, vertical: false)
            Text([track.codec, Display.rate(track.rate)].compactMap { $0 }.joined(separator: " · "))
                .fixedSize(horizontal: true, vertical: false)
            Text(Display.rate(track.rate) + (track.channels == 1 ? " · Mono" : " · Stereo"))
                .fixedSize(horizontal: true, vertical: false)
            Text(Display.rate(track.rate)).lineLimit(1)
        }.font(.system(size: 12)).foregroundStyle(Ink.sub).accessibilityLabel(full)
    }

    private var playback: some View {
        HStack(spacing: compact ? 4 : 6) {
            Button { studio.seek(0) } label: {
                Image(systemName: "backward.end.fill").frame(width: compact ? 34 : 29, height: 44)
            }.buttonStyle(.plain).tooltip("Return to start")
            Button { studio.togglePlay() } label: {
                Image(systemName: studio.playing ? "pause.fill" : "play.fill")
                    .font(.system(size: 16, weight: .bold))
                    .offset(x: studio.playing ? 0 : 1)
                    .frame(width: 44, height: 44)
                    .foregroundStyle(Ink.background)
                    .background(Circle().fill(Ink.fire))
            }
            .buttonStyle(.plain).keyboardShortcut(.space, modifiers: [])
            .tooltip(studio.playing ? "Pause" : "Play")
            .disabled(!studio.playing && !studio.liveReady)
            RecordButton(studio: studio, transport: true)
            Button { studio.looping.toggle() } label: {
                Image(systemName: "repeat").font(.system(size: 16, weight: .medium))
                    .frame(width: compact ? 34 : 29, height: 44)
                    .foregroundStyle(studio.looping ? Ink.fire : Ink.sub)
            }
            .buttonStyle(.plain).keyboardShortcut("l", modifiers: [])
            .tooltip("Loop track").accessibilityValue(studio.looping ? "On" : "Off")
        }
    }

    private var time: some View {
        Text(Display.time(studio.position, fraction: true)).readout(compact ? 13 : 15)
            .lineLimit(1).minimumScaleFactor(0.8)
    }

    private var audition: some View {
        HStack(spacing: 1) {
            forEachMode(original: true)
            forEachMode(original: false)
        }
        .padding(3).background(Ink.well, in: RoundedRectangle(cornerRadius: 10))
    }

    private func forEachMode(original: Bool) -> some View {
        let selected = original == studio.original
        return Button {
            studio.original = original
        } label: {
            Text(original ? studio.comparison : "Master")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(selected ? (original ? Ink.cool : Ink.fire) : Ink.sub)
                .frame(minWidth: 63, minHeight: compact ? 38 : 29)
                .padding(.horizontal, 3)
                .background(selected ? Ink.raised : Color.clear, in: RoundedRectangle(cornerRadius: 7))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .keyboardShortcut(original ? "a" : "b", modifiers: [])
        .accessibilityAddTraits(selected ? .isSelected : [])
        .disabled(!original && studio.mix == nil && !studio.updating)
    }

    private var match: some View {
        Button {
            studio.levelMatch.toggle()
        } label: {
            HStack(spacing: 5) {
                Image(systemName: studio.levelMatch ? "checkmark.square.fill" : "square")
                    .foregroundStyle(studio.levelMatch ? Ink.fire : Ink.sub)
                Text("Match level").font(.system(size: 12, weight: .medium)).lineLimit(1)
                    .minimumScaleFactor(0.75)
            }.frame(minHeight: compact ? 44 : 34).contentShape(Rectangle())
        }.buttonStyle(.plain)
        .help("Match playback loudness for comparison. Export always uses the full master.")
        .accessibilityValue(studio.levelMatch ? "On" : "Off")
    }
}

struct StereoMeter: View {
    let studio: Studio
    var body: some View {
        VStack(spacing: 4) {
            channel("L", db: studio.meterLeft)
            channel("R", db: studio.meterRight)
        }
    }
    private func channel(_ name: String, db: Double) -> some View {
        HStack(spacing: 6) {
            Text(name).readout(9).foregroundStyle(Ink.sub)
            Canvas { ctx, s in
                let count = max(1, Int(s.width / 4))
                let w = s.width / CGFloat(count)
                for i in 0..<count {
                    let threshold = -48 + 48 * Double(i + 1) / Double(count)
                    let active = threshold >= -2 ? Ink.fire : (threshold >= -8 ? .yellow : Ink.mint)
                    let rect = CGRect(x: CGFloat(i) * w, y: 0, width: w - 1, height: s.height)
                    ctx.fill(Path(rect), with: .color(db >= threshold ? active : Ink.line))
                }
            }.frame(height: 7)
        }.accessibilityElement(children: .ignore)
            .accessibilityLabel(name == "L" ? "Left peak" : "Right peak")
            .accessibilityValue("\(Display.number(db)) dBFS")
    }
}

struct AnalysisStrip: View {
    let studio: Studio
    var compact = false
    var body: some View {
        let stats = studio.analysis?.stats
        HStack(spacing: 0) {
            if studio.playing && stats == nil {
                measure("Live", studio.momentary, "LUFS")
                separator
                measure("Left", studio.meterLeft, "dBFS")
                separator
                measure("Right", studio.meterRight, "dBFS")
            } else {
                measure("Integrated", stats?.lufs_integrated, "LUFS")
                separator
                measure("True peak", stats?.true_peak_db, "dBTP")
                separator
                measure("Range", studio.track?.duration ?? 0 < 3 ? nil : stats?.lra, "LU")
                if !compact {
                    separator
                    measure("RMS", stats?.rms_db, "dB")
                    separator
                    measure("Live", studio.playing ? studio.momentary : nil, "LUFS")
                }
            }
        }
        .padding(.vertical, compact ? 13 : 12)
        .panel()
    }

    private var separator: some View { Rectangle().fill(Ink.border).frame(width: 1, height: 32) }
    private func measure(_ label: String, _ value: Double?, _ unit: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.system(size: 11, weight: .medium)).foregroundStyle(Ink.sub)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(value.map { Display.number($0) } ?? "—").readout(compact ? 16 : 18)
                Text(unit).font(.system(size: 10, weight: .medium)).foregroundStyle(Ink.sub)
            }.lineLimit(1).minimumScaleFactor(0.72)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, compact ? 10 : 15)
        .accessibilityElement(children: .combine)
    }
}
