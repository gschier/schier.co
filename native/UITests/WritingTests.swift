import UIKit
import XCTest

/// Hands on the app, as a person's: the keyboard, the bar, the widgets and
/// the sheets. Run with scripts/ui-tests.sh, which starts the local site
/// some of these sign in to.
class AppTestCase: XCTestCase {
    let app = XCUIApplication()
    let site = ProcessInfo.processInfo.environment["SITE"] ?? "http://localhost:3217"

    var page: XCUIElement { app.textViews["page"] }

    override func setUp() {
        continueAfterFailure = false
    }

    /// Opens the app on the local site, with nothing in it when [fresh].
    func launch(fresh: Bool = true, dark: Bool = ProcessInfo.processInfo.environment["DARK"] != nil, _ arguments: [String] = []) {
        app.launchEnvironment = ["SCHIER_SITE": site]
        if fresh { app.launchEnvironment["SCHIER_FRESH"] = "1" }
        if dark { app.launchEnvironment["SCHIER_DARK"] = "1" }
        app.launchArguments = arguments
        app.launch()
    }

    /// Keeps a picture: with the results, and in SHOTS when it is set.
    func shot(_ name: String) {
        let picture = XCUIScreen.main.screenshot()
        let kept = XCTAttachment(screenshot: picture)
        kept.name = name
        kept.lifetime = .keepAlways
        add(kept)
        if let folder = ProcessInfo.processInfo.environment["SHOTS"] { try? picture.pngRepresentation.write(to: URL(filePath: "\(folder)/\(name).png")) }
    }

    func compose() {
        app.buttons["compose"].firstMatch.tap()
        XCTAssertTrue(page.waitForExistence(timeout: 5))
        // An iPad may keep its keyboard as a small bar of its own.
        let isReady = UIDevice.current.userInterfaceIdiom == .pad ? app.buttons["bar.insert"].firstMatch : app.keyboards.firstMatch
        XCTAssertTrue(isReady.waitForExistence(timeout: 5), "a new post is ready to type in")
        dismissTip()
    }

    /// The keyboard's own advice, the first time on a simulator.
    func dismissTip() {
        let tip = app.buttons["Continue"]
        if tip.exists { tip.tap() }
    }

    func back() { app.navigationBars.buttons.element(boundBy: 0).tap() }

    var text: String { page.value as? String ?? "" }
}

extension AppTestCase {
    /// Signs in as a person does: the system's question, the site's own
    /// form, and its Allow.
    func signIn() {
        app.buttons["account"].firstMatch.tap()
        app.buttons["sign.in"].firstMatch.tap()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let go = springboard.buttons["Continue"]
        if go.waitForExistence(timeout: 10) { go.tap() }
        let web = app.webViews.firstMatch
        let email = web.textFields.firstMatch
        if email.waitForExistence(timeout: 20) {
            let password = web.secureTextFields.firstMatch
            // The page's own script takes a moment, and what is typed before
            // it is lost; so what counts is what the field holds.
            for _ in 0..<5 where email.value as? String != "owner@example.invalid" {
                email.tap()
                Thread.sleep(forTimeInterval: 1.5)
                email.typeText("owner@example.invalid")
            }
            // As the keyboard comes up the page moves, and a tap can miss.
            for _ in 0..<5 where password.value(forKey: "hasKeyboardFocus") as? Bool != true {
                password.tap()
                Thread.sleep(forTimeInterval: 1)
            }
            password.typeText("local-only\n")
            // The system offers to keep it, in one process or another.
            for owner in [app, springboard, XCUIApplication(bundleIdentifier: "com.apple.SafariViewService")] {
                let no = owner.buttons["Not Now"]
                if no.waitForExistence(timeout: 4) { no.tap(); break }
            }
        }
        let allow = web.buttons["Allow"]
        XCTAssertTrue(allow.waitForExistence(timeout: 20))
        shot("sign-in-consent")
        allow.tap()
        XCTAssertTrue(app.staticTexts["Signed in"].waitForExistence(timeout: 20), "the browser comes back to the app by itself")
        shot("account")
        app.buttons["Done"].firstMatch.tap()
    }

