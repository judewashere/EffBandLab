import AVFoundation
import EffBandLabCore
import XCTest
@testable import EffBandLabStudio

@MainActor
final class MicrophoneDeviceTests: XCTestCase {
    private let usb = Microphone(id: "usb-A", name: "Voice interface", connection: "USB")
    private let other = Microphone(id: "usb-B", name: "Voice interface", connection: "USB")

    private func setup(_ input: SyntheticInput) -> Recording {
        Recording(backing: nil, position: 0, looping: false, device: input)
    }

    private func open(_ studio: Studio, _ input: SyntheticInput) throws -> Recording {
        studio.presentRecording(device: input)
        let session = try XCTUnwrap(studio.recording)
        XCTAssertEqual(input.authorizations, 0)
        XCTAssertEqual(input.starts, 0)
        XCTAssertEqual(input.searches, 0)
        return session
    }

    func testExplicitInputSurvivesAcceptedTakeAndIsVerifiedOnNextStart() async throws {
        let studio = Studio()
        let input = try SyntheticInput()
        input.needsDiscoveryAccess = true
        input.available.inputs += [usb, other]
        let first = try open(studio, input)
        first.findMicrophones()
        await first.waitForIdle()
        first.selectMicrophone(usb.id)
        first.start()
        await first.waitForIdle()
        try input.send([Float](repeating: 0.125, count: 12_000))
        first.stop()
        await first.waitForIdle()
        first.use(in: studio)
        await first.waitForIdle()
        XCTAssertTrue(studio.ready)
        XCTAssertNil(studio.recording)
        let next = try SyntheticInput()
        next.needsDiscoveryAccess = true
        next.available.inputs += [other, usb]
        let second = try open(studio, next)
        second.refreshInputs()
        XCTAssertEqual(second.selectedMicrophone, usb)
        XCTAssertFalse(second.searched)
        XCTAssertFalse(second.selectionMissing)
        XCTAssertTrue(second.microphones.inputs.isEmpty)
        XCTAssertEqual(next.authorizations, 0)
        next.forcedRoute = other
        second.start()
        await second.waitForIdle()
        XCTAssertEqual(next.requested, usb.id)
        XCTAssertEqual(second.phase, .ready)
        XCTAssertFalse(next.running)
        XCTAssertNotNil(second.error)
        XCTAssertEqual(second.selectedMicrophone, usb)
        next.forcedRoute = nil
        second.start()
        await second.waitForIdle()
        XCTAssertEqual(second.phase, .recording)
        XCTAssertEqual(second.activeMicrophone, usb)
        XCTAssertEqual(next.searches, 0)
        second.discard()
        studio.recording = nil
        let separateWindow = try open(Studio(), SyntheticInput())
        XCTAssertNil(separateWindow.selectedMicrophone)
    }

    func testRememberedInputBeforeDiscoveryDenialReconnectAndDefault() async throws {
        let studio = Studio()
        let first = try SyntheticInput()
        first.needsDiscoveryAccess = true
        first.available.inputs.append(usb)
        let initial = try open(studio, first)
        initial.findMicrophones()
        await initial.waitForIdle()
        initial.selectMicrophone(usb.id)
        initial.discard()
        studio.recording = nil
        let next = try SyntheticInput()
        next.needsDiscoveryAccess = true
        next.available.inputs.append(other)
        let reopened = try open(studio, next)
        next.permissionError = true
        reopened.findMicrophones()
        await reopened.waitForIdle()
        XCTAssertFalse(reopened.selectionMissing)
        XCTAssertEqual(reopened.selectedMicrophone, usb)
        XCTAssertEqual(reopened.error, "Access denied")
        next.permissionError = false
        reopened.findMicrophones()
        await reopened.waitForIdle()
        XCTAssertTrue(reopened.selectionMissing)
        reopened.start()
        await reopened.waitForIdle()
        XCTAssertEqual(next.starts, 0)
        next.available.inputs.append(usb)
        reopened.findMicrophones()
        await reopened.waitForIdle()
        XCTAssertFalse(reopened.selectionMissing)
        XCTAssertEqual(reopened.selectedMicrophone, usb)
        reopened.selectMicrophone(nil)
        reopened.discard()
        studio.recording = nil
        let defaultInput = try SyntheticInput()
        let reset = try open(studio, defaultInput)
        XCTAssertNil(reset.selectedMicrophone)
        reset.start()
        await reset.waitForIdle()
        XCTAssertNil(defaultInput.requested)
        XCTAssertNotNil(reset.activeMicrophone)
        reset.discard()
        studio.recording = nil
        XCTAssertNil(try open(studio, SyntheticInput()).selectedMicrophone)
    }

