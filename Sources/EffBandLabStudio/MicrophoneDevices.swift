import AVFoundation
#if os(macOS)
import CoreAudio
#endif

struct Microphone: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let connection: String

    var label: String { connection.isEmpty ? name : "\(name) · \(connection)" }
    static let disconnected = StudioError("This microphone is no longer connected. Reconnect it or choose another input.")
    static let mismatch = StudioError("The selected microphone is unavailable. Check its connection or choose another input.")
}

struct MicrophoneList: Equatable, Sendable {
    var inputs: [Microphone] = []
    var defaultID: String?

    func input(_ id: String?) -> Microphone? { inputs.first { $0.id == id } }

    /// Keep duplicate product names distinguishable without displaying or
    /// persisting a USB serial number or other hardware identifier.
    func label(_ input: Microphone) -> String {
        let matches = inputs.filter { $0.label == input.label }
        guard matches.count > 1, let index = matches.firstIndex(of: input) else { return input.label }
        return "\(input.label) (\(index + 1))"
    }
}

#if os(macOS)
/// Core Audio object IDs can be recycled after a hot plug. Persist the UID
/// only for this sheet and resolve it again just before connecting the input.
@MainActor final class MicrophoneRoutes {
    let needsDiscoveryAccess = false
    private typealias Device = AudioDeviceID
    private let system = AudioObjectID(kAudioObjectSystemObject)

    private func property(_ selector: AudioObjectPropertySelector,
                          _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }

    private func number(_ id: Device, _ selector: AudioObjectPropertySelector) -> UInt32? {
        var address = property(selector)
        var value: UInt32 = 0, bytes = UInt32(MemoryLayout<UInt32>.size)
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &bytes, &value) == noErr else { return nil }
        return value
    }

    private func string(_ id: Device, _ selector: AudioObjectPropertySelector) -> String? {
        var address = property(selector)
        var value: Unmanaged<CFString>?
        var bytes = UInt32(MemoryLayout.size(ofValue: value))
        let result = withUnsafeMutablePointer(to: &value) {
            AudioObjectGetPropertyData(id, &address, 0, nil, &bytes, $0)
        }
        guard result == noErr, let value else { return nil }
        return value.takeRetainedValue() as String
    }

    private func describe(_ id: Device) -> Microphone? {
        var streams = property(kAudioDevicePropertyStreams, kAudioDevicePropertyScopeInput)
        var bytes: UInt32 = 0
        guard id != kAudioObjectUnknown,
              AudioObjectGetPropertyDataSize(id, &streams, 0, nil, &bytes) == noErr, bytes > 0,
              number(id, kAudioDevicePropertyDeviceIsAlive) == 1,
              let uid = string(id, kAudioDevicePropertyDeviceUID), !uid.isEmpty,
              let name = string(id, kAudioObjectPropertyName) else { return nil }
        let transport = switch number(id, kAudioDevicePropertyTransportType) {
        case kAudioDeviceTransportTypeUSB: "USB"
        case kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE: "Bluetooth"
        case kAudioDeviceTransportTypeThunderbolt: "Thunderbolt"
        case kAudioDeviceTransportTypeVirtual: "Virtual"
        default: ""
        }
        return Microphone(id: uid, name: name, connection: transport)
    }

    private func devices() throws -> [(Device, Microphone)] {
        var address = property(kAudioHardwarePropertyDevices)
        var bytes: UInt32 = 0
        let error = StudioError("Couldn't read the audio input list. Refresh microphones and try again.")
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &bytes) == noErr else { throw error }
        let stride = MemoryLayout<Device>.stride
        guard bytes > 0 else { return [] }
        guard Int(bytes) % stride == 0 else { throw error }
        var ids = [Device](repeating: 0, count: Int(bytes) / stride)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &bytes, &ids) == noErr else { throw error }
        return ids.prefix(Int(bytes) / stride).compactMap { id in describe(id).map { (id, $0) } }
    }

    func microphones(find: Bool) throws -> MicrophoneList? {
        let inputs = try devices()
        let current = number(system, kAudioHardwarePropertyDefaultInputDevice)
        return MicrophoneList(inputs: inputs.map(\.1), defaultID: inputs.first { $0.0 == current }?.1.id)
    }

    /// Limit routing to this graph's input audio unit. Never change the
    /// system-wide default or other apps' devices.
    func route(_ node: AVAudioInputNode, selected: String?) throws {
        guard let selected else { return }
        guard var device = try devices().first(where: { $0.1.id == selected })?.0 else { throw Microphone.disconnected }
        guard let unit = node.audioUnit,
              AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0,
                                   &device, UInt32(MemoryLayout<Device>.size)) == noErr,
              current(node)?.id == selected else { throw Microphone.mismatch }
    }

    func current(_ node: AVAudioInputNode) -> Microphone? {
        var id = Device(0), bytes = UInt32(MemoryLayout<Device>.size)
        guard let unit = node.audioUnit,
              AudioUnitGetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0,
                                   &id, &bytes) == noErr else { return nil }
        return describe(id)
    }
}
#else
/// iOS exposes the available input ports of an active recording session.
/// Explicit discovery borrows that session only long enough to read the
/// ports. It never creates an input node or starts a capture graph.
@MainActor final class MicrophoneRoutes {
    let needsDiscoveryAccess = true
    private struct SavedSession {
        let category: AVAudioSession.Category
        let mode: AVAudioSession.Mode
        let options: AVAudioSession.CategoryOptions
        let preferred: String?
    }
    private var saved: SavedSession?
    private var active = false

