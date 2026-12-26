import AVFoundation
import SwiftUI

private extension Ink {
    static let recording = Color(rgb: 0xFF6370)
    static let recordButton = Color(rgb: 0xC82D43)
}

private struct RecordStyle: ButtonStyle {
    var transport = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: transport ? 13 : 14, weight: .semibold))
            .lineLimit(1).foregroundStyle(.white)
            .padding(.horizontal, transport ? 9 : 17)
            #if os(iOS)
            .frame(minHeight: 44)
            #else
            .frame(minHeight: transport ? 36 : 42)
            #endif
            .background(Ink.recordButton, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .contentShape(Rectangle())
            .opacity(enabled ? (configuration.isPressed ? 0.76 : 1) : 0.5)
    }
}

struct RecordButton: View {
    let studio: Studio
    var transport = false

    var body: some View {
        Button { studio.presentRecording() } label: {
            HStack(spacing: 6) {
                Image(systemName: "record.circle").font(.system(size: transport ? 14 : 17, weight: .semibold))
                Text("Record")
            }
        }
        .buttonStyle(RecordStyle(transport: transport))
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityLabel("Record").accessibilityIdentifier("studio.record")
        .help("Set up a microphone recording")
    }
}

struct RecordingSheet: View {
    let studio: Studio
    @Bindable var session: Recording
    @State private var confirmingDiscard = false
    @State private var closing = false
    @State private var selecting = false
    @State private var comping = false
    @State private var keepAll = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "mic.fill").foregroundStyle(Ink.recording)
                Text(title).font(.system(size: 21, weight: .semibold, design: .rounded))
                Spacer(minLength: 4)
                if session.phase == .ready || session.phase == .authorizing || session.phase == .finding {
                    if session.phase == .ready { GuideButton(topic: .recording, iconOnly: true) }
                    Button("Cancel") {
                        if session.phase == .authorizing || session.phase == .finding { session.interrupt() }
                        if session.takes.isEmpty { close() }
                        else { closing = true }
                    }
                        .buttonStyle(.plain).foregroundStyle(Ink.sub)
                        .frame(minHeight: 44).keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("record.cancel")
                        .confirmationDialog("Discard all \(session.takes.count) takes?", isPresented: $closing, titleVisibility: .visible) {
                            Button("Discard all takes", role: .destructive) { close() }
                            Button("Keep reviewing", role: .cancel) {}
                        } message: { Text("These takes have not been added to your project.") }
                }
            }.padding(.horizontal, 20).frame(height: 66)
            Rule()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    TakeDisplay(session: session)
                    if (session.phase == .review || session.phase == .ready) && !session.takes.isEmpty {
                        takeTray
                    }
                    if session.phase == .ready {
                        microphonePicker
                        TempoButton(tempo: $session.tempo, recording: true)
                        if session.tempo.click || session.tempo.countInBars > 0 {
                            message("Use headphones to keep the click out of the microphone. The count-in is skipped in the take.", icon: "headphones")
                        }
                    } else if let active = session.activeMicrophone {
                        let channels = session.interfaceChannels > 2 ? " · Inputs 1 & 2" : ""
                        message(session.microphones.label(active) + channels, icon: "mic.fill", color: Ink.mint)
                            .accessibilityIdentifier("record.microphone.active")
                    }
                    if let error = session.error {
                        message(error, icon: "exclamationmark.triangle.fill", color: Ink.recording)
                    }
                    if let note = session.note {
                        message(note, icon: "info.circle", color: Ink.cool)
                    }
                    if let track = session.backing {
                        if session.phase == .ready || session.phase == .review {
                            options(for: track)
                        } else {
                            Label(track.title, systemImage: session.playAlong ? "headphones" : "waveform")
                                .lineLimit(1).foregroundStyle(Ink.sub)
                        }
                    }
                    if session.phase == .ready {
                        message("Recording starts only when you tap Start recording. Audio stays on this device.", icon: "lock.fill")
                    } else if session.phase == .recording {
                        message("Keep peaks below 0 dB to avoid clipping. Recording stops if you leave the app.",
                                icon: "waveform")
                    } else if session.phase == .review {
                        if session.peak >= 1 {
                            message("The input reached 0 dB. Listen for distortion before using the take.",
                                    icon: "exclamationmark.triangle.fill", color: Ink.fire)
                        } else if session.peak == 0 {
                            message("This take is silent. Check the microphone and try again.",
                                    icon: "exclamationmark.triangle.fill", color: Ink.fire)
                        }
                        message("Preview plays the selected take alone. Your mastering settings apply when you use it in the studio.",
                                icon: "slider.horizontal.3")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }.scrollBounceBehavior(.basedOnSize)
            Rule()
            actions.padding(.horizontal, 20).padding(.vertical, 16)
        }
        #if os(macOS)
        .frame(width: 494, height: session.backing == nil && session.takes.isEmpty ? 600 : 690)
        #else
        .presentationDetents([.large])
        #endif
        .foregroundStyle(Ink.text).tint(Ink.fire)
        .background(Ink.background.ignoresSafeArea())
        .preferredColorScheme(.dark)
        .interactiveDismissDisabled(session.phase != .ready || !session.takes.isEmpty)
        .sheet(isPresented: $comping) { CompEditor(session: session) }
        .onChange(of: session.overdub) { _, _ in if !canKeepAll { keepAll = false } }
        .onChange(of: session.takes.count, initial: true) { _, count in keepAll = count > 1 && canKeepAll }
        .task {
            session.refreshInputs()
            while !Task.isCancelled {
                session.poll()
                let live = session.phase == .recording || session.playing
                do { try await Task.sleep(for: .milliseconds(live ? 40 : 150)) } catch { break }
            }
        }
        .onChange(of: phase) { _, next in if next == .background { session.interrupt() } }
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification).receive(on: RunLoop.main)) { notification in
            if let value = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
               AVAudioSession.InterruptionType(rawValue: value) == .began { session.interrupt() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification).receive(on: RunLoop.main)) { notification in
            guard let value = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  let reason = AVAudioSession.RouteChangeReason(rawValue: value) else { return }
            if reason == .oldDeviceUnavailable || reason == .newDeviceAvailable || session.phase == .recording {
                session.routeChanged(disconnected: reason == .oldDeviceUnavailable)
            }
        }
        #endif
        .onDisappear {
            // A nested full-screen editor can temporarily hide this sheet.
            // Stop transport but retain its dry takes until explicit dismissal.
            if studio.recording === session { session.interrupt() }
            else { session.discard() }
        }
    }

    private var title: String {
        switch session.phase {
        case .ready, .finding, .authorizing: "Record audio"
        case .recording: session.countRemaining > 0 ? "Count-in" : "Recording"
        case .finishing: "Preparing take"
        case .review, .applying: "Review " + (session.selection?.name.lowercased() ?? "take")
        }
    }

    private var canKeepAll: Bool {
        session.takes.count + (session.overdub ? studio.arrangement.layers.count : 0) <= Arrangement.limit
    }

    private var takeTray: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Takes · \(session.takes.count)").font(.headline)
                Spacer()
                if session.phase == .review {
                    Button { session.another() } label: {
                        Label("Another take", systemImage: "plus")
                    }.buttonStyle(ActionButton(compact: true))
                        .disabled(!session.canRecord).accessibilityIdentifier("record.another")
                }
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 107))], spacing: 8) {
                ForEach(Array(session.takes.enumerated()), id: \.element.id) { index, item in
                    let selected = item.id == session.selectedTake && session.phase == .review
                    Button { session.select(item.id) } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                Text(item.name).font(.subheadline.bold())
                            }.foregroundStyle(selected ? Ink.mint : Ink.text)
                            Text(Display.time(item.track.duration, fraction: true)).readout(11).foregroundStyle(Ink.sub)
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(10)
                            .background(selected ? Ink.mint.opacity(0.13) : Ink.well, in: RoundedRectangle(cornerRadius: 9))
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("record.take.\(index)")
                }
            }
            if session.phase == .review && session.takes.count > 1 {
                Button {
                    session.prepareComp()
                    comping = true
                } label: {
                    Label("Comp takes", systemImage: "scissors").frame(maxWidth: .infinity)
                }.buttonStyle(ActionButton(compact: true)).disabled(!session.canComp)
                    .accessibilityIdentifier("record.comp")
                if canKeepAll {
                    Toggle("Keep all takes as layers", isOn: $keepAll)
                        .toggleStyle(.switch).font(.subheadline.bold()).accessibilityIdentifier("record.keepAll")
                }
                Text(!canKeepAll ? "All takes would exceed eight layers. Use a single take, remove unwanted passes or switch to New track." :
                    keepAll ? "The other takes stay muted in Layers. Existing solo settings still apply." :
                    "Only the selected take will be kept. Unused takes will be discarded after confirmation.")
                    .font(.caption).foregroundStyle(Ink.sub)
            } else if session.phase == .ready {
                Text("Select a take above to return to review. Earlier takes are safe while you record another pass.")
                    .font(.caption).foregroundStyle(Ink.sub)
            }
            if !session.canRecord {
                Text("Take limit reached. Remove a take or use the selected audio to continue.")
                    .font(.caption).foregroundStyle(Ink.fire)
            }
        }.padding(13).panel()
    }

    private func message(_ text: String, icon: String, color: Color = Ink.sub) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: icon).frame(width: 16)
            Text(text).fixedSize(horizontal: false, vertical: true)
        }.font(.system(size: 13)).foregroundStyle(color)
    }

    private var microphonePicker: some View {
        let list = session.microphones
        let selected = session.selectedMicrophone
        let systemName = list.input(list.defaultID).map { "System default · " + list.label($0) } ?? "System default"
        let name = selected.map { list.label($0) } ?? systemName
        let refresh = session.requiresDiscoveryAccess && !session.searched ? "Find microphones" : "Refresh"
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text("Microphone").font(.system(size: 14, weight: .semibold))
                Spacer(minLength: 0)
                Button { session.findMicrophones() } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.clockwise")
                        Text(refresh)
                    }.frame(minHeight: 32).contentShape(Rectangle())
                }.buttonStyle(.plain).font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Ink.cool).accessibilityIdentifier("record.devices.refresh")
            }
            Menu {
                Picker("Microphone", selection: Binding<String?>(get: { session.selectedMicrophone?.id },
                                                                  set: { session.selectMicrophone($0) })) {
                    Text(systemName).tag(String?.none)
                    if let selected, list.input(selected.id) == nil {
                        Text(session.selectionMissing ? "\(selected.name) · Disconnected" : selected.label)
                            .tag(Optional(selected.id)).disabled(true)
                    }
                    ForEach(list.inputs) { input in Text(list.label(input)).tag(Optional(input.id)) }
                }
            } label: {
                HStack(spacing: 9) {
                    Image(systemName: "mic.fill").foregroundStyle(session.selectionMissing ? Ink.recording : Ink.mint)
                    Text(name).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.up.chevron.down").foregroundStyle(Ink.sub)
                }.font(.system(size: 14, weight: .medium)).padding(.horizontal, 12)
                    .frame(minHeight: 44).background(Ink.raised, in: RoundedRectangle(cornerRadius: 10))
                    .contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
            .accessibilityLabel("Microphone").accessibilityValue(name).accessibilityIdentifier("record.microphone")
            if session.selectionMissing {
                message("Disconnected. Reconnect this microphone or choose another input.",
                        icon: "exclamationmark.triangle.fill", color: Ink.recording)
            } else if session.requiresDiscoveryAccess && !session.searched {
                Text(selected == nil
                     ? "Find microphones requests access to list connected inputs without recording."
                     : "Start recording checks this microphone first. Find microphones requests access to list inputs.")
                    .font(.system(size: 12)).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func options(for track: Track) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(track.title, systemImage: "waveform")
                .font(.system(size: 14, weight: .semibold)).lineLimit(1).truncationMode(.middle)
            Picker("Use recording as", selection: $session.overdub) {
                Text("New track").tag(false)
                Text("Overdub").tag(true)
            }.pickerStyle(.segmented).labelsHidden()
            Text(session.overdub ? (studio.arrangement.full
                                      ? "This mix already has eight layers. Remove one before overdubbing."
                                      : studio.arrangement.hasSolo ? "Solo is active. Turn it off in Layers to hear the new take."
                                      : "Add the microphone take as a separate layer with its own level and effects.")
                 : "Replace all audio layers and clear the reference. You can undo this take.")
                .font(.system(size: 13)).foregroundStyle(Ink.sub)
                .fixedSize(horizontal: false, vertical: true)
            if session.phase == .ready {
                Toggle(studio.original ? "Play along with \(studio.comparison.lowercased())" : "Play along with master", isOn: $session.playAlong)
                    .toggleStyle(.switch).font(.system(size: 14, weight: .medium)).disabled(!studio.liveReady)
                if session.playAlong {
                    message("Use headphones to keep the backing out of the microphone.", icon: "headphones", color: Ink.cool)
                }
            }
            if session.playhead > 0 && (session.overdub || session.playAlong) {
                if session.phase == .ready || session.canReposition {
                    Picker("Start at", selection: $session.fromPlayhead) {
                        Text("Beginning").tag(false)
                        Text("Playhead \(Display.time(session.playhead, fraction: true))").tag(true)
                    }.pickerStyle(.segmented).labelsHidden()
                } else if session.overdub {
                    message("Starts at \(Display.time(session.startTime, fraction: true))", icon: "play.fill")
                }
            }
            if session.phase == .review && session.overdub {
                Fader(title: "Take level", value: $session.levelDB, range: -24...12, step: 0.5)
            }
        }.padding(14).panel()
    }

    @ViewBuilder private var actions: some View {
        switch session.phase {
        case .ready:
            Button { session.start() } label: {
                Label("Start recording", systemImage: "record.circle").frame(maxWidth: .infinity)
            }.buttonStyle(RecordStyle()).accessibilityIdentifier("record.start")
                .disabled(session.selectionMissing || !session.canRecord)
        case .recording:
            Button { session.stop() } label: {
                Label("Stop recording", systemImage: "stop.fill").frame(maxWidth: .infinity)
            }.buttonStyle(RecordStyle()).accessibilityIdentifier("record.stop")
        case .review:
            HStack(spacing: 9) {
                Button("Discard", role: .destructive) { confirmingDiscard = true }
                    .buttonStyle(.plain).font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Ink.recording).frame(minHeight: 44)
                    .accessibilityIdentifier("record.discard")
                    .confirmationDialog("Discard this take?", isPresented: $confirmingDiscard, titleVisibility: .visible) {
                        Button("Discard take", role: .destructive) {
                            if session.takes.count == 1 { close() }
                            else { session.removeSelected() }
                        }
                        Button("Cancel", role: .cancel) {}
                    } message: { Text("Only the selected take will be removed. Your current track stays unchanged.") }
                Spacer(minLength: 0)
                Button { session.playPreview() } label: {
                    HStack(spacing: 5) {
                        Image(systemName: session.playing ? "stop.fill" : "play.fill")
                        Text(session.playing ? "Stop" : "Preview")
                    }
                }.buttonStyle(ActionButton(compact: true)).fixedSize(horizontal: true, vertical: false)
                    .accessibilityIdentifier("record.preview")
                Button(keepAll && canKeepAll && session.takes.count > 1 ? "Keep all" : "Use take") {
                    if session.takes.count > 1 && (!keepAll || !canKeepAll) { selecting = true }
                    else { session.use(in: studio, keepAll: keepAll && canKeepAll) }
                }
                    .buttonStyle(ActionButton(primary: true, compact: true)).fixedSize(horizontal: true, vertical: false)
                    .disabled(session.overdub && studio.arrangement.full)
                    .accessibilityIdentifier("record.use")
                    .confirmationDialog("Keep only \(session.selection?.name ?? "this take")?", isPresented: $selecting, titleVisibility: .visible) {
                        Button("Use selected take", role: .destructive) { session.use(in: studio) }
                        Button("Cancel", role: .cancel) {}
                    } message: { Text("The other \(session.takes.count - 1) passes will be discarded. They cannot be recovered from a backup.") }
            }
        case .finding, .authorizing, .finishing, .applying:
            HStack(spacing: 10) {
                ProgressView().controlSize(.small)
                Text(session.phase == .finding ? "Finding microphones" : session.phase == .authorizing ? "Waiting for microphone access" :
                        (session.phase == .applying ? "Processing audio" : "Preparing preview"))
                    .font(.system(size: 14, weight: .medium))
            }.frame(minHeight: 44)
        }
    }

    private func close() {
        session.discard()
        studio.recording = nil
    }
}

