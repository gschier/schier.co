import XCTest

/// With the site: signing in, widgets, publishing and the newsletter.
final class SiteTests: AppTestCase {
    /// Something in a widget that is running, whatever kind it says it is.
    func inWidget(_ label: String) -> XCUIElement { app.descendants(matching: .any)[label].firstMatch }

    func testWidgetFromTheCatalogue() {
        launch()
        signIn()
        XCTAssertTrue(app.staticTexts["A Workbench in a Weekend"].waitForExistence(timeout: 20))
        shot("library")

        compose()
        app.typeText("Try a widget\nHere is one:\n")
        app.buttons["bar.insert"].firstMatch.tap()
        shot("insert-menu")
        app.buttons["Widget"].firstMatch.tap()
        let hello = app.staticTexts["Hello shapes"]
        XCTAssertTrue(hello.waitForExistence(timeout: 10))
        shot("widget-picker")
        hello.tap()
        let running = inWidget("Shape 1 of 5")
        XCTAssertTrue(running.waitForExistence(timeout: 20), "the real widget runs over its settings")
        shot("widget-settings")
        app.segmentedControls.buttons["Dots"].tap()
        app.swipeUp()
        let caption = app.textFields["prop.caption"]
        XCTAssertTrue(caption.waitForExistence(timeout: 5))
        caption.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        caption.typeText(" Really.")
        app.buttons["widget.insert"].tap()

        XCTAssertTrue(app.buttons["widget.settings"].waitForExistence(timeout: 10))
        let inline = app.descendants(matching: .any)["Hello shapes, widget"].firstMatch
        XCTAssertTrue(inline.waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 1.5)
        shot("widget-inline")
        app.typeText("And on with the post.")
        XCTAssertTrue(text.contains("And on with the post."))
        shot("widget-inline-typing")

        // Used in place, after asking to.
        app.buttons["widget.try"].tap()
        XCTAssertTrue(inWidget("Shape 2 of 5").waitForExistence(timeout: 5))
        inWidget("Shape 2 of 5").tap()
        XCTAssertTrue(inWidget("Picked 2 of 5").waitForExistence(timeout: 5))
        shot("widget-trying")
        app.buttons["widget.try"].tap()

        // And set again from the page.
        app.buttons["widget.settings"].tap()
        let count = app.textFields["prop.count"]
        XCTAssertTrue(count.waitForExistence(timeout: 5))
        count.tap()
        Thread.sleep(forTimeInterval: 0.6)
        count.typeText("9")
        XCTAssertTrue(inWidget("Shape 9 of 9").waitForExistence(timeout: 5), "it follows its settings as they change")
        app.navigationBars.buttons["Done"].firstMatch.tap()

        app.buttons["preview"].tap()
        XCTAssertTrue(inWidget("Shape 9 of 9").waitForExistence(timeout: 20), "the site renders the same widget, set the same way")
        shot("preview")
        app.buttons["preview.done"].tap()
    }

