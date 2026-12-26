import SwiftUI
#if os(iOS)
import UIKit
#endif

struct KeyLayout {
    static let white = [0, 2, 4, 5, 7, 9, 11, 12]
    static let black = [1, 3, 6, 8, 10]
    static let typing: [Character] = Array("awsedftgyhujk")
    let size: CGSize

    func rect(_ key: Int) -> CGRect {
        let width = size.width / CGFloat(Self.white.count)
        if let slot = Self.white.firstIndex(of: key) {
            return .init(x: width * CGFloat(slot), y: 0, width: width, height: size.height)
        }
        let boundary = CGFloat(Self.white.firstIndex(where: { $0 > key }) ?? 0)
        return .init(x: width * (boundary - 0.32), y: 0, width: width * 0.64, height: size.height * 0.59)
    }

    func key(at point: CGPoint) -> Int? {
        guard CGRect(origin: .zero, size: size).contains(point) else { return nil }
        return Self.black.first { rect($0).contains(point) } ?? Self.white.first { rect($0).contains(point) }
    }
}

struct SamplerKeyboard: View {
    let session: Sampler
    var compact = false
    @State private var octave = 4
    @State private var latch = false
    @State private var dragging: Int?
    @FocusState private var focused: Bool

    private var base: Int { 12 * (octave + 1) }

    var body: some View {
        VStack(spacing: 7) {
            HStack(spacing: 4) {
                Button { octave -= 1 } label: { icon("minus") }
                    .disabled(octave <= 1).tooltip("Octave down")
                Text("C\(octave)").readout(14).frame(width: 30)
                Button { octave += 1 } label: { icon("plus") }
                    .disabled(octave >= 7).tooltip("Octave up")
                Spacer(minLength: 4)
                Button { latch.toggle() } label: {
                    Text("Latch").font(.callout.weight(.semibold))
                        .padding(.horizontal, 10).frame(minHeight: 34)
                        .foregroundStyle(latch ? Ink.background : Ink.sub)
                        .background(latch ? Ink.mint : Ink.raised, in: RoundedRectangle(cornerRadius: 9))
                }.tooltip("Latch notes to build a chord").accessibilityValue(latch ? "On" : "Off")
                Spacer(minLength: 4)
                Text("\(session.voices)/\(SamplerDSP.polyphony)").readout(11).foregroundStyle(Ink.sub)
                    .accessibilityLabel("\(session.voices) active voices")
                Button { session.stopKeys() } label: { icon("stop.fill") }.tooltip("All notes off")
            }
            .buttonStyle(.plain)
            .onChange(of: latch) { _, _ in session.stopKeys() }
            .onChange(of: octave) { _, _ in session.stopKeys() }
            GeometryReader { geometry in
                let layout = KeyLayout(size: geometry.size)
                ZStack(alignment: .topLeading) {
                    ForEach(KeyLayout.white + KeyLayout.black, id: \.self) { key in
                        keyCap(key, layout: layout)
                    }
                    #if os(iOS)
                    KeyTouches(touch: change)
                    #else
                    Color.clear.contentShape(Rectangle())
                        .gesture(DragGesture(minimumDistance: 0).onChanged { drag in
                            focused = true
                            let next = layout.key(at: drag.location)
                            if next != dragging { change(dragging, next); dragging = next }
                        }.onEnded { _ in change(dragging, nil); dragging = nil })
                    #endif
                }
                .focusable()
                .focusEffectDisabled()
                .focused($focused)
                .onKeyPress(phases: [.down, .up]) { press in
                    guard press.modifiers.intersection([.command, .option, .control]).isEmpty,
                          let key = press.characters.lowercased().first,
                          let offset = KeyLayout.typing.firstIndex(of: key) else { return .ignored }
                    if press.phase == .down { change(nil, offset) }
                    else { change(offset, nil) }
                    return .handled
                }
                .onChange(of: focused) { _, value in
                    if !value && !latch { session.stopKeys() }
                }
                .accessibilityRepresentation {
                    HStack {
                        ForEach(0...12, id: \.self) { offset in
                            Button(SampleKeys.name(base + offset)) {
                                change(nil, offset)
                                if !latch {
                                    let note = base + offset
                                    Task { @MainActor in
                                        try? await Task.sleep(for: .milliseconds(400))
                                        session.up(note)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .frame(height: compact ? 94 : 112)
            .onAppear { focused = true }
        }
    }

    private func icon(_ symbol: String) -> some View {
        Image(systemName: symbol).font(.system(size: 13, weight: .bold))
            .frame(width: 34, height: 34)
            .background(Ink.raised, in: RoundedRectangle(cornerRadius: 9))
    }

    private func keyCap(_ offset: Int, layout: KeyLayout) -> some View {
        let note = base + offset
        let black = KeyLayout.black.contains(offset)
        let rect = layout.rect(offset)
        let active = session.held.contains(note)
        let root = session.keys.root == note
        let fill: Color = active ? Ink.mint : (black ? Ink.well : Ink.text)
        return VStack(spacing: 2) {
            Spacer(minLength: 0)
            if root {
                Circle().fill(Ink.fire).frame(width: 6, height: 6)
            }
            #if os(macOS)
            Text(String(KeyLayout.typing[offset]).uppercased()).readout(11)
            #else
            if !black { Text(SampleKeys.name(note)).readout(10) }
            #endif
        }
        .foregroundStyle(black && !active ? Ink.text : Ink.well)
        .padding(.bottom, 7)
        .frame(width: max(1, rect.width - 2), height: rect.height)
        .background(fill, in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Ink.line))
        .offset(x: rect.minX + 1)
    }

    private func change(_ old: Int?, _ new: Int?) {
        if let old, !latch { session.up(base + old) }
        guard let new else { return }
        let note = base + new
        if latch && session.held.contains(note) { session.up(note) }
        else { session.down(note) }
    }
}

#if os(iOS)
/// A single UIKit hit surface handles glissandi and independent fingers,
/// including two fingers crossing the same key and system touch cancellation.
private struct KeyTouches: UIViewRepresentable {
    let touch: (Int?, Int?) -> Void
    func makeUIView(context: Context) -> Keys {
        let view = Keys()
        view.isMultipleTouchEnabled = true
        view.touch = touch
        return view
    }
    func updateUIView(_ view: Keys, context: Context) { view.touch = touch }

    final class Keys: UIView {
        var touch: ((Int?, Int?) -> Void)?
        private var pressed = [ObjectIdentifier: Int]()

        private func moved(_ touches: Set<UITouch>, ending: Bool = false) {
            let layout = KeyLayout(size: bounds.size)
            for finger in touches {
                let id = ObjectIdentifier(finger)
                let old = pressed[id]
                let new = ending ? nil : layout.key(at: finger.location(in: self))
                guard old != new else { continue }
                pressed.removeValue(forKey: id)
                let release = old.flatMap { pressed.values.contains($0) ? nil : $0 }
                let down = new.flatMap { pressed.values.contains($0) ? nil : $0 }
                pressed[id] = new
                touch?(release, down)
            }
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) { moved(touches) }
        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) { moved(touches) }
        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { moved(touches, ending: true) }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { moved(touches, ending: true) }
    }
}
#endif
