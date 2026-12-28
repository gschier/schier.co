import XCTest

/// The same page with room around it: the list beside the post, and a
/// column no wider than is good to read. For an iPad; elsewhere skipped.
final class PadTests: AppTestCase {
    func testTheListBesideThePost() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
        XCUIDevice.shared.orientation = .landscapeLeft
        launch()
        signIn()
        compose()
        app.typeText("On a bigger page\nThe column stays a comfortable width, whatever the window is, and the list of posts is beside it.\n## Settings of every kind\n")
        XCTAssertTrue(text.contains("beside it.") && text.contains("Settings of every kind"), "all of it arrived: \(text)")
        app.buttons["bar.insert"].firstMatch.tap()
        app.buttons["Widget"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Dial"].waitForExistence(timeout: 10))
        app.staticTexts["Dial"].tap()
        XCTAssertTrue(app.textFields["prop.speed"].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 2)
        shot("pad-widget-settings")
        // A menu for many choices, a unit, and a half step.
        app.buttons.matching(NSPredicate(format: "label CONTAINS 'Scale'")).firstMatch.tap()
        app.buttons["Exponential"].tap()
        app.textFields["prop.speed"].tap()
        Thread.sleep(forTimeInterval: 0.6)
        app.textFields["prop.speed"].typeText("2.5\n")
        app.buttons["widget.insert"].tap()
        XCTAssertTrue(app.staticTexts["“Heat”, speed 2.5×, Exponential, no snap to marks"].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 2)
        shot("pad-landscape")
        XCTAssertTrue(app.staticTexts["A Draft Written on the Web"].exists || app.cells.staticTexts["On a bigger page"].exists, "the list is beside the post")
        app.buttons["Hide keyboard"].firstMatch.tap()
        XCUIDevice.shared.orientation = .portrait
        Thread.sleep(forTimeInterval: 2)
        shot("pad-portrait")
        XCUIDevice.shared.orientation = .landscapeLeft
        Thread.sleep(forTimeInterval: 2)
        // Searching finds it without scrolling to it.
        app.buttons["Search"].firstMatch.tap()
        app.searchFields.firstMatch.typeText("older")
        app.staticTexts["Older Than Markdown"].tap()
        XCTAssertTrue(app.webViews.staticTexts["A post from the old site, with raw HTML in it."].waitForExistence(timeout: 20))
        shot("pad-reader")
        XCUIDevice.shared.orientation = .portrait
    }
}
