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
