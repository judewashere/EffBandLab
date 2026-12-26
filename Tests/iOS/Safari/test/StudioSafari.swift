// Only run with validation/check-safari.sh on a new, disposable iOS simulator.
import XCTest

@MainActor
final class StudioSafari: XCTestCase {
    let safari = XCUIApplication(bundleIdentifier:"com.apple.mobilesafari")
    let spring = XCUIApplication(bundleIdentifier:"com.apple.springboard")

    func snapshot(_ name: String, app: XCUIApplication? = nil, tree: Bool = false) {
        let active = app ?? safari
        let shot = XCTAttachment(screenshot: active.screenshot())
        shot.lifetime = .keepAlways
        shot.name = name
        add(shot)
        if tree { print(active.debugDescription) }
    }
    func button(_ label: String, _ app: XCUIApplication? = nil) -> XCUIElement {
        (app ?? safari).descendants(matching: .any).matching(NSPredicate(format: "label == %@",label)).firstMatch
    }
    @discardableResult func click(_ label: String, _ app: XCUIApplication? = nil) -> XCUIElement {
        let action = button(label, app)
        guard action.waitForExistence(timeout: 12), action.isHittable else {
            snapshot("Missing " + label,app:app,tree:true)
            XCTFail("No usable button '" + label + "'")
            return action
        }
        action.tap()
        return action
    }
    func recordSetup(_ app: XCUIApplication, _ name: String) {
        click("Record", app)
        let start = button("Start recording", app)
        XCTAssertTrue(start.waitForExistence(timeout:5))
        XCTAssertTrue(start.isHittable)
        let input = button("Microphone",app)
        XCTAssertTrue(input.waitForExistence(timeout:5))
        XCTAssertTrue(input.isHittable)
        // Only inspect the setup UI. Never request permission on the public site.
        snapshot(name, app:app)
        click("Cancel",app)
        XCTAssertTrue(start.waitForNonExistence(timeout:5))
    }
    func studio(_ app: XCUIApplication) {
        let demo = button("Try vocal demo",app)
        XCTAssertTrue(demo.waitForExistence(timeout:20))
        XCTAssertTrue(demo.wait(for: \.isEnabled, toEqual:true, timeout:15))
        snapshot("01-Home",app:app)
        click("My presets", app)
        XCTAssertTrue(button("Close presets",app).waitForExistence(timeout:4))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        click("Close presets",app)
        recordSetup(app,"02-Record")
        click("Try vocal demo",app)
        let master = button("Master",app)
        XCTAssertTrue(master.waitForExistence(timeout:20))
        let share = button("Export master", app)
        if !share.wait(for: \.isEnabled, toEqual:true, timeout:15) {
            snapshot("Not ready",app:app,tree:true)
            XCTFail("No export")
            return
        }
        snapshot("03-Mix",app:app)
        recordSetup(app,"04-Overdub")
        click("Original",app)
        click("Master",app)
        let mute = click("Mute Ocean surf",app)
        XCTAssertEqual(mute.value as? String,"1")
        XCTAssertTrue(share.wait(for: \.isEnabled, toEqual:true, timeout:12))
        click("Mute Ocean surf",app)
        XCTAssertTrue(share.wait(for: \.isEnabled, toEqual:true, timeout:12))
        snapshot("05-Mix",app:app)
        click("Export master",app)
        XCTAssertTrue(button("Download",app).waitForExistence(timeout:5))
        snapshot("06-Export",app:app)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        XCTAssertTrue(button("Download",app).isHittable)
        click("Cancel",app)
        XCTAssertTrue(button("Download",app).waitForNonExistence(timeout:4))
    }
    func testStudio() {
        continueAfterFailure = false
        safari.activate()
        if safari.buttons["Close"].firstMatch.exists && safari.staticTexts.containing(NSPredicate(format:"label CONTAINS 'View Bookmarks'")).count > 0 { button("Close").tap() }
        studio(safari)
        install()
    }

