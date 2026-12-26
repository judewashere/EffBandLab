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
    }
}
