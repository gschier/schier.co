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

    func testTheUsualBuild() {
        launch()
        signIn()
        showProjects()
        // The software the site came with, by when it was made.
        XCTAssertTrue(app.staticTexts["Yaak API Client"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["2023–now"].exists)
        XCTAssertFalse(app.staticTexts["A Workbench in a Weekend"].exists, "no post is among them")
        shot("projects-library")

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
        for _ in 0..<8 where !app.buttons["details.save"].isHittable { app.swipeDown() }
        app.buttons["details.save"].tap()
        XCTAssertTrue(app.staticTexts["Saved to the site as a draft. Only you can see it."].waitForExistence(timeout: 60))

        let draft = ask("/project", ["slug": slug])
        let content = draft?["content"] as? String ?? "", image = draft?["image"] as? String ?? ""
        XCTAssertTrue(image.hasPrefix("/media/images/a/"))
        XCTAssertNotNil(content.wholeMatch(of: /A shelf for the hall\.\n\n!\[\]\((\S+)\)\n\nIt is made of ash\.\n\nThe brackets were the hard part\.\n\n```gallery\n(!\[\]\(\S+\)\n){3}```\n/), content)
        XCTAssertTrue(content.contains("![](\(image))\n\nIt is made"), "the featured photo is the main one's file")
        XCTAssertEqual(draft?["files"] as? Int, 4, "four photos, four files")
        XCTAssertEqual(draft?["started"] as? String, "2024-12")
        XCTAssertEqual(draft?["categories"] as? [String], ["Woodworking", "Home"])
        XCTAssertEqual(draft?["posts"] as? [String], ["a-workbench-in-a-weekend"])
        XCTAssertEqual(draft?["published"] as? Bool, false)
        XCTAssertEqual(onSite("/projects/\(slug)"), 404)

        // As the site draws it, before anyone sees it.
        app.buttons["Preview"].firstMatch.tap()
        let page = app.webViews.firstMatch
        XCTAssertTrue(page.staticTexts["Dec 2024"].waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 2)
        shot("projects-preview")
        app.buttons["preview.done"].tap()

        app.buttons["details"].tap()
        app.buttons["publish"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'nobody is emailed'")).firstMatch.waitForExistence(timeout: 5))
        shot("projects-publish")
        app.buttons["Publish"].firstMatch.tap()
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
        field("status").tap()
        field("status").typeText(" in 2019\n")
        shot("projects-software")
        XCTAssertEqual(ask("/project", ["slug": "insomnia"])?["status"] as? String, "Acquired", "readers see no change yet")
        for _ in 0..<8 where !app.buttons["update"].isHittable { app.swipeDown() }
        app.buttons["update"].tap()
        app.buttons["Update the Project"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Readers see this version."].waitForExistence(timeout: 30))
        let now = ask("/project", ["slug": "insomnia"])
        XCTAssertEqual(now?["status"] as? String, "Acquired in 2019")
        XCTAssertEqual(now?["revenue"] as? String, "$20k/month when acquired")
        XCTAssertEqual(now?["image"] as? String, "/static/images/projects/insomnia.png")
        XCTAssertTrue((now?["content"] as? String)?.contains("[Acquired](/blog/indie-to-acquisition)! 🎉") == true)
        XCTAssertEqual(now?["published"] as? Bool, true)
    }
}
