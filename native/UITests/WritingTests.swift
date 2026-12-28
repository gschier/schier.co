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
    func launch(fresh: Bool = true, _ arguments: [String] = []) {
        app.launchEnvironment = ["SCHIER_SITE": site]
        if fresh { app.launchEnvironment["SCHIER_FRESH"] = "1" }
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
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "a new post is ready to type in")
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
            email.tap()
            email.typeText("owner@example.invalid")
            let password = web.secureTextFields.firstMatch
            password.tap()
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
}
