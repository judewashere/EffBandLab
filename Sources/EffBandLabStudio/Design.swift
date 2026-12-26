import SwiftUI

enum Ink {
    static let background = Color(rgb: 0x121315)
    static let panel = Color(rgb: 0x1D1E21)
    static let raised = Color(rgb: 0x2C2D31)
    static let well = Color(rgb: 0x151618)
    static let border = Color.white.opacity(0.09)
    static let line = Color.white.opacity(0.13)
    static let text = Color(rgb: 0xF5F4F0)
    static let sub = Color(rgb: 0xAAACB4)
    static let faint = Color(rgb: 0x858790)
    static let fire = Color(rgb: 0xFF7848)
    static let cool = Color(rgb: 0x93CEEB)
    static let mint = Color(rgb: 0x99E1C3)
    static let corner: CGFloat = 15
}

extension Color {
    init(rgb: UInt32) {
        self.init(.sRGB, red: Double(rgb >> 16 & 255) / 255, green: Double(rgb >> 8 & 255) / 255,
                  blue: Double(rgb & 255) / 255, opacity: 1)
    }
}

extension View {
    func panel() -> some View {
        background(RoundedRectangle(cornerRadius: Ink.corner, style: .continuous).fill(Ink.panel))
            .overlay(RoundedRectangle(cornerRadius: Ink.corner, style: .continuous).strokeBorder(Ink.border))
    }
    func eyebrow() -> some View {
        font(.system(size: 10, weight: .bold)).tracking(1.35).textCase(.uppercase).foregroundStyle(Ink.sub)
    }
    func readout(_ size: CGFloat = 12) -> some View {
        font(.system(size: size, weight: .medium, design: .monospaced)).monospacedDigit()
    }
    func tooltip(_ title: String) -> some View {
        accessibilityLabel(title).help(title)
    }

    /// Keep vertical scrolling available when a finger starts over a slider or
    /// the waveform. Taps still set an exact position without a horizontal drag.
    @ViewBuilder
    func horizontalAdjustment(_ change: @escaping (CGFloat) -> Void) -> some View {
        #if os(iOS)
        self.simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { g in
            if abs(g.translation.width) > abs(g.translation.height) { change(g.location.x) }
        })
        .simultaneousGesture(SpatialTapGesture().onEnded { change($0.location.x) })
        #else
        self.gesture(DragGesture(minimumDistance: 0).onChanged { change($0.location.x) })
        #endif
    }
}

struct ActionButton: ButtonStyle {
    var primary = false
    var compact = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduce
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: compact ? 12 : 14, weight: .semibold))
            .lineLimit(1)
            .padding(.horizontal, compact ? 12 : 17)
            #if os(iOS)
            .frame(minHeight: 44)
            #else
            .frame(minHeight: compact ? 34 : 42)
            #endif
            .foregroundStyle(primary ? Ink.background : Ink.text)
            .background(primary ? Ink.fire : Ink.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .contentShape(Rectangle())
            .opacity(enabled ? (configuration.isPressed ? 0.77 : 1) : 0.4)
            .scaleEffect(configuration.isPressed && !reduce ? 0.98 : 1)
            .animation(reduce ? nil : .easeOut(duration: 0.13), value: configuration.isPressed)
    }
}

struct BrandMark: View {
    var body: some View {
        Canvas { c, s in
            let heights = [0.30, 0.64, 1.0, 0.72, 0.41]
            for i in heights.indices {
                let h = heights[i] * s.height
                let x = s.width * (Double(i) + 0.5) / 5
                var path = Path()
                path.move(to: CGPoint(x: x - h * 0.09, y: (s.height + h) / 2))
                path.addLine(to: CGPoint(x: x + h * 0.09, y: (s.height - h) / 2))
                c.stroke(path, with: .color(Ink.fire), style: .init(lineWidth: s.width * 0.118, lineCap: .round))
            }
        }.frame(width: 32, height: 25).accessibilityHidden(true)
    }
}

struct Rule: View {
    var body: some View { Rectangle().fill(Ink.border).frame(height: 1) }
}

struct Fader: View {
    let title: String
    @Binding var value: Double
    let range: ClosedRange<Double>
    var step = 0.1
    var unit = " dB"
    var reset = 0.0
    var disabledText: String?
    @State private var hovering = false

    private var formatted: String {
        if let disabledText { return disabledText }
        if unit == "%" { return Display.percent(value) }
        return (step >= 1 ? String(Int(value.rounded())) : Display.number(value, signed: range.upperBound > 0)) + unit
    }
    private func ratio(_ v: Double) -> CGFloat {
        max(0, min(1, (v - range.lowerBound) / (range.upperBound - range.lowerBound)))
    }

    private func setValue(_ updated: Double) {
        value = min(range.upperBound, max(range.lowerBound, (updated / step).rounded() * step))
    }

    var body: some View {
        VStack(spacing: 3) {
            HStack(spacing: 4) {
                Text(title).font(.system(size: 13, weight: .medium)).foregroundStyle(Ink.text)
                Spacer(minLength: 1)
                Text(formatted).readout(11.5).foregroundStyle(disabledText == nil ? Ink.fire : Ink.sub)
            }
            .lineLimit(1).minimumScaleFactor(0.8)
            GeometryReader { proxy in
                let span = max(1, proxy.size.width - 14)
                let x = span * ratio(value) + 7
                let origin = span * ratio(range.upperBound > 0 && range.lowerBound < 0 ? 0 : range.lowerBound) + 7
                ZStack(alignment: .leading) {
                    Capsule().fill(Ink.line).frame(height: 4)
                    Capsule().fill(Ink.fire).frame(width: abs(x - origin), height: 4).offset(x: min(x, origin))
                    if range.lowerBound < 0 && range.upperBound > 0 {
                        Rectangle().fill(Ink.sub).frame(width: 1, height: 10).offset(x: origin)
                    }
                    Circle().fill(Ink.text).frame(width: 14, height: 14)
                        .shadow(color: .black.opacity(0.45), radius: 2, y: 1)
                        .scaleEffect(hovering ? 1.12 : 1).offset(x: x - 7)
                }
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
                .onHover { hovering = $0 }
                .horizontalAdjustment { x in
                    let t = max(0, min(1, (x - 7) / span))
                    setValue(range.lowerBound + (range.upperBound - range.lowerBound) * t)
                }
                .onTapGesture(count: 2) { value = reset }
                .opacity(disabledText == nil ? 1 : 0.32)
            }
            #if os(iOS)
            .frame(height: 32)
            #else
            .frame(height: 21)
            #endif
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(formatted)
        .accessibilityAdjustableAction { direction in
            setValue(value + (direction == .increment ? step : -step))
        }
        #if os(macOS)
        .focusable()
        .onMoveCommand { direction in
            switch direction {
            case .right, .up: setValue(value + step)
            case .left, .down: setValue(value - step)
            default: break
            }
        }
        #endif
        .contextMenu { Button("Reset \(title.lowercased())") { value = reset } }
        .disabled(disabledText != nil)
    }
}