    func testPhotosVideoPublishingAndTheNewsletter() throws {
        launch()
        signIn()
        compose()
        // Its own each run, since a title in use gets a numbered address.
        let title = "Bench day \(Int.random(in: 1000...9999))", slug = title.lowercased().replacingOccurrences(of: " ", with: "-")
        app.typeText("\(title)\nIt is flat, finally.\n")
        app.buttons["bar.insert"].firstMatch.tap()
        app.buttons["Photo or Video"].firstMatch.tap()
        // A photo, then the clip, which is newest.
        let grid = app.images.matching(identifier: "PXGGridLayout-Info")
        XCTAssertTrue(grid.firstMatch.waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 2)
        grid.element(boundBy: grid.count - 2).tap()
        grid.element(boundBy: 0).tap()
        shot("photo-picker")
        app.buttons["Add"].firstMatch.tap()

        let captions = app.textViews.matching(identifier: "caption")
        XCTAssertTrue(captions.element(boundBy: 1).waitForExistence(timeout: 30), "a photo and a video are in the text")
        shot("media-uploading")
        app.typeText("And under them, more words.")
        page.swipeDown()
        page.swipeDown()
        captions.element(boundBy: 0).tap()
        app.typeText("The new top\n")
        shot("media-caption")
        XCTAssertTrue(app.staticTexts["Converting on the site…"].waitForNonExistence(timeout: 90))
        app.buttons["Hide keyboard"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 1)
        shot("media")

        // Published only when asked, and asked twice.
        app.buttons["details"].tap()
        let tags = app.textFields["details.tags"]
        XCTAssertTrue(tags.waitForExistence(timeout: 5))
        tags.tap()
        tags.typeText("Woodworking, bench\n")
        shot("details-draft")
        XCTAssertTrue(app.staticTexts["Saved to the site as a draft. Only you can see it."].waitForExistence(timeout: 30))
        XCTAssertEqual(onSite("/blog/\(slug)"), 404)
        app.buttons["publish"].tap()
        shot("publish-confirm")
        XCTAssertEqual(onSite("/blog/\(slug)"), 404, "nothing until it is confirmed")
        app.buttons["Publish"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Readers see this version."].waitForExistence(timeout: 30))
        XCTAssertEqual(onSite("/blog/\(slug)"), 200)
        shot("details-published")

        app.swipeUp()
        app.buttons["newsletter"].tap()
        let send = app.buttons["newsletter.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 20))
        shot("newsletter")
        send.tap()
        XCTAssertTrue(app.alerts.buttons["Cancel"].waitForExistence(timeout: 5))
        shot("newsletter-confirm")
        app.alerts.buttons["Cancel"].tap()
        XCTAssertFalse(app.staticTexts["Sent to 2 people."].exists)
        send.tap()
        app.alerts.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts["Sent to 2 people."].waitForExistence(timeout: 20))
        shot("newsletter-sent")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.navigationBars.buttons["Done"].firstMatch.tap()

        // An edit now is the writer's own until it is let out.
        page.tap()
        app.typeText("Oops ")
        XCTAssertTrue(app.buttons["standing"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["standing"].label, "Edits not published")
        shot("edited")
    }

    /// Someone at the web editor saves [content] over the post at [slug]
    /// (scripts/local-site.mjs).
    private func webEdits(_ slug: String, _ content: String) {
        var edit = URLComponents(string: site)!
        edit.port = edit.port! + 1
        edit.path = "/edit"
        edit.queryItems = [URLQueryItem(name: "slug", value: slug), URLQueryItem(name: "content", value: content)]
        let done = expectation(description: "web edit")
        URLSession.shared.dataTask(with: edit.url!) { _, response, _ in
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 10)
    }

    func testAPostChangedInTwoPlaces() {
        launch()
        signIn()
        compose()
        let title = "Two hands \(Int.random(in: 1000...9999))", slug = title.lowercased().replacingOccurrences(of: " ", with: "-")
        app.typeText("\(title)\nFrom the phone.")
        app.buttons["details"].tap()
        XCTAssertTrue(app.staticTexts["Saved to the site as a draft. Only you can see it."].waitForExistence(timeout: 30))
        app.navigationBars.buttons["Done"].firstMatch.tap()

        webEdits(slug, "From the desk.\n")
        page.tap()
        app.typeText(" And more.")
        let standing = app.buttons["standing"]
        XCTAssertTrue(standing.waitForExistence(timeout: 20))
        XCTAssertEqual(standing.label, "Changed on the web")
        shot("conflict")
        XCTAssertTrue(text.contains("From the phone. And more."), "what was written here is left alone")
        standing.tap()
        XCTAssertTrue(app.buttons["conflict.both"].waitForExistence(timeout: 5))
        shot("conflict-choices")
        app.buttons["conflict.both"].tap()
        XCTAssertTrue(app.staticTexts["Saved to the site as a draft. Only you can see it."].waitForExistence(timeout: 30))
        app.navigationBars.buttons["Done"].firstMatch.tap()
        back()
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", title)).count, 2, "both are in the list")
        shot("conflict-both")
    }

    func testReadingWhatTheAppDoesNotEdit() {
        launch()
        signIn()
        app.staticTexts["Older Than Markdown"].tap()
        XCTAssertTrue(app.webViews.staticTexts["A post from the old site, with raw HTML in it."].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["edit.web"].exists)
        XCTAssertFalse(page.exists)
        shot("reader")
        back()
        app.staticTexts["A Workbench in a Weekend"].tap()
        XCTAssertTrue(inWidget("Shape 1 of 7").waitForExistence(timeout: 20), "its widget runs in the page")
        shot("reader-widget")
        back()
        // A simple draft from the web opens to be written in.
        app.staticTexts["A Draft Written on the Web"].tap()
        XCTAssertTrue(page.waitForExistence(timeout: 20))
        XCTAssertTrue(text.contains("Started at my desk."))
        back()
        // And search finds by title or words.
        app.buttons["Search"].firstMatch.tap()
        app.searchFields.firstMatch.typeText("sql")
        XCTAssertTrue(app.staticTexts["Counting Things in SQL"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Older Than Markdown"].exists)
        shot("search")
    }
}