    func testPassiveMacRefreshRejectsMissingPreferenceAndRecoversByID() async throws {
        let studio = Studio()
        let input = try SyntheticInput()
        input.available.inputs.append(usb)
        let previous = try open(studio, input)
        previous.refreshInputs()
        previous.selectMicrophone(usb.id)
        studio.recording = nil
        let next = try SyntheticInput()
        next.available.inputs.append(other)
        let session = try open(studio, next)
        session.start()
        await session.waitForIdle()
        XCTAssertTrue(session.selectionMissing)
        XCTAssertEqual(session.selectedMicrophone, usb)
        XCTAssertEqual(next.authorizations, 0)
        XCTAssertEqual(next.starts, 0)
        let renamed = Microphone(id: usb.id, name: "Renamed interface", connection: "USB")
        next.available.inputs.append(renamed)
        session.routeChanged(disconnected: false)
        XCTAssertFalse(session.selectionMissing)
        XCTAssertEqual(session.selectedMicrophone, renamed)
        session.start()
        await session.waitForIdle()
        XCTAssertEqual(session.activeMicrophone, renamed)
        XCTAssertEqual(next.requested, usb.id)
        session.discard()
    }

    func testExplicitDiscoveryOnlyAndNoAutoCapture() async throws {
        let input = try SyntheticInput()
        input.needsDiscoveryAccess = true
        input.available.inputs += [usb, other]
        let session = setup(input)
        session.refreshInputs()
        XCTAssertEqual(session.microphones.inputs.count, 0)
        XCTAssertEqual(input.authorizations, 0)
        XCTAssertEqual(input.searches, 0)
        session.findMicrophones()
        await session.waitForIdle()
        XCTAssertEqual(input.authorizations, 1)
        XCTAssertEqual(input.searches, 1)
        XCTAssertEqual(input.starts, 0)
        XCTAssertFalse(input.running)
        XCTAssertTrue(session.searched)
        XCTAssertEqual(session.phase, .ready)
        XCTAssertEqual(session.microphones.inputs.count, 3)
        XCTAssertNotEqual(session.microphones.label(usb), session.microphones.label(other))
        XCTAssertNil(session.selectedMicrophone)
        session.selectMicrophone(other.id)
        XCTAssertEqual(input.starts, 0)
        session.start()
        await session.waitForIdle()
        XCTAssertEqual(input.requested, other.id)
        XCTAssertEqual(session.activeMicrophone, other)
        XCTAssertTrue(input.running)
        session.discard()
        XCTAssertFalse(input.running)
        XCTAssertNil(input.currentMicrophone)
    }

    func testDiscoveryCancelledAndDenied() async throws {
        let input = try SyntheticInput()
        input.needsDiscoveryAccess = true
        input.permissionError = true
        let session = setup(input)
        session.findMicrophones()
        await session.waitForIdle()
        XCTAssertEqual(session.error, "Access denied")
        XCTAssertEqual(input.searches, 0)
        XCTAssertFalse(session.searched)
        input.permissionError = false
        input.waitForPermission = true
        session.findMicrophones()
        for _ in 0..<100 where input.prompt == nil { await Task.yield() }
        let permission = try XCTUnwrap(input.prompt)
        session.interrupt()
        permission.resume()
        input.prompt = nil
        await session.waitForIdle()
        XCTAssertEqual(session.phase, .ready)
        XCTAssertEqual(input.searches, 0)
        XCTAssertEqual(input.starts, 0)
    }

