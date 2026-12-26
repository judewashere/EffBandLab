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
        click("Sampler",app)
        XCTAssertTrue(button("Record keys",app).waitForExistence(timeout:5))
        XCTAssertTrue(button("In frame",app).exists)
        snapshot("05a-Sample-editor",app:app)
        click("Instrument",app)
        XCTAssertTrue(button("Loop keys",app).waitForExistence(timeout:5))
        snapshot("05b-Instrument",app:app)
        click("Close sampler",app)
        click("FX",app)
        click("Track",app)
        XCTAssertTrue(button("Insert track",app).waitForExistence(timeout:5))
        snapshot("05c-Inserts",app:app)
        click("Project backups",app)
        XCTAssertTrue(button("Download backup",app).waitForExistence(timeout:4))
        click("Save here",app)
        XCTAssertTrue(button("Restore",app).waitForExistence(timeout:15))
        snapshot("05d-Backups",app:app)
        click("Restore",app)
        XCTAssertTrue(button("Restore project",app).waitForExistence(timeout:10))
        snapshot("05e-Review",app:app)
        click("Restore project",app)
        XCTAssertTrue(button("Close backups",app).waitForNonExistence(timeout:20))
        XCTAssertTrue(share.wait(for: \.isEnabled, toEqual:true, timeout:15))
        click("Sound",app)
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
        portableBackup(web)
    }

    func portableBackup(_ web: XCUIApplication) {
        click("Project backups",web)
        click("Download backup",web)
        guard button("Open in…",web).waitForExistence(timeout:20) else {
            snapshot("Missing backup preview",app:web,tree:true)
            XCTFail("No portable project preview")
            return
        }
        snapshot("10-Backup-Preview",app:web)
        click("Open in…",web)
        let files = button("Save to Files",web)
        if !files.waitForExistence(timeout:4) {
            if button("View More",web).exists { button("View More",web).tap() }
            else { web.swipeUp() }
        }
        chooseItem(["Save to Files"],"Save backup to Files",app:web)
        let save = button("Save",web)
        guard save.waitForExistence(timeout:8) else {
            snapshot("No save panel",app:web,tree:true)
            XCTFail("No document picker")
            return
        }
        snapshot("11-Backup-Files",app:web)
        if button("On My iPhone",web).exists && !save.isEnabled { button("On My iPhone",web).tap() }
        guard save.wait(for: \.isEnabled,toEqual:true,timeout:4) else {
            snapshot("No save location",app:web,tree:true)
            XCTFail("No local save location")
            return
        }
        save.tap()
        XCTAssertTrue(save.waitForNonExistence(timeout:8))
        if button("Close",web).waitForExistence(timeout:3) { click("Close",web) }
        XCTAssertTrue(button("Close backups",web).waitForExistence(timeout:6))
        click("Close backups",web)
        click("Project backups",web)
        click("Open backup",web)
        let choose = button("Choose File",web)
        if choose.waitForExistence(timeout:3) { choose.tap() }
        else if button("Choose Files",web).exists { click("Choose Files",web) }
        let picker = web.descendants(matching:.any).matching(NSPredicate(format:"label BEGINSWITH 'A Dream Within a Dream' AND NOT (label CONTAINS 'Download')")).firstMatch
        if button("Browse",web).waitForExistence(timeout:3) {
            click("Browse",web)
        }
        if button("On My iPhone",web).waitForExistence(timeout:2) && button("On My iPhone",web).isHittable {
            click("On My iPhone",web)
        }
        snapshot("12-Project-Picker",app:web)
        guard picker.waitForExistence(timeout:8), picker.isHittable else {
            snapshot("Missing saved project",app:web,tree:true)
            XCTFail("Cannot see the saved project")
            return
        }
        picker.tap()
        guard button("Restore project",web).waitForExistence(timeout:15) else {
            snapshot("Missing file review",app:web,tree:true)
            XCTFail("Could not read the selected file")
            return
        }
        snapshot("13-File-Review",app:web)
        click("Restore project",web)
        XCTAssertTrue(button("Close backups",web).waitForNonExistence(timeout:20))
        XCTAssertTrue(button("Export master",web).wait(for: \.isEnabled, toEqual:true, timeout:15))
        snapshot("14-File-Reopened",app:web)
    }

    func testLive() {
        continueAfterFailure = false
        safari.activate()
        let run = button("Run live checks")
        XCTAssertTrue(run.waitForExistence(timeout:10))
        XCTAssertTrue(run.wait(for: \.isEnabled,toEqual:true,timeout:10))
        run.tap()
        let result = safari.staticTexts.containing(NSPredicate(format:"label CONTAINS 'All live checks passed' OR label CONTAINS 'FAIL '")).firstMatch
        guard result.waitForExistence(timeout:35) else {
            snapshot("Live-timeout",tree:true)
            XCTFail("Missing live results")
            return
        }
        snapshot("Live-result")
        XCTAssertTrue(result.label.contains("All live checks passed"),result.label)
    }

    func testRecovery() {
        continueAfterFailure = false
        safari.activate()
        let result = safari.staticTexts.containing(NSPredicate(format:"label CONTAINS 'All offline checks passed' OR label CONTAINS 'FAIL '")).firstMatch
        guard result.waitForExistence(timeout:70) else {
            snapshot("Recovery-timeout",tree:true)
            XCTFail("Missing offline recovery results")
            return
        }
        snapshot("Recovery-result")
        XCTAssertTrue(result.label.contains("All offline checks passed"),result.label)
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
