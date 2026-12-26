import Foundation
import XCTest
@testable import EffBandLabStudio

@MainActor final class StudioGuideTests: XCTestCase {
    func testBundledOfficialLogoLocalNoticesAndSupportDestination() async throws {
        let image = try XCTUnwrap(StudioSupport.mark)
        XCTAssertEqual(image.width, 294)
        XCTAssertEqual(image.height, 288)
        XCTAssertEqual(StudioSupport.repository.absoluteString, "https://github.com/judewashere/EffBandLab")
        XCTAssertEqual(StudioSupport.coffee.absoluteString, "https://buymeacoffee.com/judealxnder")
        let url = try XCTUnwrap(CompressedWriter.resources.url(forResource: "ThirdPartyNotices",
                                                               withExtension: "txt", subdirectory: "Codecs"))
        let notices = try String(contentsOf: url, encoding: .utf8)
        XCTAssertTrue(notices.contains("MIT License"))
        XCTAssertTrue(notices.contains("EffBandLab"))
    }

    func testAllTopicsCanBeFoundAndRelatedLinksResolve() async {
        let topics = GuideTopic.index
        XCTAssertGreaterThanOrEqual(topics.count, 22)
        XCTAssertEqual(Set(topics.map(\.id)).count, topics.count)
        XCTAssertEqual(GuideTopic.matching("  \t "), topics)
        for topic in topics {
            XCTAssertFalse(topic.summary.isEmpty)
            XCTAssertFalse(topic.icon.isEmpty)
            XCTAssertGreaterThanOrEqual(topic.steps.count, 3)
            XCTAssertEqual(Set(topic.steps.map(\.title)).count, topic.steps.count)
            XCTAssertNotNil(topic.next, topic.id)
            XCTAssertNotEqual(topic.next, topic)
            XCTAssertTrue(GuideTopic.matching(topic.title).contains(topic), topic.id)
        }
        for (words, result) in [
            ("PWA autosave", "web"), ("metronome bpm", "tempo"), ("mIcRoPhOnE", "recording"),
            ("BandLab project stems", "bandlab-project"), ("MIDI mixdown", "bandlab-project"),
            ("deesser", "processors"), ("pitch shift", "processors"), ("count-in", "tempo"),
            ("WAV ZIP", "stems"), ("snapshots", "backups"), ("JSON BandLab", "bandlab"),
            ("ADSR", "instrument"), ("comp takes", "takes"), ("crossfade", "timeline"),
            ("LUFS", "meters"), ("silence", "troubleshooting")
        ] {
            XCTAssertTrue(GuideTopic.matching(words).map(\.id).contains(result), words)
        }
        XCTAssertTrue(GuideTopic.matching("a5b7nonexistent").isEmpty)
        for effect in FXKind.all {
            XCTAssertTrue(GuideTopic.matching(effect.name).contains(.processors), effect.name)
        }
        for profile in SoundProfile.all {
            XCTAssertTrue(GuideTopic.matching(profile.name).contains(.profiles), profile.name)
        }
    }
}
