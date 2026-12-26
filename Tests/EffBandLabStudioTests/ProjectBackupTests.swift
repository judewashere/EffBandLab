import Foundation
import XCTest
@testable import EffBandLabStudio

@MainActor
final class ProjectBackupTests: XCTestCase {
    private func temporary() throws -> URL {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: false)
        addTeardownBlock { try? FileManager.default.removeItem(at: base) }
        return base
    }

    private func gain(_ db: Double, bypass: Bool = false) -> FXStage {
        FXStage(slug: "gain", bypass: bypass, values: [1, db, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0])
    }

    private func fixture(_ name: String = "Apple fixture", frames: Int = 2400) throws -> ProjectBackup {
        func pcm(_ left: Float, _ right: Float, _ frames: Int, _ rate: Double) throws -> StereoPCM {
            try StereoPCM(left: .init(repeating: left, count: frames), right: .init(repeating: right, count: frames), rate: rate)
        }
        let track = try Track(pcm(0.125, -0.25, frames, 24000), title: "Backing", channels: 2)
        var first = StudioLayer(track, inserts: [gain(-3), gain(1, bypass: true)])
        first.muted = true
        var second = StudioLayer(track, inserts: first.inserts)
        second.title = "Backing copy"
        second.level = -6
        second.pan = 0.3
        second.offset = 120
        second.solo = true
        let state = try Arrangement(restoring: [first, second], selected: 1, dryGain: -2.5)
        let reference = try Reference(title: "Reference", audio: pcm(0.0625, -0.125, 1600, 16000))
        return ProjectBackup(name: name, arrangement: state, controls: Controls(fx: [gain(-4)]), reference: reference)
    }

    private func check(_ project: ProjectBackup, web: Bool) throws {
        let state = project.arrangement
        let selected = try XCTUnwrap(state.selected)
        let first = try XCTUnwrap(state.layers.first)
        XCTAssertEqual(project.name, web ? "Web fixture" : "Apple fixture")
        XCTAssertEqual(state.inputGain, -2.5)
        XCTAssertEqual(state.layers.count, 2)
        XCTAssertEqual(state.rate, 24000)
        XCTAssertEqual(state.active, state.layers.last?.id)
        XCTAssertEqual(selected.audio.frames, web ? 1128 : 2400)
        XCTAssertEqual(selected.offset, 120)
        XCTAssertEqual(first.audio.frames, web ? 1200 : 2400)
        XCTAssertEqual(selected.pan, 0.3)
        XCTAssertEqual(selected.level, -6)
        XCTAssertTrue(selected.solo)
        XCTAssertTrue(first.muted)
        XCTAssertEqual(selected.title, "Backing copy")
        XCTAssertEqual(first.title, "Backing")
        XCTAssertEqual(first.inserts, [gain(-3), gain(1, bypass: true)])
        XCTAssertEqual(selected.inserts, [gain(-3, bypass: web), gain(1, bypass: true)])
        XCTAssertEqual(project.controls, Controls(fx: [gain(-4)]))
        if web {
            XCTAssertEqual(selected.bypassedRack, first.inserts)
            XCTAssertTrue(selected.originalRegion?.audio === first.audio)
            XCTAssertEqual(selected.originalRegion?.start, 60)
            XCTAssertEqual(selected.originalRegion?.end, 12)
        } else { XCTAssertTrue(selected.asset === first.asset) }
        let backing = try SamplePlanes(first.audio)
        let copy = try SamplePlanes(selected.audio)
        XCTAssertEqual(backing.left[300], 0.125)
        XCTAssertEqual(copy.right[50], -0.25)
        let reference = try XCTUnwrap(project.reference)
        XCTAssertEqual(reference.title, "Reference")
        XCTAssertEqual(reference.channels, web ? 1 : 2)
        XCTAssertEqual(reference.audio.frames, 1600)
        XCTAssertEqual(reference.audio.rate, 16000)
        let referencePCM = try SamplePlanes(reference.audio)
        XCTAssertEqual(referencePCM.left[10], 0.0625)
        XCTAssertEqual(referencePCM.right[200], web ? 0.0625 : -0.125)
    }

    private func parts(_ data: Data) -> (table: Data, audio: Data) {
        let n = data.withUnsafeBytes { Int(UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: 8, as: UInt32.self))) }
        return (data.subdata(in: 16..<(16 + n)), data.subdata(in: (16 + n)..<data.count))
    }

    private func pack(_ table: Data, _ audio: Data) -> Data {
        var count = UInt32(table.count).littleEndian
        var sum = ProjectArchive.crc(table).littleEndian
        return Data("EBLPROJ1".utf8) + Data(bytes: &count, count: 4) + Data(bytes: &sum, count: 4) + table + audio
    }

    private func compare(_ a: URL, _ b: URL) throws {
        let x = parts(try Data(contentsOf: a)), y = parts(try Data(contentsOf: b))
        let first = try XCTUnwrap(JSONSerialization.jsonObject(with: x.table) as? NSDictionary)
        let second = try XCTUnwrap(JSONSerialization.jsonObject(with: y.table) as? NSDictionary)
        XCTAssertEqual(first, second)
        XCTAssertEqual(x.audio, y.audio)
    }

    func testProjectRoundTripAndOptionalWebInterchange() async throws {
        let base = try temporary()
        let apple = base.appendingPathComponent("apple.eblproj")
        XCTAssertEqual(ProjectArchive.crc(Data("123456789".utf8)), 0xcbf43926)
        try ProjectArchive.write(fixture(), to: apple)
        let original = try Data(contentsOf: apple)
        XCTAssertThrowsError(try ProjectArchive.write(fixture("Another"), to: apple))
        XCTAssertEqual(try Data(contentsOf: apple), original)
        try check(ProjectArchive.read(apple), web: false)
        let settings = TempoGrid.Settings(bpm: 137, beats: 7, division: 4, snap: false, countIn: 2)
        var tempo = try fixture()
        tempo.tempo = settings
        let withTempo = base.appendingPathComponent("apple-tempo.eblproj")
        try ProjectArchive.write(tempo, to: withTempo)
        let decoded = try ProjectArchive.read(withTempo)
        try check(decoded, web: false)
        XCTAssertEqual(decoded.tempo, settings)
        XCTAssertEqual(try ProjectArchive.read(apple).tempo, TempoGrid().settings)
        guard let folder = ProcessInfo.processInfo.environment["EBL_PORTABLE_FIXTURES"] else { return }
        let output = URL(fileURLWithPath: folder, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try original.write(to: output.appendingPathComponent("apple.eblproj"), options: .atomic)
        try Data(contentsOf: withTempo).write(to: output.appendingPathComponent("apple-tempo.eblproj"), options: .atomic)
        let webURL = output.appendingPathComponent("web.eblproj")
        let web = try ProjectArchive.read(webURL)
        try check(web, web: true)
        let resaved = base.appendingPathComponent("resaved.eblproj")
        try ProjectArchive.write(web, to: resaved)
        try check(ProjectArchive.read(resaved), web: true)
        try compare(webURL, resaved)
        let webTempo = output.appendingPathComponent("web-tempo.eblproj")
        if FileManager.default.fileExists(atPath: webTempo.path) {
            let other = try ProjectArchive.read(webTempo)
            XCTAssertEqual(other.tempo, settings)
            try check(other, web: true)
            let restored = base.appendingPathComponent("resaved-tempo.eblproj")
            try ProjectArchive.write(other, to: restored)
            try compare(webTempo, restored)
        }
    }

    func testInvalidTempoRejectedEvenWithValidChecksum() async throws {
        var project = try fixture()
        project.tempo = .init(bpm: 137, beats: 7, division: 4, snap: false, countIn: 2)
        let url = try temporary().appendingPathComponent("tempo.eblproj")
        try ProjectArchive.write(project, to: url)
        let (table, audio) = parts(try Data(contentsOf: url))
        let text = String(decoding: table, as: UTF8.self)
        for (from, to) in [
            (#""version":2"#, #""version":1"#), (#""version":2"#, #""version":3"#),
            (#""bpm":137"#, #""bpm":29"#), (#""bpm":137"#, #""bpm":300.1"#),
            (#""beats":7"#, #""beats":13"#), (#""beats":7"#, #""beats":0"#),
            (#""division":4"#, #""division":3"#), (#""snap":false"#, #""snap":0"#),
            (#""countIn":2"#, #""countIn":3"#), (#""countIn":2"#, #""countIn":2,"countIn":1"#),
        ] {
            let mutated = text.replacingOccurrences(of: from, with: to)
            XCTAssertNotEqual(text, mutated)
            try pack(Data(mutated.utf8), audio).write(to: url)
            XCTAssertThrowsError(try ProjectArchive.read(url))
        }
    }

    func testRejectsCorruptionDuplicatesInvalidTypesAndUnsafeLengths() async throws {
        let url = try temporary().appendingPathComponent("bad.eblproj")
        try ProjectArchive.write(fixture(), to: url)
        let valid = try Data(contentsOf: url)
        let (table, audio) = parts(valid)
        let text = try XCTUnwrap(String(data: table, encoding: .utf8))
        func reject(_ broken: Data, line: UInt = #line) throws {
            try broken.write(to: url)
            XCTAssertThrowsError(try ProjectArchive.read(url), line: line)
        }
        try reject(valid.prefix(15))
        try reject(valid.dropLast())
        try reject(valid + Data([0]))
        for i in [0, 8, 12, 151, valid.count - 1] {
            var broken = valid
            broken[i] ^= 1
            try reject(broken)
        }
        var huge = valid
        huge.replaceSubrange(8..<12, with: [255,255,255,255])
        try reject(huge)
        try reject(pack(Data([0xef, 0xbb, 0xbf]) + table, audio))
        try reject(pack(Data((text.dropLast() + ",}").utf8), audio))
        for (from, to) in [
            (#""version":1"#, #""version":2"#),
            (#""version":1"#, #""version":1,"v\u0065rsion":1"#),
            (#""version":1"#, #""version":1,"missing":null"#),
            (#""active":1"#, #""active":-1"#),
            (#""active":1"#, #""active":2"#),
            (#""channels":2"#, #""channels":3"#),
            (#""frames":2400"#, #""frames":9999999999999999"#),
            (#""fxBypass":false"#, #""fxBypass":0"#),
            (#""autoGain":true"#, #""autoGain":null"#),
            (#""matchAmount":70"#, #""matchAmount":1e500"#),
            (#""offset":120"#, #""offset":9223372036854775807"#),
            (#""trimStart":0"#, #""trimStart":2400"#),
            (#""trimEnd":0"#, #""trimEnd":-1"#),
            (#""dryGain":-2.5"#, #""dryGain":21"#),
            (#""gainDb":-6"#, #""gainDb":-61"#),
            (#""pan":0.3"#, #""pan":1.1"#),
            (#""rate":24000"#, #""rate":7999"#),
            (#""source":1"#, #""source":0"#),
            (#""source":0"#, #""source":-1"#),
            (#""profile":0"#, #""profile":99"#),
            (#""slug":"gain""#, #""slug":"a/b""#),
            (#""name":"Backing""#, #""name":"Bad\nName""#),
            (#""name":"Apple fixture""#, #""name":"""#),
        ] {
            let updated = text.replacingOccurrences(of: from, with: to)
            XCTAssertNotEqual(text, updated, from)
            try reject(pack(Data(updated.utf8), audio))
        }
        // Recompute both checksums so only the finite-audio rule can fail.
        for value in [Float.nan, Float.infinity, -Float.infinity] {
            var data = audio
            var bits = value.bitPattern.littleEndian
            data.replaceSubrange(0..<4, with: Data(bytes: &bits, count: 4))
            let n = 2400 * 8
            let changed = text.replacingOccurrences(of: String(ProjectArchive.crc(audio.prefix(n))),
                                                   with: String(ProjectArchive.crc(data.prefix(n))))
            try reject(pack(Data(changed.utf8), data))
        }
    }

    func testFiniteOutliersAndMultiBlockPCMKeepEveryByte() async throws {
        let folder = try temporary()
        let input = folder.appendingPathComponent("loud.eblproj")
        let output = folder.appendingPathComponent("copy.eblproj")
        let count = 66_001
        try ProjectArchive.write(fixture(frames: count), to: input)
        let normal = try ProjectArchive.read(input)
        XCTAssertFalse(normal.boundedPlayback)
        let (table, audio) = parts(try Data(contentsOf: input))
        var data = audio
        for (i, value) in [Float(-100), .greatestFiniteMagnitude, -0.0, .leastNonzeroMagnitude].enumerated() {
            var bits = value.bitPattern.littleEndian
            data.replaceSubrange(i * 4..<(i * 4 + 4), with: Data(bytes: &bits, count: 4))
        }
        let n = count * 8
        let changed = String(decoding: table, as: UTF8.self)
            .replacingOccurrences(of: String(ProjectArchive.crc(audio.prefix(n))),
                                  with: String(ProjectArchive.crc(data.prefix(n))))
        try pack(Data(changed.utf8), data).write(to: input)
        let project = try ProjectArchive.read(input)
        XCTAssertTrue(project.boundedPlayback)
        let pcm = try SamplePlanes(XCTUnwrap(project.arrangement.selected?.audio))
        XCTAssertEqual(pcm.left[0], -64)
        XCTAssertEqual(pcm.left[1], 64)
        try ProjectArchive.write(project, to: output)
        try compare(input, output)
    }

    func testManualSnapshotsRotateSafelyAndGuardAgainstStaleWindows() async throws {
        let parent = try temporary(), store = parent.appendingPathComponent("Snapshots")
        let files = ProjectFiles(directory: store)
        let empty = try await files.list()
        XCTAssertTrue(empty.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.path))
        let first = try await files.save(fixture("First"), replacing: empty)
        XCTAssertEqual(first.count, 1)
        let second = try await files.save(fixture("Second"), replacing: first)
        XCTAssertEqual(second.count, 2)
        do {
            _ = try await files.save(fixture("Obsolete"), replacing: first)
            XCTFail("A stale save replaced a newer generation")
        } catch is StudioError {}
        do {
            try await files.clear(first)
            XCTFail("A stale clear removed a newer generation")
        } catch is StudioError {}
        let before = try await files.list()
        XCTAssertEqual(before, second)
        let third = try await files.save(fixture("Third"), replacing: second)
        let latest = try await files.read(third[0]), prior = try await files.read(third[1])
        XCTAssertEqual(latest.name, "Third")
        XCTAssertEqual(prior.name, "Second")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: store.path).count, 2)
        let preserved = store.appendingPathComponent("unrelated.txt")
        try Data([1, 2, 3]).write(to: preserved)
        try await files.clear(third)
        let missing = try await files.list()
        XCTAssertTrue(missing.isEmpty)
        XCTAssertEqual(try Data(contentsOf: preserved), Data([1, 2, 3]))
    }

    func testRestoreReviewCancellationUndoAndExplicitStorage() async throws {
        let folder = try temporary(), store = folder.appendingPathComponent("Local")
        let files = ProjectFiles(directory: store)
        let source = folder.appendingPathComponent("portable.eblproj")
        try ProjectArchive.write(fixture(), to: source)
        let bytes = try Data(contentsOf: source)
        let output = SilentOutput()
        let studio = try await output.load(SilentOutput.source(2000, rate: 24000))
        studio.arrange(.duplicate)
        await studio.waitForIdle()
        let state = studio.arrangement
        let earlier = try XCTUnwrap(studio.track)
        studio.presentBackups(files: files)
        let session = try XCTUnwrap(studio.backups)
        await session.waitForIdle()
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.path))
        session.open(source)
        await session.waitForIdle()
        XCTAssertNotNil(session.preview)
        XCTAssertEqual(studio.arrangement, state)
        session.restore(in: studio)
        session.cancel()
        await session.waitForIdle()
        XCTAssertEqual(studio.arrangement, state)
        XCTAssertTrue(studio.track?.audio === earlier.audio)
        XCTAssertNotNil(studio.previousRecording)
        session.goBack()
        await session.waitForIdle()
        let corrupted = folder.appendingPathComponent("bad.eblproj")
        try bytes.dropLast().write(to: corrupted)
        session.open(corrupted)
        await session.waitForIdle()
        XCTAssertNotNil(session.error)
        XCTAssertNil(session.preview)
        XCTAssertTrue(studio.track?.audio === earlier.audio)
        session.snapshot()
        await session.waitForIdle()
        XCTAssertEqual(session.snapshots.count, 1)
        session.saveFile()
        await session.waitForIdle()
        let staged = try XCTUnwrap(session.export?.url)
        XCTAssertEqual(staged.pathExtension, "eblproj")
        XCTAssertEqual(try ProjectArchive.read(staged).arrangement.layers.count, 2)
        session.exported(nil)
        XCTAssertFalse(FileManager.default.fileExists(atPath: staged.path))
        session.open(source)
        await session.waitForIdle()
        session.restore(in: studio)
        await session.waitForIdle()
        XCTAssertNil(session.error)
        XCTAssertNil(studio.backups)
        XCTAssertTrue(studio.ready)
        XCTAssertEqual(studio.track?.title, "Apple fixture")
        XCTAssertEqual(studio.currentAutoGain, -2.5)
        XCTAssertEqual(studio.arrangement.active, studio.arrangement.layers.last?.id)
        XCTAssertEqual(studio.controls.fx, [gain(-4)])
        XCTAssertEqual(studio.reference?.audio.frames, 1600)
        XCTAssertEqual(studio.controls.matchAmount, 70)
        XCTAssertNotNil(studio.mix?.pausedMatch)
        XCTAssertEqual(studio.mix?.settings.match_enabled, 0)
        XCTAssertFalse(output.running)
        XCTAssertNil(studio.previousRecording)
        XCTAssertEqual(bytes, try Data(contentsOf: source))
        let emptyStudio = Studio(output: SilentOutput())
        emptyStudio.load(source)
        let fresh = try XCTUnwrap(emptyStudio.backups)
        await fresh.waitForIdle()
        XCTAssertNil(emptyStudio.track)
        fresh.restore(in: emptyStudio)
        await fresh.waitForIdle()
        XCTAssertTrue(emptyStudio.ready)
        XCTAssertEqual(emptyStudio.arrangement.layers.count, 2)
    }

    func testExportNamesDoNotExposePaths() async throws {
        for (input, expected) in [
            ("/private/example/session.wav", "session.wav"),
            (#"C:\recordings\Take 1"#, "Take 1"),
            ("../../folder/Audio", "Audio"),
            ("Session / Mix", "Session / Mix"),
            ("Room / B / C", "Room / B / C"),
            ("A \\ B", "A \\ B"),
            ("/private/Studio / Take 1", "Take 1"),
            ("  \n  ", "Fallback"),
            ("🎙️\nRevised", "🎙️ Revised")
        ] {
            XCTAssertEqual(ProjectArchive.clean(input, fallback: "Fallback"), expected)
        }
        let file = try ProjectFile(fixture("Room / B / C"))
        XCTAssertEqual(file.name, "Room _ B _ C")
        XCTAssertEqual(try ProjectArchive.read(file.url).name, "Room / B / C")
        XCTAssertLessThanOrEqual(ProjectArchive.clean(String(repeating: "🎙️", count: 800), fallback: "-").utf8.count, 1024)
    }

    func testMixedRateSourceTrimsAndWholeRackMasksRoundTripThroughStudio() async throws {
        let folder = try temporary()
        let file = folder.appendingPathComponent("mixed.eblproj")
        try ProjectArchive.write(fixture(), to: file)
        let (table, data) = parts(try Data(contentsOf: file))
        let text = String(decoding: table, as: UTF8.self)
            .replacingOccurrences(of: #""sampleRate":24000"#, with: #""sampleRate":12000"#)
            .replacingOccurrences(of: #""trimStart":0"#, with: #""trimStart":17"#)
            .replacingOccurrences(of: #""trimEnd":0"#, with: #""trimEnd":3"#)
            .replacingOccurrences(of: #""fxBypass":false"#, with: #""fxBypass":true"#)
        try pack(Data(text.utf8), data).write(to: file)
        let files = ProjectFiles(directory: folder.appendingPathComponent("Snapshots"))
        let studio = Studio(output: SilentOutput())
        studio.presentBackups(opening: file, files: files)
        let session = try XCTUnwrap(studio.backups)
        await session.waitForIdle()
        XCTAssertNil(session.error)
        session.restore(in: studio)
        await session.waitForIdle()
        XCTAssertNil(session.error)
        let first = try XCTUnwrap(studio.arrangement.layers.first)
        let second = try XCTUnwrap(studio.arrangement.selected)
        XCTAssertTrue(first.asset === second.asset)
        XCTAssertEqual(first.originalRegion?.audio.frames, 2400)
        XCTAssertEqual(first.originalRegion?.audio.rate, 12_000)
        XCTAssertEqual(first.audio.rate, 24_000)
        XCTAssertEqual(first.audio.frames, 4760)
        XCTAssertEqual(studio.track?.audio.frames, 4880)
        XCTAssertEqual(first.enabled.count, 0)
        XCTAssertEqual(studio.controls.activeFX, [])
        XCTAssertEqual(studio.currentAutoGain, -2.5)
        studio.presentBackups(files: files)
        let saving = try XCTUnwrap(studio.backups)
        await saving.waitForIdle()
        saving.saveFile()
        await saving.waitForIdle()
        let saved = try XCTUnwrap(saving.export?.url)
        try compare(file, saved)
        saving.exported(nil)
        studio.backups = nil
        try studio.edit(.bypass(0, false), on: .track)
        try studio.edit(.bypass(0, false), on: .master)
        await studio.waitForIdle()
        XCTAssertNil(studio.arrangement.selected?.bypassedRack)
        XCTAssertEqual(studio.arrangement.layers.first?.bypassedRack, [gain(-3), gain(1, bypass: true)])
        studio.presentBackups(files: files)
        XCTAssertNil(studio.backups?.current?.bypassedMaster)
        await studio.backups?.waitForIdle()
        studio.backups = nil
    }

    func testFailedSnapshotCommitRetainsGoodCopiesAndCleansTemporaryFile() async throws {
        let folder = try temporary()
        let files = ProjectFiles(directory: folder)
        let first = try await files.save(fixture("First"), replacing: [])
        let second = try await files.save(fixture("Second"), replacing: first)
        let collision = folder.appendingPathComponent("3.eblproj", isDirectory: true)
        try FileManager.default.createDirectory(at: collision, withIntermediateDirectories: false)
        do {
            _ = try await files.save(fixture("Never committed"), replacing: second)
            XCTFail("Replacing a directory should have failed")
        } catch {}
        let rows = try await files.list()
        XCTAssertEqual(rows, second)
        let latest = try await files.read(rows[0]), previous = try await files.read(rows[1])
        XCTAssertEqual(latest.name, "Second")
        XCTAssertEqual(previous.name, "First")
        let entries = try FileManager.default.contentsOfDirectory(atPath: folder.path)
        XCTAssertEqual(Set(entries), ["1.eblproj", "2.eblproj", "3.eblproj"])
        let session = BackupSession(current: nil, files: files)
        session.report(CocoaError(.fileWriteOutOfSpace))
        XCTAssertTrue(session.error?.contains("storage") == true)
    }
}