    func testDefaultAndHotplugRetainStableSelection() async throws {
        let input = try SyntheticInput()
        let session = setup(input)
        session.refreshInputs()
        XCTAssertEqual(session.microphones.inputs.count, 1)
        input.available.inputs.append(usb)
        session.routeChanged(disconnected: false)
        XCTAssertEqual(session.microphones.inputs.count, 2)
        session.selectMicrophone(usb.id)
        input.available.inputs.removeLast()
        input.available.inputs.append(other)
        session.routeChanged(disconnected: true)
        XCTAssertTrue(session.selectionMissing)
        session.start()
        await session.waitForIdle()
        XCTAssertEqual(session.phase, .ready)
        XCTAssertNotNil(session.error)
        XCTAssertEqual(input.starts, 0)
        XCTAssertEqual(input.authorizations, 0)
        XCTAssertEqual(session.selectedMicrophone, usb)
        input.available.inputs.insert(usb, at: 0)
        session.routeChanged(disconnected: false)
        XCTAssertFalse(session.selectionMissing)
        XCTAssertNil(session.error)
        XCTAssertEqual(session.selectedMicrophone, usb)
        session.selectMicrophone(nil)
        session.start()
        await session.waitForIdle()
        XCTAssertNil(input.requested)
        XCTAssertEqual(session.activeMicrophone?.id, input.available.defaultID)
        session.discard()
    }

    func testUnexpectedFallbackBeforeAndDuringTake() async throws {
        let input = try SyntheticInput()
        input.available.inputs.append(usb)
        let session = setup(input)
        session.refreshInputs()
        session.selectMicrophone(usb.id)
        input.forcedRoute = input.available.inputs[0]
        session.start()
        await session.waitForIdle()
        XCTAssertEqual(session.phase, .ready)
        XCTAssertFalse(input.running)
        XCTAssertNil(session.take)
        XCTAssertNotNil(session.error)
        input.forcedRoute = nil
        session.start()
        await session.waitForIdle()
        XCTAssertEqual(session.phase, .recording)
        XCTAssertEqual(session.activeMicrophone, usb)
        try input.send([0.125, -0.125, 0.75, 0.0125])
        session.routeChanged(disconnected: false)
        XCTAssertEqual(session.phase, .recording)
        input.currentMicrophone = other
        session.routeChanged(disconnected: false)
        await session.waitForIdle()
        XCTAssertFalse(input.running)
        XCTAssertEqual(session.phase, .review)
        XCTAssertEqual(session.take?.audio.frames, 4)
        XCTAssertEqual(session.activeMicrophone, usb)
        XCTAssertNotNil(session.note)
        XCTAssertEqual(input.starts, 2)
    }

    func testFourChannelPlanarInterfaceTakesFirstTwo() throws {
        let input = try RecordingBuffer(rate: 48_000, channels: 2, maxFrames: 100, interfaceChannels: 4)
        let layout = try XCTUnwrap(AVAudioChannelLayout(layoutTag: kAudioChannelLayoutTag_Quadraphonic))
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 48_000, channelLayout: layout))
        let block = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 100))
        block.frameLength = 100
        let planes = try XCTUnwrap(block.floatChannelData)
        for i in 0..<4 {
            for j in 0..<100 { planes[i][j] = Float(i + 1) / 8 }
        }
        var timestamp = AudioTimeStamp()
        XCTAssertEqual(input.receiver()(&timestamp, 100, block.audioBufferList), noErr)
        let audio = try input.finish()
        XCTAssertEqual(ebl_audio_channel(audio.handle, 0)[99], 0.125)
        XCTAssertEqual(ebl_audio_channel(audio.handle, 1)[99], 0.25)
    }
}