    func chooseItem(_ labels: [String], _ name: String, app: XCUIApplication? = nil) {
        let owner = app ?? safari
        let action = owner.descendants(matching:.any).matching(NSPredicate(format:"label IN %@",labels)).firstMatch
        guard action.waitForExistence(timeout:5) else {
            snapshot(name, app:owner, tree:true)
            XCTFail("Missing " + labels[0])
            return
        }
        action.tap()
    }
    func install() {
        continueAfterFailure = false
        safari.activate()
        if !button("Share",safari).exists && !button("Share…",safari).exists {
            chooseItem(["More"], "Missing More")
        }
        chooseItem(["Share","Share…","Share..."],"Missing Share")
        let add = button("Add to Home Screen")
        if !add.waitForExistence(timeout:3) {
            if button("View More").exists { button("View More").tap() }
            else { safari.swipeUp() }
        }
        chooseItem(["Add to Home Screen"],"No Add to Home Screen")
        let install = button("Add")
        XCTAssertTrue(install.waitForExistence(timeout:5))
        snapshot("07-Add")
        let webApp = safari.switches["Open as Web App"].firstMatch
        if webApp.exists && webApp.value as? String == "0" { webApp.tap() }
        install.tap()
        tryHomeApp()
    }
    func tryHomeApp() {
        let icon = spring.icons["EffBandLab"].firstMatch
        if !icon.waitForExistence(timeout:5) || !icon.wait(for: \.isHittable, toEqual:true, timeout:3) {
            spring.swipeLeft()
        }
        guard icon.waitForExistence(timeout:5), icon.wait(for: \.isHittable, toEqual:true, timeout:3) else {
            snapshot("Missing Web App",app:spring,tree:true)
            XCTFail("No web app")
            return
        }
        snapshot("08-Installed",app:spring)
        icon.tap()
        let web = XCUIApplication(bundleIdentifier:"com.apple.webapp")
        guard web.wait(for:.runningForeground,timeout:6) else {
            snapshot("08-Standalone",app:spring,tree:true)
            XCTFail("Web app foreground")
            return
        }
        studio(web)
        // iOS previews a download inside the installed app. Closing the file
        // must leave the project accessible, including the next export.
        click("Export master",web)
        let name = web.webViews.textFields["File name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout:5))
        let suggested = name.value as? String
        XCTAssertFalse((suggested ?? "").isEmpty)
        click("Download",web)
        guard button("Open in…",web).waitForExistence(timeout:20) else {
            snapshot("Missing file preview",app:web,tree:true)
            XCTFail("No standalone download")
            return
        }
        snapshot("09-Preview",app:web)
        click("Close",web)
        let done = web.webViews.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout:5))
        XCTAssertEqual(name.value as? String,suggested)
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout:5))
        XCTAssertFalse(web.keyboards.firstMatch.exists)
        click("Export master",web)
        XCTAssertTrue(name.waitForExistence(timeout:5))
        XCTAssertEqual(name.value as? String,suggested)
        click("Cancel",web)
    }

    func testAudio() {
        continueAfterFailure = false
        safari.activate()
        let report = safari.staticTexts.containing(NSPredicate(format:"label CONTAINS 'All three browser round trips passed' OR label CONTAINS 'Failed:'")).firstMatch
        guard report.waitForExistence(timeout:45) else {
            snapshot("Audio-timeout",tree:true)
            XCTFail("Missing audio results")
            return
        }
        snapshot("Audio-result")
        XCTAssertTrue(report.label.contains("All three browser round trips passed"),report.label)
    }
    func testInputs() {
        continueAfterFailure = false
        safari.activate()
        let check = button("Run input checks")
        XCTAssertTrue(check.waitForExistence(timeout:10))
        XCTAssertTrue(check.wait(for: \.isEnabled,toEqual:true,timeout:10))
        check.tap()
        let result = safari.staticTexts.containing(NSPredicate(format:"label CONTAINS 'All input checks passed' OR label CONTAINS 'FAIL '")).firstMatch
        if !result.waitForExistence(timeout:35) {
            snapshot("Inputs-timeout",tree:true)
            XCTFail("Missing results")
            return
        }
        snapshot("Inputs-result")
        XCTAssertTrue(result.label.contains("All input checks passed"),result.label)
    }
}