    /// Asks scripts/local-site.mjs something past the app: /post for what
    /// the site has, /edit to save over it as someone else, /off and /on.
    @discardableResult
    func ask(_ path: String, _ query: [String: String] = [:]) -> [String: Any]? {
        var at = URLComponents(string: site)!
        at.port = at.port! + 1
        at.path = path
        at.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        var found: [String: Any]?
        let done = expectation(description: path)
        URLSession.shared.dataTask(with: at.url!) { data, response, _ in
            if (response as? HTTPURLResponse)?.statusCode == 200 { found = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] }
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 90)
        return found
    }

    func onTheSite(_ slug: String) -> String? { ask("/post", ["slug": slug])?["content"] as? String }

    /// A title of its own each run, since one in use gets a numbered
    /// address, and that address.
    func newTitle(_ name: String) -> (title: String, slug: String) {
        let title = "\(name) \(Int.random(in: 1000...9999))"
        return (title, title.lowercased().replacingOccurrences(of: " ", with: "-"))
    }

    /// The bar's word on where the post stands, while it says [words]. It
    /// comes and goes, so it is asked for by what it says.
    func standing(_ words: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "identifier == 'standing' AND label == %@", words)).firstMatch }
    var save: XCUIElement { app.buttons["save"].firstMatch }

    /// Presses Save and waits until there is nothing left to.
    func saveIt(_ file: StaticString = #filePath, _ line: UInt = #line) {
        XCTAssertTrue(save.isEnabled, "there is something to save", file: file, line: line)
        save.tap()
        saved(file, line)
    }

    func saved(_ file: StaticString = #filePath, _ line: UInt = #line) {
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: false, timeout: 20), file: file, line: line)
        XCTAssertTrue(standing("Saving…").waitForNonExistence(timeout: 60), file: file, line: line)
        XCTAssertFalse(save.isEnabled, "it was saved", file: file, line: line)
    }

    /// The simulator drops the first key of a hardware keyboard, while it
    /// puts the one on the screen away.
    func warmKeys() {
        app.typeKey(XCUIKeyboardKey.leftArrow.rawValue, modifierFlags: [])
        app.typeKey(XCUIKeyboardKey.rightArrow.rawValue, modifierFlags: [])
        Thread.sleep(forTimeInterval: 1)
    }

    /// The post called [title] in the list, scrolled to: other tests leave
    /// theirs above it.
    func inList(_ title: String) -> XCUIElement {
        let found = app.staticTexts[title].firstMatch
        for n in 0..<12 where !(found.waitForExistence(timeout: 3) && found.isHittable) { n < 5 ? app.swipeUp() : app.swipeDown() }
        return found
    }

    /// The local site's own word on a post, past the app.
    func onSite(_ path: String) -> Int {
        var status = 0
        let done = expectation(description: path)
        URLSession.shared.dataTask(with: URL(string: site + path)!) { _, response, _ in
            status = (response as? HTTPURLResponse)?.statusCode ?? 0
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 20)
        return status
    }
}

final class WritingTests: AppTestCase {
    func testWritingOfflineFromTheFirstTap() {
        launch()
        compose()
        shot("new-post")
        app.typeText("Sharpening a chisel\n")
        app.typeText("The first time I did this I used a **belt sander**, which *works* once. ")
        app.typeText("Then `240` grit.\n")
        app.typeText("## What you need\n")
        app.typeText("- A flat stone\nSome water\n\n")
        app.typeText("> Slow is smooth.\n\n")
        shot("writing")
        XCTAssertFalse(text.contains("**") || text.contains("##") || text.contains("`") || text.contains("- A"), text)
        app.typeText("```swift\nlet angle = 25\nprint(angle)\n\n")
        app.typeText("Then strop it.")
        shot("writing-code")

        back()
        XCTAssertTrue(app.staticTexts["Sharpening a chisel"].waitForExistence(timeout: 5))
        shot("library-offline")

        // Killed and opened again, it is all there.
        app.terminate()
        launch(fresh: false)
        app.staticTexts["Sharpening a chisel"].tap()
        XCTAssertTrue(page.waitForExistence(timeout: 5))
        XCTAssertTrue(text.contains("belt sander") && text.contains("Then strop it."))
        shot("reopened")
    }