    private func describe(_ port: AVAudioSessionPortDescription) -> Microphone {
        let transport = switch port.portType {
        case .usbAudio: "USB"
        case .headsetMic: "Wired"
        case .bluetoothHFP, .bluetoothLE: "Bluetooth"
        case .lineIn: "Line in"
        default: ""
        }
        return Microphone(id: port.uid, name: port.portName, connection: transport)
    }

    private func activate() throws {
        let session = AVAudioSession.sharedInstance()
        saved = SavedSession(category: session.category, mode: session.mode,
                             options: session.categoryOptions, preferred: session.preferredInput?.uid)
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try session.setActive(true)
        active = true
    }

    func microphones(find: Bool) throws -> MicrophoneList? {
        guard find else { return nil }
        defer { release() }
        try activate()
        let session = AVAudioSession.sharedInstance()
        return MicrophoneList(inputs: (session.availableInputs ?? []).map(describe),
                              defaultID: session.currentRoute.inputs.first?.uid)
    }

    func route(selected: String?) async throws {
        try activate()
        let session = AVAudioSession.sharedInstance()
        guard session.isInputAvailable else { throw StudioError("Connect a microphone and try again.") }
        if let selected {
            guard let port = session.availableInputs?.first(where: { $0.uid == selected }) else {
                throw Microphone.disconnected
            }
            try session.setPreferredInput(port)
        } else if session.preferredInput != nil {
            try session.setPreferredInput(nil)
        }
        // A successful preference request can precede the hardware route
        // change. Never build a capture graph against a fallback port.
        for _ in 0..<25 {
            try Task.checkCancellation()
            if let current = current(), selected == nil || current.id == selected { return }
            try await Task.sleep(for: .milliseconds(40))
        }
        throw Microphone.mismatch
    }

    func current() -> Microphone? {
        guard active else { return nil }
        return AVAudioSession.sharedInstance().currentRoute.inputs.first.map(describe)
    }

    func release() {
        guard let saved else { return }
        let session = AVAudioSession.sharedInstance()
        if active {
            if session.preferredInput?.uid != saved.preferred {
                let previous = session.availableInputs?.first { $0.uid == saved.preferred }
                try? session.setPreferredInput(previous)
            }
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
        }
        try? session.setCategory(saved.category, mode: saved.mode, options: saved.options)
        self.saved = nil
        active = false
    }
}
#endif
