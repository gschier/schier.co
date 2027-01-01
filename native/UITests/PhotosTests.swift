import UIKit
import XCTest

/// A photo and a gallery as one thing: chosen from the picker, swiped,
/// captioned, ordered, added to and taken from, saved, and shared with the
/// web editor. The pictures are plain colors that scripts/ui-tests.sh puts
/// in the simulator, told apart by looking.
final class PhotosTests: AppTestCase {
    private enum Plain: String, CaseIterable {
        case red, green, blue, orange
        var rgb: [Double] {
            switch self {
            case .red: [1, 0, 0]
            case .green: [0, 0.5, 0]
            case .blue: [0, 0, 1]
            case .orange: [1, 0.65, 0]
            }
        }
    }

    /// Which of them is on the screen at each of [points].
    private func seen(at points: [CGPoint]) -> [Plain?] {
        let image = XCUIScreen.main.screenshot().image, scale = image.size.width / app.frame.width
        return points.map { point in
            var pixel = [UInt8](repeating: 0, count: 4)
            let context = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            let size = CGSize(width: image.size.width, height: image.size.height)
            context.draw(image.cgImage!, in: CGRect(x: -point.x * scale, y: point.y * scale - size.height + 1, width: size.width, height: size.height))
            let rgb = pixel.prefix(3).map { Double($0) / 255 }
            func far(_ c: Plain) -> Double { zip(c.rgb, rgb).map { abs($0 - $1) }.max()! }
            return Plain.allCases.min { far($0) < far($1) }.flatMap { far($0) < 0.25 ? $0 : nil }
        }
    }

    private var photos: XCUIElement { app.descendants(matching: .any)["photos"].firstMatch }
    private func middle(_ element: XCUIElement) -> CGPoint { CGPoint(x: element.frame.midX, y: element.frame.midY) }

    /// Which is shown in the post, once it has loaded.
    private func shownPhoto() -> Plain? {
        for _ in 0..<30 {
            if let found = seen(at: [middle(photos)])[0] { return found }
            Thread.sleep(forTimeInterval: 0.2)
        }
        return nil
    }