    /// Everything the bar does, for someone who has never seen Markdown.
    func testFormattingFromTheBar() {
        launch()
        compose()
        app.typeText("Formatting\nPlain ")
        app.buttons["Bold"].tap()
        app.typeText("bold")
        app.buttons["Bold"].tap()
        app.typeText(" plain.\n")
        app.buttons["bar.style"].firstMatch.tap()
        shot("style-menu")
        app.buttons["Numbered List"].firstMatch.tap()
        app.typeText("First\nSecond\n")
        app.buttons["Indent"].tap()
        app.typeText("Inside")
        shot("list")
        app.typeText("\n\n\nAfter the list.\n")

        // A link, made of words already there.
        page.typeText("My site")
        page.selectLastWord()
        XCTAssertTrue(app.buttons["Link"].isEnabled)
        app.buttons["Link"].firstMatch.tap()
        let address = app.textFields["link.address"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.typeText("schier.co")
        shot("link")
        app.buttons["Done"].firstMatch.tap()

        // The summary's end, moved up a paragraph and back with undo.
        app.buttons["bar.insert"].firstMatch.tap()
        app.buttons["Summary Break"].firstMatch.tap()
        let summary = app.staticTexts["Summary ends here"]
        XCTAssertTrue(summary.waitForExistence(timeout: 5))
        let low = summary.frame.midY
        app.buttons["Summary break options"].tap()
        app.buttons["Move Up"].firstMatch.tap()
        XCTAssertLessThan(summary.frame.midY, low)
        let middle = summary.frame.midY
        app.buttons["Hide keyboard"].firstMatch.tap()
        // And carried by hand to just under the title.
        summary.press(forDuration: 0.8, thenDragTo: app.navigationBars.firstMatch, withVelocity: .slow, thenHoldForDuration: 0.5)
        Thread.sleep(forTimeInterval: 0.6)
        shot("summary-moved")
        XCTAssertLessThan(summary.frame.midY, middle - 100)
        page.tap()
        app.buttons["Undo"].tap()
        XCTAssertEqual(summary.frame.midY, middle, accuracy: 120)
        XCTAssertTrue(text.contains("After the list."))
    }

    func testPastingAPicture() {
        launch()
        compose()
        app.typeText("Pasted\nAbove it.\n")
        let size = CGSize(width: 600, height: 400)
        UIPasteboard.general.image = UIGraphicsImageRenderer(size: size).image { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            UIColor.white.setFill()
            context.cgContext.fillEllipse(in: CGRect(x: 200, y: 100, width: 200, height: 200))
        }
        warmKeys()
        app.typeKey("v", modifierFlags: .command)
        XCTAssertTrue(app.textViews["caption"].waitForExistence(timeout: 10), "the picture is in the text, with a caption to write")
        app.typeText("Below it.")
        shot("pasted-picture")
        XCTAssertTrue(text.contains("Above it.") && text.contains("Below it."))
        // It is on this device for good: here after the app is killed.
        Thread.sleep(forTimeInterval: 1)
        app.terminate()
        launch(fresh: false)
        app.staticTexts["Pasted"].tap()
        XCTAssertTrue(app.textViews["caption"].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1)
        shot("pasted-picture-reopened")
    }

    /// Keys tapped one by one, with what the keyboard does to them: a
    /// capital at the start, a word put right, an accent from a held key.
    func testTheKeysThemselves() {
        launch()
        compose()
        app.typeText("Keys\n")
        for key in ["T", "e", "h", "space", "c", "a", "f"] { app.keys[key].tap() }
        app.keys["e"].press(forDuration: 1.2, thenDragTo: app.keys["r"])
        app.keys["space"].tap()
        shot("keys")
        let body = text.components(separatedBy: "\n")[1]
        XCTAssertTrue(body.hasPrefix("The ") || body.hasPrefix("Teh "), body)
        XCTAssertTrue(body.contains("caf"), body)
        // Composing leaves one paragraph, and undo takes it back a piece at
        // a time.
        app.buttons["Undo"].tap()
        XCTAssertTrue(text.hasPrefix("Keys"))
        app.typeText("on")
        XCTAssertTrue(text.contains("on"))
    }

    func testDarkAndLarge() {
        launch(dark: true, ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
        compose()
        app.typeText("Large type\nWords you can read from across the room, with `code`.\n- An item\nAnother\n\n")
        shot("dark-large")
        back()
        XCTAssertTrue(app.staticTexts["Large type"].waitForExistence(timeout: 5))
        shot("dark-large-library")
    }

    func testDarkWriting() {
        launch(dark: true)
        compose()
        app.typeText("Late at night\nQuiet, with **one** lamp on and a [link](schier.co).\n## Then\n1. This\nThat\n\n> And the other.\n\n```swift\nlet lamp = true\n")
        shot("dark")
    }

    func testPasteCopyAndUndo() {
        launch()
        compose()
        app.typeText("Clipboard\nOne **two** three\n## Four\n")
        warmKeys()
        app.typeKey("a", modifierFlags: .command)
        app.typeKey("c", modifierFlags: .command)
        app.typeKey(XCUIKeyboardKey.rightArrow.rawValue, modifierFlags: [])
        app.typeKey("v", modifierFlags: .command)
        Thread.sleep(forTimeInterval: 0.5)
        shot("pasted")
        XCTAssertEqual(text.components(separatedBy: "One two three").count, 3, text)
        app.typeKey("z", modifierFlags: .command)
        Thread.sleep(forTimeInterval: 0.3)
        XCTAssertEqual(text.components(separatedBy: "One two three").count, 2, text)
        app.typeKey("z", modifierFlags: [.command, .shift])
        Thread.sleep(forTimeInterval: 0.3)
        XCTAssertEqual(text.components(separatedBy: "One two three").count, 3, text)
        // Everything goes, and comes back.
        app.typeKey("a", modifierFlags: .command)
        page.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertFalse(text.contains("One"))
        app.typeKey("z", modifierFlags: .command)
        XCTAssertTrue(text.contains("One two three"))
        // The keys for formatting.
        app.typeKey(XCUIKeyboardKey.downArrow.rawValue, modifierFlags: .command)
        app.typeKey("b", modifierFlags: .command)
        app.typeText("strong")
        XCTAssertTrue(app.buttons["Bold"].isSelected)
        app.typeKey("8", modifierFlags: [.command, .shift])
        app.typeKey("k", modifierFlags: .command)
        XCTAssertTrue(app.textFields["link.address"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].firstMatch.tap()
    }
}

extension XCUIElement {
    /// Selects the last word, which is where the caret is.
    func selectLastWord() {
        typeKey(XCUIKeyboardKey.leftArrow.rawValue, modifierFlags: [.option, .shift])
    }
}
