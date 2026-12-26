import XCTest

@MainActor
final class StudioUI: XCTestCase {
    func testVocalAndPresets() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let name = "Wave " + String(UUID().uuidString.prefix(5))
        func shot(_ label: String) {
            let take = XCTAttachment(screenshot: app.screenshot())
            take.name = label
            take.lifetime = .keepAlways
            add(take)
        }
        @discardableResult func touch(_ label: String) -> XCUIElement {
            let button = app.buttons[label].firstMatch
            if !button.waitForExistence(timeout: 10) { print(app.debugDescription) }
            XCTAssertTrue(button.exists, "Missing " + label)
            button.tap()
            return button
        }
        func checkRecord(_ label: String) {
            let record = app.buttons["studio.record"].firstMatch
            XCTAssertTrue(record.waitForExistence(timeout: 10))
            XCTAssertTrue(record.isHittable, "Record must be visible without opening a menu")
            touch("studio.record")
            let start = app.buttons["record.start"].firstMatch
            XCTAssertTrue(start.waitForExistence(timeout: 10))
            XCTAssertTrue(start.isHittable)
            let microphone = app.descendants(matching: .any)["record.microphone"].firstMatch
            XCTAssertTrue(microphone.waitForExistence(timeout: 5))
            XCTAssertTrue(microphone.isHittable)
            let find = app.buttons["record.devices.refresh"].firstMatch
            XCTAssertTrue(find.exists && find.isHittable)
            // Discovery and capture both require an explicit tap. This test
            // only inspects the controls, with no system permission request.
            shot(label)
            touch("record.cancel")
            XCTAssertTrue(start.waitForNonExistence(timeout: 5))
        }
        XCTAssertTrue(app.buttons["Try vocal demo"].waitForExistence(timeout: 15))
        shot("01-Home")
        // The guide and credits are local. Check both support links
        // without opening a browser or contacting an external service.
        XCTAssertTrue(app.descendants(matching: .any)["studio.coffee"].firstMatch.exists)
        XCTAssertTrue(app.descendants(matching: .any)["studio.source"].firstMatch.exists)
        touch("guide.open")
        touch("guide.licenses")
        XCTAssertTrue(app.staticTexts["Credits and licenses"].firstMatch.waitForExistence(timeout: 5))
        touch("source.done")
        XCTAssertTrue(app.textFields["guide.search"].firstMatch.waitForExistence(timeout: 6))
        shot("01b-Guide")
        touch("guide.topic.start")
        XCTAssertTrue(app.buttons["guide.all"].firstMatch.waitForExistence(timeout: 5))
        shot("01c-GuideStart")
        touch("guide.done")
        checkRecord("01a-Record")
        touch("backup.open")
        let restoreFile = app.buttons["backup.restore"].firstMatch
        XCTAssertTrue(restoreFile.waitForExistence(timeout: 8))
        XCTAssertTrue(restoreFile.isHittable)
        XCTAssertFalse(app.buttons["backup.save"].exists)
        touch("backup.done")
        XCTAssertTrue(restoreFile.waitForNonExistence(timeout: 5))
        touch("Try vocal demo")
        let master = app.buttons["Master"].firstMatch
        XCTAssertTrue(master.waitForExistence(timeout: 15))
        let ready = app.buttons["Export master"].firstMatch
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        shot("02-Demo")
        touch("tempo.open")
        XCTAssertTrue(app.textFields["tempo.bpm"].firstMatch.waitForExistence(timeout: 6))
        shot("02b-Tempo")
        touch("tempo.done")
        touch("tempo.grid")
        XCTAssertTrue(app.buttons["tempo.grid"].firstMatch.isSelected)
        touch("studio.timeline")
        let closeTimeline = app.buttons["timeline.close"].firstMatch
        XCTAssertTrue(closeTimeline.waitForExistence(timeout: 12))
        XCTAssertTrue(app.buttons["timeline.play"].firstMatch.exists)
        shot("02c-Timeline")
        let undoClip = app.buttons["timeline.undo"].firstMatch
        XCTAssertFalse(undoClip.isEnabled)
        touch("timeline.duplicate")
        XCTAssertTrue(undoClip.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        shot("02d-DuplicateClip")
        undoClip.tap()
        XCTAssertTrue(undoClip.wait(for: \.isEnabled, toEqual: false, timeout: 5))
        closeTimeline.tap()
        XCTAssertTrue(closeTimeline.waitForNonExistence(timeout: 8))
        touch("tempo.grid")
        checkRecord("02a-Overdub")
        XCTAssertTrue(ready.isEnabled)
        touch("Original")
        XCTAssertTrue(app.buttons["Original"].firstMatch.isSelected)
        touch("Master")
        XCTAssertTrue(master.isSelected)
        touch("My presets")
        touch("Save as new")
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(name)
        shot("03-Save")
        touch("Save")
        XCTAssertTrue(app.buttons["Recall " + name].firstMatch.waitForExistence(timeout: 8))
        shot("04-Saved")
        touch("Import from BandLab")
        let input = app.textViews.firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 6))
        input.tap()
        input.typeText(#"{"name":"Air FX","effects":[{"slug":"threeBandEq","params":{"highGain":4}}]}"#)
        touch("Review preset")
        let apply = app.buttons["Save & apply"].firstMatch
        if !apply.waitForExistence(timeout: 10) { print(app.debugDescription) }
        XCTAssertTrue(app.staticTexts["EQ3-M"].waitForExistence(timeout: 5))
        shot("04a-Review-FX")
        touch("Save & apply")
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        shot("04b-Active-FX")
        app.terminate()
        app.launch()
        touch("My presets")
        XCTAssertTrue(app.buttons["Recall Air FX"].firstMatch.waitForExistence(timeout: 10))
        touch("Recall " + name)
        touch("Test signal")
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        shot("05-Recalled")
        // Verify independent racks and sampler setup silently. Neither the
        // keyboard nor transport is triggered by these control checks.
        touch("fx.track")
        touch("fx.effect.5")
        XCTAssertTrue(app.buttons["Duplicate"].firstMatch.waitForExistence(timeout: 5))
        shot("05a-Track-FX")
        touch("fx.done")
        touch("fx.master")
        XCTAssertTrue(app.buttons["fx.effect.8"].firstMatch.waitForExistence(timeout: 5))
        shot("05b-Master-FX")
        touch("fx.done")
        touch("sampler.open")
        XCTAssertTrue(app.buttons["sampler.record"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["sampler.apply"].firstMatch.isHittable)
        XCTAssertTrue(app.buttons["sampler.layer"].firstMatch.isHittable)
        XCTAssertTrue(app.textFields["sampler.In"].firstMatch.exists)
        XCTAssertTrue(app.textFields["sampler.Out"].firstMatch.exists)
        shot("05c-Sampler")
        touch("sampler.cancel")
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        touch("layers.open")
        XCTAssertTrue(app.buttons["layers.add"].firstMatch.waitForExistence(timeout: 5))
        touch("layers.duplicate")
        let second = app.buttons["layers.select.1"].firstMatch
        XCTAssertTrue(second.waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["layers.solo.1"].firstMatch.exists)
        XCTAssertTrue(app.buttons["layers.mute.0"].firstMatch.exists)
        shot("05d-Layers")
        touch("layers.undo")
        XCTAssertTrue(second.waitForNonExistence(timeout: 20))
        touch("layers.done")
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        // Only a generated stereo test signal is saved in the disposable
        // simulator. Neither the hardware nor a file provider is opened.
        touch("backup.open")
        let snapshot = app.buttons["backup.snapshot"].firstMatch
        XCTAssertTrue(snapshot.waitForExistence(timeout: 10))
        XCTAssertTrue(snapshot.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        XCTAssertTrue(app.buttons["backup.save"].firstMatch.isHittable)
        shot("05e-Backups")
        if !snapshot.isHittable { app.swipeUp() }
        touch("backup.snapshot")
        let copy = app.buttons["backup.current"].firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 20))
        if !copy.isHittable { app.swipeUp() }
        touch("backup.current")
        let restore = app.buttons["backup.confirm"].firstMatch
        XCTAssertTrue(restore.waitForExistence(timeout: 20))
        if !restore.isHittable { app.swipeUp() }
        shot("05f-ReviewBackup")
        touch("backup.confirm")
        touch("Replace current project")
        XCTAssertTrue(restore.waitForNonExistence(timeout: 20))
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        let track = app.buttons.matching(NSPredicate(format:"label CONTAINS %@", "Stereo test signal")).firstMatch
        XCTAssertTrue(track.waitForExistence(timeout: 5))
        track.tap()
        touch("Vocal demo · A Dream Within a Dream")
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        let voice = app.buttons.matching(NSPredicate(format:"label CONTAINS %@", "A Dream Within a Dream")).firstMatch
        XCTAssertTrue(voice.waitForExistence(timeout: 5))
        shot("06-Switch")
        touch("Export master")
        XCTAssertTrue(app.buttons["Credits and licenses"].waitForExistence(timeout: 6))
        shot("07-Export")
        XCTAssertTrue(app.descendants(matching: .any)["studio.source"].firstMatch.exists)
        XCTAssertTrue(app.descendants(matching: .any)["studio.coffee"].firstMatch.exists)
        touch("Stems")
        XCTAssertTrue(app.buttons["stems.layer.0"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["stems.layer.0"].firstMatch.isSelected)
        touch("stems.none")
        XCTAssertFalse(app.buttons["export.save"].firstMatch.isEnabled)
        touch("stems.audible")
        touch("Both")
        XCTAssertTrue(app.buttons["export.save"].firstMatch.isEnabled)
        shot("07a-Stems")
        touch("export.cancel")
    }

    #if targetEnvironment(simulator)
    // The simulator is created solely for this test suite. Test the system
    // Files picker too. A local snapshot never crosses the transfer boundary.
    func testPortableProjectAfterRelaunch() {
        continueAfterFailure = false
        let app = XCUIApplication()
        let location = app.buttons.matching(NSPredicate(format: "label IN %@", ["On My iPhone", "On My iPad"])).firstMatch
        func shot(_ label: String) {
            let take = XCTAttachment(screenshot: app.screenshot())
            take.name = label
            take.lifetime = .keepAlways
            add(take)
        }
        func button(_ label: String) -> XCUIElement { app.buttons[label].firstMatch }
        func tap(_ label: String) {
            let target = button(label)
            XCTAssertTrue(target.waitForExistence(timeout: 12), "Missing \(label)")
            XCTAssertTrue(target.wait(for: \.isEnabled, toEqual: true, timeout: 15), "Disabled \(label)")
            target.tap()
        }
        app.launch()
        tap("Try vocal demo")
        let ready = button("Export master")
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        tap("backup.open")
        tap("backup.save")
        let save = button("Save")
        XCTAssertTrue(save.waitForExistence(timeout: 15))
        if !save.isEnabled && location.exists && location.isHittable { location.tap() }
        shot("08-SaveToFiles")
        tap("Save")
        XCTAssertTrue(save.waitForNonExistence(timeout: 12))
        XCTAssertTrue(app.descendants(matching: .any)["backup.success"].firstMatch.waitForExistence(timeout: 10))
        shot("09-FileSaved")

        app.terminate()
        app.launch()
        XCTAssertTrue(button("Try vocal demo").waitForExistence(timeout: 15))
        tap("backup.open")
        tap("backup.restore")
        if button("Browse").waitForExistence(timeout: 3) && button("Browse").isHittable { tap("Browse") }
        if location.waitForExistence(timeout: 2) && location.isHittable { location.tap() }
        let project = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH 'A Dream Within a Dream'")).firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 10))
        XCTAssertTrue(project.isHittable && project.isEnabled)
        shot("10-FilePicker")
        project.tap()
        XCTAssertTrue(button("backup.confirm").waitForExistence(timeout: 15))
        shot("11-FileReview")
        tap("backup.confirm")
        XCTAssertTrue(button("backup.confirm").waitForNonExistence(timeout: 20))
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        let voice = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "A Dream Within a Dream"))
        XCTAssertTrue(voice.firstMatch.waitForExistence(timeout: 6))
        shot("12-FileRestored")
    }

    // A two-layer synthetic project generates four dry/processed WAVs. The
    // importer must present two version choices, never double the channels.
    func testStemsZIPAfterRelaunch() {
        continueAfterFailure = false
        let app = XCUIApplication()
        let location = app.buttons.matching(NSPredicate(format: "label IN %@", ["On My iPhone", "On My iPad"])).firstMatch
        func shot(_ label: String) {
            let take = XCTAttachment(screenshot: app.screenshot())
            take.name = label
            take.lifetime = .keepAlways
            add(take)
        }
        func button(_ label: String) -> XCUIElement { app.buttons[label].firstMatch }
        func tap(_ label: String) {
            let target = button(label)
            XCTAssertTrue(target.waitForExistence(timeout: 15), "Missing \(label)")
            XCTAssertTrue(target.wait(for: \.isEnabled, toEqual: true, timeout: 20), "Disabled \(label)")
            target.tap()
        }
        app.launch()
        tap("Test signal")
        let ready = button("Export master")
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        tap("layers.open")
        XCTAssertTrue(button("layers.import").waitForExistence(timeout: 10))
        tap("layers.duplicate")
        XCTAssertTrue(button("layers.select.1").waitForExistence(timeout: 20))
        tap("layers.done")
        tap("Export master")
        tap("Stems")
        tap("Both")
        tap("export.save")
        let save = button("Save")
        XCTAssertTrue(save.waitForExistence(timeout: 25))
        if !save.isEnabled && location.exists && location.isHittable { location.tap() }
        tap("Save")
        XCTAssertTrue(save.waitForNonExistence(timeout: 15))
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        app.terminate()
        app.launch()
        tap("stems.import")
        XCTAssertTrue(button("stems.choose").waitForExistence(timeout: 8))
        shot("13-ImportTracks")
        tap("stems.choose")
        let archive = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH 'Stereo test signal'")).firstMatch
        // Files frequently restores the folder used by the backup test.
        // Tapping its already-selected Browse tab goes up to Locations.
        if !archive.waitForExistence(timeout: 4) {
            let local = app.cells.matching(NSPredicate(format: "label IN %@", ["On My iPhone", "On My iPad"])).firstMatch
            if !local.exists && button("Browse").exists && button("Browse").isHittable { tap("Browse") }
            if !archive.waitForExistence(timeout: 2) {
                if local.waitForExistence(timeout: 3) && local.isHittable { local.tap() }
                else if location.exists && location.isHittable { location.tap() }
            }
        }
        XCTAssertTrue(archive.waitForExistence(timeout: 10))
        XCTAssertTrue(archive.isHittable && archive.isEnabled)
        shot("14-StemPicker")
        archive.tap()
        if !button("stems.commit").waitForExistence(timeout: 2) {
            if button("Open").exists { tap("Open") }
            else if button("Done").exists { tap("Done") }
        }
        XCTAssertTrue(button("stems.part.1").waitForExistence(timeout: 15))
        XCTAssertFalse(button("stems.part.2").exists)
        XCTAssertTrue(button("stems.part.0").isSelected)
        shot("15-ChooseTracks")
        tap("stems.clear")
        XCTAssertFalse(button("stems.commit").isEnabled)
        tap("stems.first")
        tap("stems.commit")
        XCTAssertTrue(button("layers.select.1").waitForExistence(timeout: 40))
        XCTAssertFalse(button("layers.select.2").exists)
        shot("16-ImportedLayers")
        func removeSelected() {
            tap("layers.remove")
            // Some system confirmation dialogs only expose the title.
            let confirm = app.buttons.matching(NSPredicate(format:
                "identifier == 'layers.confirmRemove' OR (label == 'Remove layer' AND identifier != 'layers.remove')")).firstMatch
            XCTAssertTrue(confirm.waitForExistence(timeout: 8))
            confirm.tap()
        }
        tap("layers.select.0")
        removeSelected()
        XCTAssertTrue(button("layers.select.1").waitForNonExistence(timeout: 20))
        removeSelected()
        let undo = button("layers.undoRemoval")
        XCTAssertTrue(undo.waitForExistence(timeout: 12))
        XCTAssertTrue(button("Test signal").exists)
        XCTAssertFalse(ready.isEnabled)
        XCTAssertFalse(button("layers.open").exists)
        shot("17-EmptyStudio")
        tap("layers.undoRemoval")
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
        tap("layers.open")
        XCTAssertTrue(button("layers.select.0").waitForExistence(timeout: 10))
        XCTAssertFalse(button("layers.select.1").exists)
        tap("layers.undo")
        XCTAssertTrue(button("layers.select.1").waitForExistence(timeout: 20))
        shot("18-RestoredLayers")
        tap("layers.done")
        XCTAssertTrue(ready.wait(for: \.isEnabled, toEqual: true, timeout: 20))
    }
    #endif
}
