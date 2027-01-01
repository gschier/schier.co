import XCTest

/// With the site: signing in, widgets, publishing and the newsletter.
final class SiteTests: AppTestCase {
    /// Something in a widget that is running, whatever kind it says it is.
    func inWidget(_ label: String) -> XCUIElement { app.descendants(matching: .any)[label].firstMatch }

    func testWidgetFromTheCatalogue() {
        launch()
        signIn()
        XCTAssertTrue(inList("A Workbench in a Weekend").waitForExistence(timeout: 20))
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
        let (title, slug) = newTitle("Bench day")
        app.typeText("\(title)\nIt is flat, finally.\n")
        app.buttons["bar.insert"].firstMatch.tap()
        app.buttons["Photo or Video"].firstMatch.tap()
        // A photo, then the clip, which is newest.
        let grid = app.images.matching(identifier: "PXGGridLayout-Info")
        XCTAssertTrue(grid.firstMatch.waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 2)
        // By where they are: the picker is another process's, and does not
        // always say its pictures can be tapped.
        for kind in ["Photo", "Video"] {
            grid.matching(NSPredicate(format: "label BEGINSWITH %@", kind)).firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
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
        // Both are in the preview before that.
        app.buttons["preview"].tap()
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.buttons["Enlarge photo: The new top"].firstMatch.waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 2)
        web.swipeUp()
        Thread.sleep(forTimeInterval: 1)
        shot("media-preview")
        XCTAssertFalse(web.staticTexts.matching(NSPredicate(format: "label CONTAINS 'no longer on this device'")).firstMatch.exists)
        app.buttons["preview.done"].tap()
        // They go up when they are saved, and not before.
        XCTAssertNil(ask("/post", ["slug": slug]))
        save.tap()
        saved()
        XCTAssertTrue(app.buttons["Converting on the site…"].waitForNonExistence(timeout: 90))
        // The preview put the keyboard away.
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        shot("media")

        // Published only when asked, and asked twice.
        app.buttons["details"].tap()
        let tags = app.textFields["details.tags"]
        XCTAssertTrue(tags.waitForExistence(timeout: 5))
        tags.tap()
        tags.typeText("Woodworking, bench\n")
        app.buttons["details.save"].tap()
        XCTAssertTrue(app.staticTexts["Saved to the site as a draft. Only you can see it."].waitForExistence(timeout: 30))
        shot("details-draft")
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
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 5))
        shot("edited")
        // Save asks first, since readers would see it.
        let before = onTheSite(slug)
        warmKeys()
        app.typeKey("s", modifierFlags: .command)
        XCTAssertTrue(app.alerts.buttons["Update the Post"].waitForExistence(timeout: 5))
        shot("update-confirm")
        app.alerts.buttons["Cancel"].tap()
        XCTAssertEqual(onTheSite(slug), before)
        XCTAssertTrue(save.isEnabled)
        save.tap()
        app.alerts.buttons["Update the Post"].tap()
        saved()
        XCTAssertTrue(onTheSite(slug)?.contains("Oops") == true)
    }

    func testAPostChangedInTwoPlaces() {
        launch()
        signIn()
        compose()
        let (title, slug) = newTitle("Two hands")
        app.typeText("\(title)\nWritten first on the phone, in a hurry.")
        saveIt()

        ask("/edit", ["slug": slug, "content": "Written first at the desk, in no hurry.\n"])
        app.typeText(" And more.")
        save.tap()
        // Nothing is saved over: the choice comes up, the safe one first.
        XCTAssertTrue(app.buttons["conflict.both"].waitForExistence(timeout: 20))
        shot("conflict-choices")
        XCTAssertEqual(onTheSite(slug), "Written first at the desk, in no hurry.\n")
        app.buttons["conflict.compare"].tap()
        XCTAssertTrue(app.staticTexts["Yours, here"].waitForExistence(timeout: 5) || app.staticTexts["Added: Yours, here"].exists)
        shot("conflict-compare")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // The site's, with mine kept here, and then mine back.
        app.buttons["conflict.theirs"].tap()
        app.buttons["Use the One on the Site"].tap()
        XCTAssertTrue(app.staticTexts["Saved to the site as a draft. Only you can see it."].waitForExistence(timeout: 10))
        app.buttons["versions"].firstMatch.tap()
        XCTAssertTrue(app.buttons["copy"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["copy"].firstMatch.tap()
        app.buttons["copy.restore"].tap()
        app.buttons["Put It Back"].tap()
        XCTAssertTrue(page.waitForExistence(timeout: 5))
        XCTAssertTrue(text.contains("on the phone, in a hurry. And more."), text)
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 5))
        XCTAssertEqual(onTheSite(slug), "Written first at the desk, in no hurry.\n")

        // And again, keeping both.
        ask("/edit", ["slug": slug, "content": "From the desk.\n"])
        save.tap()
        XCTAssertTrue(app.buttons["conflict.both"].waitForExistence(timeout: 20))
        app.buttons["conflict.both"].tap()
        app.navigationBars.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 5))
        saveIt()
        XCTAssertEqual(onTheSite(slug), "From the desk.\n")
        XCTAssertEqual(onTheSite("\(slug)-2"), "Written first on the phone, in a hurry. And more.\n")
        back()
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", title)).count, 2, "both are in the list")
        shot("conflict-both")
    }

    /// A post is set in from the edges as on the site, read or previewed: its
    /// title, words, photo and caption, and nothing to scroll to sideways.
    func testAPostKeepsTheSitesMargins() {
        let wide = "\n\n![A picture wider than any phone](/media/images/a/wide.png)\n\n```sql\nSELECT count(*) FROM a_table_with_a_long_name JOIN another_one_with_a_longer_name USING (id);\n```\n"
        ask("/edit", ["slug": "counting-things-in-sql", "content": "Counting is harder than it looks.\(wide)"])
        ask("/edit", ["slug": "a-draft-written-on-the-web", "content": "Started at my desk.\(wide)"])
        launch()
        signIn()
        inList("Counting Things in SQL").tap()
        checkMargins("Counting Things in SQL", "Counting is harder than it looks.")
        shot("margins-reader")
        // Its photo opens over everything, a swipe there is not the way back,
        // and the post is as it was after.
        let web = app.webViews.firstMatch
        let photo = web.buttons["Enlarge photo: A picture wider than any phone"].firstMatch, place = photo.frame
        photo.tap()
        XCTAssertTrue(web.buttons["Close"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["edit.web"].waitForNonExistence(timeout: 5))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)).press(forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)), withVelocity: .fast, thenHoldForDuration: 0)
        Thread.sleep(forTimeInterval: 1)
        shot("reader-large")
        web.buttons["Close"].tap()
        XCTAssertTrue(app.buttons["edit.web"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1.2)
        XCTAssertEqual(photo.frame.minY, place.minY, accuracy: 1)
        back()
        inList("A Draft Written on the Web").tap()
        XCTAssertTrue(app.buttons["preview"].waitForExistence(timeout: 20))
        app.buttons["preview"].tap()
        checkMargins("A Draft Written on the Web", "Started at my desk.")
        shot("margins-preview")
        app.buttons["preview.done"].tap()
    }

    private func checkMargins(_ title: String, _ words: String) {
        let web = app.webViews.firstMatch
        let photo = web.buttons["Enlarge photo: A picture wider than any phone"].firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 20))
        // src/styles.css, .site-page: 2.5rem less than the page, 46rem at most.
        let page = web.frame, width = min(page.width - 40, 46 * 16), left = page.midX - width / 2
        XCTAssertTrue(photo.wait(for: \.frame.width, toEqual: width, timeout: 10), "the photo fills the column: \(photo.frame) in \(page)")
        XCTAssertEqual(photo.frame.minX, left, accuracy: 1)
        for text in [title, words, "A picture wider than any phone"] {
            let frame = web.staticTexts[text].firstMatch.frame
            XCTAssertEqual(frame.minX, left, accuracy: 2, text)
            XCTAssertLessThanOrEqual(frame.maxX, left + width + 1, text)
        }
        photo.swipeLeft()
        XCTAssertEqual(photo.frame.minX, left, accuracy: 1, "the page does not move sideways")
    }

    func testReadingWhatTheAppDoesNotEdit() {
        launch()
        signIn()
        inList("Older Than Markdown").tap()
        XCTAssertTrue(app.webViews.staticTexts["A post from the old site, with raw HTML in it."].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["edit.web"].exists)
        XCTAssertFalse(page.exists)
        shot("reader")
        back()
        inList("A Workbench in a Weekend").tap()
        XCTAssertTrue(inWidget("Shape 1 of 7").waitForExistence(timeout: 20), "its widget runs in the page")
        shot("reader-widget")
        back()
        // A simple draft from the web opens to be written in.
        inList("A Draft Written on the Web").tap()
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
