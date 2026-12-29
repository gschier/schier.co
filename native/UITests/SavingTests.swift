import XCTest

/// Saving when asked and never otherwise, and going back to what was there
/// before.
final class SavingTests: AppTestCase {
    func testNothingIsSavedUntilAsked() {
        launch()
        signIn()
        compose()
        let (title, slug) = newTitle("Asked for")
        app.typeText("\(title)\nThe first of it.")
        shot("save-new")
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 5))
        // Leaving, coming back and starting again send nothing.
        back()
        XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 5))
        shot("library-unsaved")
        app.terminate()
        launch(fresh: false)
        app.staticTexts[title].tap()
        XCTAssertTrue(page.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 4)
        XCTAssertNil(ask("/post", ["slug": slug]), "it is not on the site")
        XCTAssertTrue(text.contains("The first of it."))

        save.tap()
        XCTAssertTrue(standing("Saved").waitForExistence(timeout: 20))
        shot("save-saved")
        XCTAssertFalse(save.isEnabled)
        XCTAssertEqual(onTheSite(slug), "The first of it.\n")
        XCTAssertTrue(standing("Saved").waitForNonExistence(timeout: 6), "and then nothing more is said")

        // More, put away and killed: it is here, and only here.
        page.tap()
        app.typeText(" And the second.")
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 5))
        shot("save-unsaved")
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 2)
        app.terminate()
        launch(fresh: false)
        app.staticTexts[title].tap()
        XCTAssertTrue(page.waitForExistence(timeout: 5))
        XCTAssertTrue(text.contains("And the second."))
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 4)
        XCTAssertEqual(onTheSite(slug), "The first of it.\n")

        // The same draft, with the key.
        page.tap()
        warmKeys()
        app.typeKey("s", modifierFlags: .command)
        saved()
        XCTAssertEqual(onTheSite(slug), "The first of it. And the second.\n")
        XCTAssertEqual(ask("/post", ["slug": slug])?["versions"] as? Int, 2)
    }

    func testOfflineSaysSoAndSavesWhenAskedAgain() {
        launch()
        signIn()
        compose()
        let (title, slug) = newTitle("No signal")
        app.typeText("\(title)\nBefore the tunnel.")
        saveIt()
        ask("/off")
        addTeardownBlock { self.ask("/on") }
        app.typeText(" In the tunnel.")
        save.tap()
        XCTAssertTrue(app.alerts["The save did not finish"].waitForExistence(timeout: 40))
        shot("save-offline")
        app.alerts.buttons["OK"].tap()
        XCTAssertTrue(standing("Save failed").waitForExistence(timeout: 5))
        app.typeText(" Still writing.")
        shot("save-failed")
        app.terminate()
        launch(fresh: false)
        app.staticTexts[title].tap()
        XCTAssertTrue(page.waitForExistence(timeout: 5))
        XCTAssertTrue(text.contains("In the tunnel. Still writing."))

        // Back online, it waits to be asked.
        ask("/on")
        back()
        app.staticTexts[title].tap()
        Thread.sleep(forTimeInterval: 4)
        XCTAssertEqual(onTheSite(slug), "Before the tunnel.\n")
        saveIt()
        XCTAssertEqual(onTheSite(slug), "Before the tunnel. In the tunnel. Still writing.\n")
    }

    func testSignedOutAsksToSignIn() {
        launch()
        compose()
        app.typeText("Nobody yet\nWords.")
        save.tap()
        XCTAssertTrue(app.alerts["Sign in to save"].waitForExistence(timeout: 5))
        shot("save-sign-in")
        app.alerts.buttons["Not Now"].tap()
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 5))
        XCTAssertTrue(text.contains("Words."))
    }

    func testGoingBack() {
        launch()
        signIn()
        compose()
        let (title, slug) = newTitle("Going back")
        app.typeText("\(title)\nThe bench is made of construction lumber and glue.\n\nIt took a weekend, and most of the next one.")
        saveIt()
        app.typeText("\n\nThen I painted it, which was a mistake.")
        saveIt()
        XCTAssertEqual(ask("/post", ["slug": slug])?["versions"] as? Int, 2)

        // Everything goes by mistake, before it was saved.
        app.typeText("\n\nThis was never saved anywhere but here.")
        app.typeKey(XCUIKeyboardKey.leftArrow.rawValue, modifierFlags: [])
        app.typeKey("a", modifierFlags: .command)
        Thread.sleep(forTimeInterval: 0.5)
        page.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertFalse(text.contains("bench"), text)

        app.buttons["details"].tap()
        app.buttons["versions"].firstMatch.tap()
        XCTAssertTrue(app.buttons["revision.1"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Every save, from any device, the web or an assistant. Only you can see them."].exists)
        shot("versions")
        app.buttons["copy"].firstMatch.tap()
        XCTAssertTrue(app.buttons["copy.restore"].waitForExistence(timeout: 5))
        shot("versions-copy")
        app.buttons["copy.restore"].tap()
        app.buttons["Put It Back"].tap()
        XCTAssertTrue(page.waitForExistence(timeout: 5))
        XCTAssertTrue(text.contains("This was never saved anywhere but here."), text)
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 5))
        XCTAssertFalse(onTheSite(slug)!.contains("never saved"))

        // The first save again, with the unsaved words kept here first.
        app.buttons["details"].tap()
        app.buttons["versions"].firstMatch.tap()
        XCTAssertTrue(app.buttons["revision.1"].waitForExistence(timeout: 20))
        app.buttons["revision.1"].tap()
        XCTAssertTrue(app.buttons["revision.restore"].waitForExistence(timeout: 20))
        shot("version-compare")
        app.buttons["revision.restore"].tap()
        XCTAssertTrue(app.buttons["Restore"].waitForExistence(timeout: 5))
        shot("version-restore")
        XCTAssertTrue(onTheSite(slug)!.contains("painted"), "nothing until it is confirmed")
        app.buttons["Restore"].tap()
        XCTAssertTrue(page.waitForExistence(timeout: 20))
        XCTAssertTrue(standing("Saved").waitForExistence(timeout: 10))
        XCTAssertFalse(text.contains("painted"), text)
        XCTAssertEqual(onTheSite(slug), "The bench is made of construction lumber and glue.\n\nIt took a weekend, and most of the next one.\n")
        XCTAssertEqual(ask("/post", ["slug": slug])?["versions"] as? Int, 3)

        app.buttons["details"].tap()
        app.buttons["versions"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Restored version 1"].waitForExistence(timeout: 20))
        shot("versions-restored")
        XCTAssertTrue(app.buttons["copy"].firstMatch.exists, "what was unsaved is still here")
    }

    /// A post the app only reads has its versions here too.
    func testVersionsOfAPostFromTheOldSite() {
        launch()
        signIn()
        inList("Older Than Markdown").tap()
        XCTAssertTrue(app.webViews.staticTexts["A post from the old site, with raw HTML in it."].waitForExistence(timeout: 20))
        ask("/edit", ["slug": "older-than-markdown", "content": "Someone made a mess of it.\n"])
        app.buttons["versions"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["As it was when versions began"].waitForExistence(timeout: 20))
        app.buttons["revision.1"].tap()
        XCTAssertTrue(app.buttons["revision.restore"].waitForExistence(timeout: 20))
        shot("version-legacy")
        app.buttons["revision.restore"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Readers see it at once.'")).firstMatch.waitForExistence(timeout: 5))
        app.buttons["Restore"].tap()
        XCTAssertTrue(app.buttons["edit.web"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.webViews.staticTexts["A post from the old site, with raw HTML in it."].waitForExistence(timeout: 20))
        XCTAssertTrue(onTheSite("older-than-markdown")!.contains("<div class=\"note\">"))
    }
}
