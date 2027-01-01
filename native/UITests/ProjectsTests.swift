import XCTest

/// Things made, apart from the posts: the usual build written from nothing,
/// and one already out, changed.
final class ProjectsTests: AppTestCase {
    private func showProjects() {
        let kind = app.segmentedControls.buttons["Projects"].firstMatch
        XCTAssertTrue(kind.waitForExistence(timeout: 10))
        kind.tap()
        XCTAssertTrue(app.navigationBars["Projects"].waitForExistence(timeout: 5))
    }

    /// Chooses the first [count] photos of the picker, whichever they are.
    private func insertPhotos(_ count: Int) {
        app.buttons["bar.insert"].firstMatch.tap()
        app.buttons["Photo or Video"].firstMatch.tap()
        let grid = app.images.matching(identifier: "PXGGridLayout-Info")
        XCTAssertTrue(grid.firstMatch.waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 2)
        let photos = grid.matching(NSPredicate(format: "label BEGINSWITH 'Photo'"))
        for n in 0..<count { photos.element(boundBy: n).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
        app.buttons["Add"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars.buttons["details"].waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 2)
    }

    private func field(_ name: String) -> XCUIElement { app.textFields["details.\(name)"].firstMatch }
    /// Scrolls the details until [element] can be pressed.
    private func reach(_ element: XCUIElement, _ line: UInt = #line) {
        for _ in 0..<8 where !element.isHittable { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(element.isHittable, "it can be reached", line: line)
    }

    /// Presses the button that answers a question, which may say what the one
    /// that asked it does.
    private func confirm(_ label: String, not asked: String) {
        let button = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", label, asked)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        button.tap()
    }

    func testTheUsualBuild() {
        launch()
        signIn()
        showProjects()
        // The software the site came with, by when it was made.
        XCTAssertTrue(app.staticTexts["Yaak API Client"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["2023–now"].exists)
        XCTAssertFalse(app.staticTexts["A Workbench in a Weekend"].exists, "no post is among them")
        shot("projects-library")

        let files = ask("/files")?["files"] as? Int ?? 0
        compose()
        let (title, slug) = newTitle("Shelf")
        app.typeText("\(title)\nA shelf for the hall.\n")
        insertPhotos(1)
        app.typeText("It is made of ash.\nThe brackets were the hard part.\n")
        insertPhotos(3)
        app.buttons["Hide keyboard"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 1)
        shot("projects-editor")
        XCTAssertNil(ask("/project", ["slug": slug]), "nothing until it is saved")

        app.buttons["details"].tap()
        XCTAssertTrue(field("tags").waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["newsletter"].exists)
        field("tags").tap()
        field("tags").typeText("Woodworking, Home\n")
        app.buttons["details.links"].firstMatch.tap()
        let bench = app.buttons["A Workbench in a Weekend"].firstMatch
        XCTAssertTrue(bench.waitForExistence(timeout: 10))
        bench.tap()
        XCTAssertTrue(bench.isSelected)
        shot("projects-links")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        reach(field("started"))
        field("started").tap()
        field("started").typeText("2024-13")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'is not a date'")).firstMatch.waitForExistence(timeout: 5))
        field("started").typeText(XCUIKeyboardKey.delete.rawValue + "2\n")
        XCTAssertTrue(app.staticTexts["Shown as Dec 2024."].waitForExistence(timeout: 5))
        let main = app.buttons["details.featured.1"].firstMatch
        reach(main)
        XCTAssertFalse(main.isSelected, "nothing is featured by itself")
        main.tap()
        XCTAssertTrue(main.isSelected)
        Thread.sleep(forTimeInterval: 1)
        shot("projects-details")
        app.navigationBars.buttons["Done"].firstMatch.tap()

        // Previewed before any of it is on the site: when it was made, the
        // main photo once, and the gallery with some of its next one showing.
        app.buttons["preview"].tap()
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.staticTexts["Dec 2024"].waitForExistence(timeout: 20))
        let large = web.buttons.matching(identifier: "Enlarge photo")
        XCTAssertTrue(large.element(boundBy: 2).waitForExistence(timeout: 10))
        // The gallery's last is too far off the side to be told of.
        XCTAssertEqual(large.count, 3, "the featured photo is there once")
        Thread.sleep(forTimeInterval: 1)
        shot("projects-preview-unsaved")
        for _ in 0..<4 where !large.element(boundBy: 1).isHittable { web.swipeUp(velocity: .slow) }
        XCTAssertLessThan(large.element(boundBy: 2).frame.minX, web.frame.maxX - 15, "some of the next one shows")
        Thread.sleep(forTimeInterval: 1)
        shot("projects-preview-gallery")
        large.element(boundBy: 1).tap()
        XCTAssertTrue(web.staticTexts["1 of 3"].waitForExistence(timeout: 5), "the gallery opens large, without the main photo")
        XCTAssertTrue(app.buttons["preview.done"].waitForNonExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1)
        shot("projects-preview-large")
        web.buttons["Close"].tap()
        XCTAssertTrue(app.buttons["preview.done"].waitForExistence(timeout: 5))
        for _ in 0..<4 where large.element(boundBy: 0).frame.minY < 120 { web.swipeDown(velocity: .slow) }
        large.element(boundBy: 0).tap()
        XCTAssertTrue(web.buttons["Close"].waitForExistence(timeout: 5))
        XCTAssertFalse(web.staticTexts["1 of 3"].exists, "the main photo opens alone")
        web.buttons["Close"].tap()
        XCTAssertTrue(app.buttons["preview.done"].waitForExistence(timeout: 5))
        app.buttons["preview.done"].tap()
        XCTAssertNil(ask("/project", ["slug": slug]), "looking saved nothing")

        save.tap()
        XCTAssertTrue(standing("Saved").waitForExistence(timeout: 60))

        let draft = ask("/project", ["slug": slug])
        let content = draft?["content"] as? String ?? "", image = draft?["image"] as? String ?? ""
        XCTAssertTrue(image.hasPrefix("/media/images/a/"))
        XCTAssertNotNil(content.wholeMatch(of: /A shelf for the hall\.\n\n!\[\]\((\S+)\)\n\nIt is made of ash\.\n\nThe brackets were the hard part\.\n\n```gallery\n(!\[\]\(\S+\)\n){3}```\n/), content)
        XCTAssertTrue(content.contains("![](\(image))\n\nIt is made"), "the featured photo is the main one's file")
        XCTAssertEqual(ask("/files")?["files"] as? Int, files + 4, "four photos, four files")
        XCTAssertEqual(draft?["started"] as? String, "2024-12")
        XCTAssertEqual(draft?["categories"] as? [String], ["Woodworking", "Home"])
        XCTAssertEqual(draft?["posts"] as? [String], ["a-workbench-in-a-weekend"])
        XCTAssertEqual(draft?["published"] as? Bool, false)
        XCTAssertEqual(onSite("/projects/\(slug)"), 404)

        // As the site draws it, before anyone sees it.
        app.buttons["preview"].tap()
        XCTAssertTrue(large.element(boundBy: 2).waitForExistence(timeout: 20))
        XCTAssertEqual(large.count, 3)
        Thread.sleep(forTimeInterval: 2)
        shot("projects-preview")
        app.buttons["preview.done"].tap()

        app.buttons["details"].tap()
        app.buttons["publish"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'nobody is emailed'")).firstMatch.waitForExistence(timeout: 5))
        shot("projects-publish")
        confirm("Publish", not: "publish")
        XCTAssertTrue(app.staticTexts["Readers see this version."].waitForExistence(timeout: 30))
        XCTAssertEqual(onSite("/projects/\(slug)"), 200)
        XCTAssertEqual(onSite("/blog/\(slug)"), 404)
        XCTAssertEqual(ask("/project", ["slug": slug])?["blog"] as? Int, draft?["blog"] as? Int, "no post was made")
    }

    func testOneAlreadyOutIsChangedWhenAsked() {
        launch()
        signIn()
        showProjects()
        let insomnia = app.staticTexts["Insomnia"]
        XCTAssertTrue(insomnia.waitForExistence(timeout: 20))
        insomnia.tap()
        XCTAssertTrue(page.waitForExistence(timeout: 20), "it is edited here, out or not")
        XCTAssertTrue(text.contains("HTTP-based APIs."))
        app.buttons["details"].tap()
        XCTAssertTrue(field("tags").waitForExistence(timeout: 5))
        reach(field("status"))
        XCTAssertEqual(field("status").value as? String, "Acquired")
        app.descendants(matching: .any)["details.status.usual"].firstMatch.tap()
        app.buttons["Retired"].firstMatch.tap()
        XCTAssertEqual(field("status").value as? String, "Retired")
        shot("projects-software")
        XCTAssertEqual(ask("/project", ["slug": "insomnia"])?["status"] as? String, "Acquired", "readers see no change yet")
        for _ in 0..<8 where !app.buttons["update"].isHittable { app.swipeDown() }
        app.buttons["update"].tap()
        confirm("Update the Project", not: "update")
        XCTAssertTrue(app.staticTexts["Readers see this version."].waitForExistence(timeout: 30))
        let now = ask("/project", ["slug": "insomnia"])
        XCTAssertEqual(now?["status"] as? String, "Retired")
        XCTAssertEqual(now?["revenue"] as? String, "$20k/month when acquired")
        XCTAssertEqual(now?["image"] as? String, "/static/images/projects/insomnia.png")
        XCTAssertTrue((now?["content"] as? String)?.contains("[Acquired](/blog/indie-to-acquisition)! 🎉") == true)
        XCTAssertEqual(now?["published"] as? Bool, true)
    }
}
