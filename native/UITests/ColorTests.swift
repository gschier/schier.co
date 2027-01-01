import XCTest

/// A post's accent color: chosen in its details, seen in light and dark,
/// kept, saved by itself, told in its versions, and taken off again.
final class ColorTests: AppTestCase {
    private var row: XCUIElement { app.buttons["details.accent"].firstMatch }
    private var reset: XCUIElement { app.buttons["details.accent.reset"].firstMatch }

    private func accent(_ slug: String) -> String? { ask("/post", ["slug": slug])?["accent"] as? String }

    private func openDetails() {
        app.buttons["details"].tap()
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        for _ in 0..<3 where !row.isHittable { app.swipeUp() }
        Thread.sleep(forTimeInterval: 1)
    }

    private func closeDetails() {
        app.navigationBars.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(row.waitForNonExistence(timeout: 5))
    }

    /// Picks a color from the system's grid, by what it calls it.
    private func pick(_ name: String, _ shown: String? = nil) {
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.5)).tap()
        let color = app.otherElements[name].firstMatch
        XCTAssertTrue(color.waitForExistence(timeout: 10))
        // The sheet is still coming up.
        Thread.sleep(forTimeInterval: 1)
        color.tap()
        if let shown { shot(shown) }
        app.buttons["close"].firstMatch.tap()
        XCTAssertTrue(color.waitForNonExistence(timeout: 5))
    }

    func testAColorFromDraftToReadersAndBack() {
        launch()
        signIn()
        compose()
        let (title, slug) = newTitle("Cutting Board")
        app.typeText("\(title)\nMaple and walnut, and a [link](https://schier.co) to see it by.")
        saveIt()

        openDetails()
        XCTAssertTrue(app.staticTexts["The site’s own"].exists && !reset.exists)
        shot("color-none")
        pick("indigo 41", "color-picker")
        XCTAssertTrue(reset.waitForExistence(timeout: 5))
        shot("color-chosen")
        closeDetails()

        // A color alone is a change, here only until it is saved, and it
        // is here after the app is killed.
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 5))
        XCTAssertEqual(accent(slug), "")
        ask("/off")
        addTeardownBlock { self.ask("/on") }
        app.terminate()
        launch(fresh: false)
        app.staticTexts[title].tap()
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 10))
        openDetails()
        XCTAssertTrue(reset.exists, "kept with no connection")
        closeDetails()
        ask("/on")
        saveIt()
        let indigo = accent(slug)!
        XCTAssertNotNil(indigo.range(of: "^#[0-9a-f]{6}$", options: .regularExpression), indigo)
        app.buttons["preview"].tap()
        XCTAssertTrue(app.webViews.links["link"].waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 1.5)
        shot("color-preview")
        app.buttons["preview.done"].tap()

        // Another, and then none, each a save of its own.
        openDetails()
        pick("green 54")
        closeDetails()
        saveIt()
        let green = accent(slug)!
        XCTAssertNotEqual(green, indigo)
        openDetails()
        reset.tap()
        XCTAssertTrue(app.staticTexts["The site’s own"].waitForExistence(timeout: 5))
        closeDetails()
        saveIt()
        XCTAssertEqual(accent(slug), "")
        XCTAssertEqual(ask("/post", ["slug": slug])?["versions"] as? Int, 4)

        openDetails()
        app.swipeDown()
        app.buttons["versions"].firstMatch.tap()
        XCTAssertTrue(app.buttons["revision.2"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == 'Changed the accent color'")).count, 3)
        XCTAssertFalse(app.staticTexts["Saved with nothing changed"].exists)
        shot("color-versions")
        app.buttons["revision.2"].tap()
        XCTAssertTrue(app.buttons["revision.restore"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Added: \(indigo)"].exists && app.staticTexts["Removed: The site’s own"].exists)
        shot("color-compare")
        app.buttons["revision.restore"].tap()
        app.buttons["Restore"].firstMatch.tap()
        XCTAssertTrue(page.waitForExistence(timeout: 20))
        XCTAssertTrue(standing("Saved").waitForExistence(timeout: 10))
        XCTAssertEqual(accent(slug), indigo)

        // Changed on the web and not here, the web's is taken in.
        ask("/edit", ["slug": slug, "accent": green])
        app.terminate()
        launch(fresh: false)
        app.staticTexts[title].tap()
        Thread.sleep(forTimeInterval: 4)
        openDetails()
        XCTAssertTrue(app.staticTexts["Light page, \(green)"].exists)
        // And changed in both places, there is a choice.
        ask("/edit", ["slug": slug, "accent": "#8a5a2b"])
        pick("indigo 41")
        closeDetails()
        save.tap()
        XCTAssertTrue(app.buttons["conflict.compare"].waitForExistence(timeout: 20))
        app.buttons["conflict.compare"].tap()
        XCTAssertTrue(app.staticTexts["Removed: #8a5a2b"].waitForExistence(timeout: 5))
        shot("color-conflict")
        XCTAssertEqual(accent(slug), "#8a5a2b")
    }

    /// One the app only reads is drawn in its color too.
    func testReadingAPostInItsColor() {
        ask("/edit", ["slug": "counting-things-in-sql", "accent": "#3b6ea5"])
        launch()
        signIn()
        inList("Counting Things in SQL").tap()
        XCTAssertTrue(app.webViews.staticTexts["Counting is harder than it looks."].waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 1.5)
        shot("color-reader")
    }
}