/// History contains measured block peaks during capture. The review plot
/// instead uses the finished sample envelope of the entire take.
private struct TakeDisplay: View {
    let session: Recording
    private var live: Bool { session.phase == .recording }
    private var peak: String { (session.peak == 0 ? "—" : Display.number(20 * log10(Double(session.peak)))) + " dB" }
    private var stamp: String {
        let ticks = Int((session.playing ? session.previewPosition : session.elapsed) * 100)
        return String(format: "%02d:%02d.%02d", ticks / 6000, ticks / 100 % 60, ticks % 100)
    }

    var body: some View {
        VStack(spacing: 13) {
            HStack {
                HStack(spacing: 6) {
                    Circle().fill(live ? Ink.recording : Ink.sub).frame(width: 8, height: 8)
                    Text(session.countRemaining > 0 ? "COUNT-IN" : live ? "LIVE" : (session.take == nil ? "MIC OFF" : "TAKE"))
                        .font(.system(size: 11, weight: .bold)).tracking(1.1)
                }.foregroundStyle(live ? Ink.recording : Ink.sub)
                Spacer()
                Text(session.countRemaining > 0 ? "\(session.countRemaining)" : stamp)
                    .readout(27).minimumScaleFactor(0.7).lineLimit(1)
            }
            let measurement = session.take?.source
            let history = session.history
            let progress = session.elapsed > 0 ? session.previewPosition / session.elapsed : 0
            let color = live ? Ink.recording : Ink.cool
            Canvas { context, size in
                let count = max(1, Int(size.width / 3.5))
                let spacing = size.width / CGFloat(count)
                let mid = size.height / 2
                for index in 0..<count {
                    let value: Float
                    if let measurement {
                        let n = measurement.mins.count
                        let range = (index * n / count)..<((index + 1) * n / count)
                        value = max(abs(measurement.mins[range].min() ?? 0), abs(measurement.maxs[range].max() ?? 0))
                    } else {
                        let slot = history.count - count + index
                        value = history.indices.contains(slot) ? history[slot] : 0
                    }
                    let h = max(1, min(mid - 1, sqrt(CGFloat(value)) * mid))
                    let x = (CGFloat(index) + 0.5) * spacing
                    let bar = CGRect(x: x - 1, y: mid - h, width: 2, height: h * 2)
                    let tint = value >= 1 ? Ink.recording : (value > 0 ? color : Ink.line)
                    context.fill(Path(roundedRect: bar, cornerRadius: 1), with: .color(x < size.width * progress ? Ink.fire : tint))
                }
            }.frame(height: 58).accessibilityHidden(true)
            HStack {
                if let take = session.take {
                    Text(Display.rate(take.rate) + (take.channels == 1 ? " · Mono" : " · Stereo"))
                } else {
                    Text(session.limit > 0 ? "Limit \(Display.time(session.limit))" : "Input level")
                }
                Spacer()
                Text("Peak \(peak)").monospacedDigit().foregroundStyle(session.peak >= 1 ? Ink.recording : Ink.sub)
            }.font(.system(size: 12, weight: .medium)).foregroundStyle(Ink.sub)
        }.padding(16).panel()
    }
}