    /// Chooses these from the picker that is up, in this order.
    private func choose(_ wanted: [Plain], _ name: String) {
        let grid = app.images.matching(identifier: "PXGGridLayout-Info")
        XCTAssertTrue(grid.firstMatch.waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 2)
        let places = grid.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).allElementsBoundByIndex.map { middle($0) }.filter { app.frame.contains($0) }
        let colors = seen(at: places)
        for color in wanted {
            guard let n = colors.firstIndex(of: color) else { shot("\(name)-missing"); return XCTFail("no \(color) in the picker") }
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: places[n].x, dy: places[n].y)).tap()
        }
        shot(name)
        app.buttons["Add"].firstMatch.tap()
    }

    private func insert(_ wanted: [Plain], _ name: String) {
        app.buttons["bar.insert"].firstMatch.tap()
        app.buttons["Photo or Video"].firstMatch.tap()
        choose(wanted, name)
        XCTAssertTrue(photos.waitForExistence(timeout: 20))
    }

    private func wait(_ what: String, _ line: UInt = #line, _ test: () -> Bool) {
        for _ in 0..<40 {
            if test() { return }
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTFail("never happened: \(what)", line: line)
    }

    private func says(_ words: String, _ line: UInt = #line) {
        wait("\(words), not \(photos.label)", line) { photos.label == words }
    }

    /// A photo in the preview, by its caption.
    private func large(_ caption: String) -> XCUIElement { app.webViews.firstMatch.buttons[caption.isEmpty ? "Enlarge photo" : "Enlarge photo: \(caption)"].firstMatch }

    /// Which photo is in the middle of [element], once it is one of these.
    private func color(_ element: XCUIElement) -> Plain? {
        for _ in 0..<30 {
            if let found = seen(at: [middle(element)])[0] { return found }
            Thread.sleep(forTimeInterval: 0.2)
        }
        return nil
    }

    private var filesSent: Int? { ask("/files")?["files"] as? Int }

    private func field(_ n: Int) -> XCUIElement { app.descendants(matching: .any)["photos.caption.\(n)"].firstMatch }
    private func paths(_ content: String?) -> [String] { (content ?? "").matches(of: /\/media\/images\/[^)]+/).map { String($0.output) } }

    func testAPhotoIsAGalleryWithOnePhoto() {
        launch()
        signIn()
        compose()
        let (title, slug) = newTitle("Glue up")
        app.typeText("\(title)\nAbove it.\n")
        insert([.blue, .red, .green], "gallery-picker")
        // One thing in the text, in the order they were chosen, and writing
        // goes on under it.
        says("Photo 1 of 3")
        XCTAssertEqual(shownPhoto(), .blue)
        app.typeText("Below it.")
        shot("gallery-inline")
        XCTAssertEqual(app.textViews.matching(identifier: "caption").count, 1)

        // Swiped, without the page or the keyboard moving.
        let before = photos.frame
        photos.swipeLeft()
        says("Photo 2 of 3")
        XCTAssertEqual(shownPhoto(), .red)
        XCTAssertEqual(photos.frame, before)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        app.textViews["caption"].tap()
        app.typeText("In the clamps")
        photos.swipeLeft()
        says("Photo 3 of 3")
        app.typeText("Out of them")
        shot("gallery-caption")
        photos.swipeRight()
        says("Photo 2 of 3: In the clamps")
        XCTAssertEqual(app.textViews["caption"].value as? String, "In the clamps")

        // A finger down it moves the page, as anywhere.
        let still = photos.frame.minY
        let from = photos.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 70)), withVelocity: .slow, thenHoldForDuration: 0.3)
        XCTAssertGreaterThan(photos.frame.minY, still + 30)
        says("Photo 2 of 3: In the clamps")

        // Opened: another order, one more, and a caption.
        photos.tap()
        XCTAssertTrue(app.navigationBars["3 Photos"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1)
        shot("photos-editor")
        XCTAssertEqual(field(2).value as? String, "In the clamps")
        let handles = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reorder'"))
        XCTAssertEqual(handles.count, 3)
        handles.element(boundBy: 2).press(forDuration: 0.6, thenDragTo: handles.element(boundBy: 0), withVelocity: .slow, thenHoldForDuration: 0.5)
        wait("the last is first") { (field(1).value as? String) == "Out of them" }
        app.swipeUp()
        app.buttons["photos.add"].tap()
        choose([.orange], "gallery-adding")
        XCTAssertTrue(app.navigationBars["4 Photos"].waitForExistence(timeout: 20))
        field(4).tap()
        app.typeText("Done\n")
        shot("photos-editor-four")
        app.buttons["photos.done"].tap()
        says("Photo 4 of 4: Done")
        XCTAssertEqual(shownPhoto(), .orange)
        shot("gallery-four")
        XCTAssertTrue(text.contains("Above it.") && text.contains("Below it."))

        // They go up when it is saved, in their order.
        XCTAssertNil(ask("/post", ["slug": slug]))
        saveIt()
        let content = onTheSite(slug)
        let found = paths(content)
        XCTAssertEqual(content, "Above it.\n\n```gallery\n![Out of them](\(found[0]))\n![](\(found[1]))\n![In the clamps](\(found[2]))\n![Done](\(found[3]))\n```\n\nBelow it.\n")
        XCTAssertEqual(Set(found).count, 4)
        app.buttons["preview"].tap()
        let web = app.webViews.firstMatch
        XCTAssertTrue(large("Out of them").waitForExistence(timeout: 20), "the site draws it as a gallery")
        Thread.sleep(forTimeInterval: 2)
        shot("gallery-preview")
        // In the site's margins (src/styles.css, .site-page), captions too.
        let width = min(web.frame.width - 40, 46 * 16), left = web.frame.midX - width / 2
        for text in ["Above it.", "Out of them", "Below it."] { XCTAssertEqual(web.staticTexts[text].firstMatch.frame.minX, left, accuracy: 2, text) }
        // Most of the page's width, with some of the next one beside it.
        let photo = large("Out of them").frame
        XCTAssertEqual(photo.minX, left, accuracy: 1)
        XCTAssertTrue((width * 0.85...width - 10).contains(photo.width), "\(photo) in \(width)")
        XCTAssertLessThan(large("").frame.minX, web.frame.maxX - 15)
        app.buttons["preview.done"].tap()

        // Down to one, which is a photo again and keeps its caption.
        photos.tap()
        Thread.sleep(forTimeInterval: 1)
        for left in [3, 2, 1] {
            // The round button before a row, which asks once more.
            let row = field(left == 1 ? 2 : 1)
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: row.frame.minX - 104, dy: row.frame.midY)).tap()
            app.buttons["Delete"].firstMatch.tap()
            XCTAssertTrue(app.navigationBars[left == 1 ? "Photo" : "\(left) Photos"].waitForExistence(timeout: 5))
        }
        shot("photos-editor-one")
        app.buttons["photos.done"].tap()
        says("Photo: In the clamps")
        XCTAssertEqual(shownPhoto(), .red)
        shot("gallery-single")
        saveIt()
        XCTAssertEqual(onTheSite(slug), "Above it.\n\n![In the clamps](\(found[2]))\n\nBelow it.\n")
        // What was taken out is still the site's.
        for path in found { XCTAssertEqual(onSite(path), 200) }

        // And undo has all of them back, one at a time.
        page.tap()
        app.buttons["Undo"].tap()
        says("Photo 1 of 2: In the clamps")
        app.buttons["Undo"].tap()
        app.buttons["Undo"].tap()
        wait("all four") { photos.label.contains(" of 4") }
        saveIt()
        XCTAssertEqual(onTheSite(slug), content, "the same files, and none sent twice")
    }

    /// Photos are in the preview as they will be on the site, before any of
    /// them is, among ones that are, and after; and open large. Looking sends
    /// nothing and changes nothing.
    func testPreviewBeforeSaving() {
        launch()
        signIn()
        let sent = filesSent
        compose()
        let (title, slug) = newTitle("Test things")
        app.typeText("\(title)\nHello\n")
        insert([.blue, .red], "preview-picker")
        app.textViews["caption"].tap()
        app.typeText("Glue")
        photos.swipeLeft()
        says("Photo 2 of 2")
        app.typeText("Clamps")

        app.buttons["preview"].tap()
        let web = app.webViews.firstMatch
        XCTAssertTrue(large("Glue").waitForExistence(timeout: 20), "a gallery not saved yet is in the preview")
        XCTAssertEqual(color(large("Glue")), .blue)
        XCTAssertTrue(web.staticTexts["Glue"].exists)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'not shown yet'")).firstMatch.exists)
        XCTAssertLessThan(large("Clamps").frame.minX, web.frame.maxX - 15, "some of the next one shows")
        Thread.sleep(forTimeInterval: 1)
        shot("preview-unsaved")
        let place = large("Glue").frame.minY

        // A swipe is not a tap, and the last one has its place.
        large("Glue").swipeLeft()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertFalse(web.buttons["Close"].exists)
        XCTAssertEqual(color(large("Clamps")), .red)
        XCTAssertLessThanOrEqual(large("Clamps").frame.maxX, web.frame.maxX)
        shot("preview-unsaved-second")

        // Opened, it is the one tapped, over everything.
        large("Clamps").tap()
        XCTAssertTrue(web.buttons["Close"].waitForExistence(timeout: 5))
        XCTAssertTrue(web.staticTexts["2 of 2"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["preview.done"].waitForNonExistence(timeout: 5), "the app's own bar makes way")
        Thread.sleep(forTimeInterval: 1)
        shot("preview-large")
        XCTAssertEqual(seen(at: [CGPoint(x: app.frame.midX, y: app.frame.midY)])[0], .red)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).press(forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)), withVelocity: .fast, thenHoldForDuration: 0)
        XCTAssertTrue(web.staticTexts["1 of 2"].waitForExistence(timeout: 5))
        web.buttons["Next"].firstMatch.tap()
        XCTAssertTrue(web.staticTexts["2 of 2"].waitForExistence(timeout: 5))
        web.buttons["Previous"].firstMatch.tap()
        XCTAssertTrue(web.staticTexts["1 of 2"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.6)
        web.buttons["Close"].tap()

        // Back where it was, at the one that was being looked at.
        XCTAssertTrue(app.buttons["preview.done"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1.2)
        XCTAssertEqual(color(large("Glue")), .blue)
        XCTAssertEqual(large("Glue").frame.minY, place, accuracy: 1)
        shot("preview-closed")
        app.buttons["preview.done"].tap()
        XCTAssertTrue(standing("Unsaved").waitForExistence(timeout: 5))
        XCTAssertNil(ask("/post", ["slug": slug]), "nothing was saved")
        XCTAssertEqual(filesSent, sent, "and nothing was sent")

        // Saved, and one more added: two are the site's and one is here.
        saveIt()
        let saved = onTheSite(slug)
        XCTAssertEqual(paths(saved).count, 2)
        photos.tap()
        XCTAssertTrue(app.navigationBars["2 Photos"].waitForExistence(timeout: 5))
        app.swipeUp()
        app.buttons["photos.add"].tap()
        choose([.green], "preview-adding")
        XCTAssertTrue(app.navigationBars["3 Photos"].waitForExistence(timeout: 20))
        field(3).tap()
        app.typeText("From here\n")
        // The new one first.
        let handles = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reorder'"))
        handles.element(boundBy: 2).press(forDuration: 0.6, thenDragTo: handles.element(boundBy: 0), withVelocity: .slow, thenHoldForDuration: 0.5)
        wait("the last is first") { (field(1).value as? String) == "From here" }
        app.buttons["photos.done"].tap()
        for isSaved in [false, true] {
            if isSaved { saveIt() }
            app.buttons["preview"].tap()
            XCTAssertTrue(large("From here").waitForExistence(timeout: 20))
            XCTAssertEqual(color(large("From here")), .green)
            Thread.sleep(forTimeInterval: 1)
            shot(isSaved ? "preview-saved" : "preview-mixed")
            for (from, to, wanted) in [("From here", "Glue", Plain.blue), ("Glue", "Clamps", .red)] {
                large(from).swipeLeft()
                Thread.sleep(forTimeInterval: 1)
                XCTAssertEqual(color(large(to)), wanted)
            }
            app.buttons["preview.done"].tap()
            if !isSaved { XCTAssertEqual(onTheSite(slug), saved, "looking saved nothing") }
        }
        XCTAssertFalse(onTheSite(slug)!.contains("schier-preview"))
        XCTAssertEqual(filesSent, sent! + 3)
    }

    /// A single photo, and what the web makes of it and sends back.
    func testSharedWithTheWeb() {
        launch()
        signIn()
        compose()
        let (title, slug) = newTitle("Shared Photos")
        app.typeText("\(title)\nFrom the phone.\n")
        insert([.green], "single-picker")
        says("Photo")
        app.textViews["caption"].tap()
        app.typeText("Just one")
        shot("single-inline")
        saveIt()
        let one = paths(onTheSite(slug))[0]
        XCTAssertEqual(onTheSite(slug), "From the phone.\n\n![Just one](\(one))\n")

        // The web editor makes a gallery of it, as its card writes one.
        let web = "From the phone.\n\n```gallery\n![It's *one* of two](\(one))\n![](\(one))\n```\n\nFrom the web.\n"
        ask("/edit", ["slug": slug, "content": web])
        back()
        app.terminate()
        launch(fresh: false)
        app.staticTexts[title].firstMatch.tap()
        XCTAssertTrue(page.waitForExistence(timeout: 10), "it is edited here, not only read")
        says("Photo 1 of 2: It's *one* of two")
        XCTAssertFalse(save.isEnabled, "opening it changes nothing")
        photos.tap()
        XCTAssertTrue(app.navigationBars["2 Photos"].waitForExistence(timeout: 5))
        field(2).tap()
        app.typeText("And two [of] it\n")
        app.buttons["photos.done"].tap()
        shot("gallery-from-the-web")
        saveIt()
        XCTAssertEqual(onTheSite(slug), web.replacingOccurrences(of: "![](", with: "![And two \\[of\\] it]("))

        // A version from before is brought back whole.
        app.buttons["details"].tap()
        app.buttons["versions"].firstMatch.tap()
        XCTAssertTrue(app.buttons["revision.1"].waitForExistence(timeout: 20))
        let first = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'revision.'")).element(boundBy: 1)
        first.tap()
        XCTAssertTrue(app.buttons["revision.restore"].waitForExistence(timeout: 20))
        shot("gallery-version")
        app.buttons["revision.restore"].tap()
        app.buttons["Restore"].tap()
        XCTAssertTrue(page.waitForExistence(timeout: 20))
        wait("restored") { onTheSite(slug)?.contains("And two") == false }
        XCTAssertTrue(photos.waitForExistence(timeout: 10))

        // A post with a line in its gallery the app would lose is read.
        ask("/edit", ["slug": slug, "content": "```gallery\n![](\(one))\nA note to myself\n```\n"])
        let other = app.navigationBars.buttons.element(boundBy: 0)
        other.tap()
        app.terminate()
        launch(fresh: false)
        app.staticTexts[title].firstMatch.tap()
        XCTAssertTrue(app.buttons["details"].waitForExistence(timeout: 10) || app.buttons["edit.web"].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 3)
        shot("gallery-not-edited")
        XCTAssertTrue(onTheSite(slug)!.contains("A note to myself"))
    }

    /// Chosen with no connection, killed, and saved when there is one.
    func testAGalleryWaitsForAConnection() {
        launch()
        signIn()
        compose()
        let (title, slug) = newTitle("In the shed")
        app.typeText("\(title)\nNo signal here.\n")
        insert([.orange, .blue], "offline-picker")
        says("Photo 1 of 2")
        ask("/off")
        addTeardownBlock { self.ask("/on") }
        save.tap()
        XCTAssertTrue(app.alerts["The save did not finish"].waitForExistence(timeout: 40))
        app.alerts.buttons["OK"].tap()
        shot("gallery-offline")
        app.terminate()
        launch(fresh: false)
        app.staticTexts[title].firstMatch.tap()
        XCTAssertTrue(page.waitForExistence(timeout: 5))
        says("Photo 1 of 2")
        XCTAssertEqual(shownPhoto(), .orange)
        ask("/on")
        saveIt()
        let found = paths(onTheSite(slug))
        XCTAssertEqual(found.count, 2)
        XCTAssertEqual(onTheSite(slug), "No signal here.\n\n```gallery\n![](\(found[0]))\n![](\(found[1]))\n```\n")
        shot("gallery-saved")
    }
}
