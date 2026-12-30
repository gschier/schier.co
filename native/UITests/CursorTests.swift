import UIKit
import XCTest

/// Moving about a long post: with the space bar held, which moves the caret
/// and not the page, and by hand, down to the end of it.
final class CursorTests: AppTestCase {
    /// A line of the post that can be found on the screen, to see by it how
    /// far the page has moved.
    private var ruler: XCUIElement { app.staticTexts["Summary ends here"].firstMatch }
    private var place: CGFloat { ruler.frame.minY }
    private var space: XCUICoordinate { app.keys["space"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)) }
    /// Where the text goes out of sight: the bar's top, or the screen's end.
    private var edge: CGFloat {
        let bar = app.buttons["Hide keyboard"].firstMatch
        return bar.exists ? bar.frame.minY : app.frame.maxY - 34
    }

    /// A new post with the ruler after [before] paragraphs and [after] more
    /// under it, and a photo last if [photo].
    private func write(_ before: Int, _ after: Int, photo: Bool = false) {
        launch()
        compose()
        app.typeText("A long one\n")
        warmKeys()
        func paste(_ numbers: ClosedRange<Int>) {
            UIPasteboard.general.string = numbers.map { "Paragraph \($0). " + String(repeating: "The quick brown fox jumps over the lazy dog near the river. ", count: 1 + $0 % 4) }.joined(separator: "\n")
            app.typeKey("v", modifierFlags: .command)
            Thread.sleep(forTimeInterval: 1.5)
        }
        paste(1...before)
        app.buttons["bar.insert"].firstMatch.tap()
        app.buttons["Summary Break"].firstMatch.tap()
        XCTAssertTrue(ruler.waitForExistence(timeout: 5))
        paste(1...after)
        if photo {
            let size = CGSize(width: 600, height: 900)
            UIPasteboard.general.image = UIGraphicsImageRenderer(size: size).image { context in
                UIColor.systemTeal.setFill()
                context.fill(CGRect(origin: .zero, size: size))
            }
            app.typeKey("v", modifierFlags: .command)
            XCTAssertTrue(app.textViews["caption"].waitForExistence(timeout: 10))
        }
        // Putting the keys away brings back the keyboard on the screen.
        hideKeyboard()
    }

    private func hideKeyboard() {
        let hide = app.buttons["Hide keyboard"].firstMatch
        if hide.exists { hide.tap() }
        XCTAssertTrue(hide.waitForNonExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.6)
    }

    /// Puts the caret in the text at a height on the screen.
    private func tap(_ y: CGFloat) {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 180, dy: y)).tap()
        XCTAssertTrue(app.keys["space"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1.2)
    }

    /// Drags the page by hand, at its very side, where there is no text.
    private func drag(_ from: CGFloat, _ to: CGFloat, fast: Bool = false) {
        let side = app.coordinate(withNormalizedOffset: .zero)
        side.withOffset(CGVector(dx: 8, dy: from)).press(forDuration: 0.02, thenDragTo: side.withOffset(CGVector(dx: 8, dy: to)), withVelocity: fast ? .fast : .default, thenHoldForDuration: fast ? 0 : 0.2)
    }

    /// Drags until the ruler is at [y], give or take, with the keyboard up.
    private func bringRuler(to y: CGFloat) {
        for _ in 0..<40 where abs(place - y) > 25 {
            let step = min(max(y - place, -230), 230)
            step > 0 ? drag(190, 190 + step) : drag(430, 430 + step)
        }
        Thread.sleep(forTimeInterval: 0.6)
        XCTAssertEqual(place, y, accuracy: 60)
    }

    /// Puts the caret on the first line under the buttons: by hand for the
    /// last of the way, since a tap that close to them is not the text's.
    private func tapAtTheTop() {
        tap(200)
        let side = app.coordinate(withNormalizedOffset: .zero)
        // Slowly, so it does not go on by itself.
        side.withOffset(CGVector(dx: 8, dy: 430)).press(forDuration: 0.02, thenDragTo: side.withOffset(CGVector(dx: 8, dy: 375)), withVelocity: .slow, thenHoldForDuration: 0.6)
        Thread.sleep(forTimeInterval: 0.6)
    }

    private func hold(_ seconds: TimeInterval, _ dx: CGFloat = 0, _ dy: CGFloat = 0, still: TimeInterval = 0.4) {
        if dx == 0, dy == 0 { space.press(forDuration: seconds) } else {
            space.press(forDuration: seconds, thenDragTo: space.withOffset(CGVector(dx: dx, dy: dy)), withVelocity: .slow, thenHoldForDuration: still)
        }
        Thread.sleep(forTimeInterval: 0.7)
    }

    private func isStill(_ was: CGFloat, _ why: String, _ line: UInt = #line) { XCTAssertEqual(place, was, accuracy: 1, why, line: line) }

    /// Deep in a long post, on the last line over the bar and the first under
    /// the buttons.
    func testHoldingSpaceMovesTheCaretAndNotThePage() {
        write(60, 40)
        tap(300)
        bringRuler(to: 260)
        for isTop in [false, true] {
            isTop ? tapAtTheTop() : tap(edge - 14)
            let was = place
            shot("space-\(isTop ? "top" : "bottom")-before")
            hold(3)
            isStill(was, "held and not moved")
            hold(3, 4)
            isStill(was, "held, then moved a very little")
            for (dx, dy) in [(5, 0), (-4, 0), (3, 2), (-3, -2), (70, 0), (-70, 0)] {
                hold(0.8, CGFloat(dx), CGFloat(dy))
                isStill(was, "moved \(dx), \(dy)")
            }
            shot("space-\(isTop ? "top" : "bottom")-after")
        }
        // What is typed goes where the caret was left, which is in sight.
        var was = place
        app.typeText("Some `code in it` here ")
        XCTAssertEqual(place, was, accuracy: 45, "a line more above the ruler, at most")
        // Code has a keyboard of its own, which waits until the hold is over.
        was = place
        hold(0.8, -60)
        isStill(was, "moved into code")
        shot("space-into-code")
    }

    /// Past the edges the page follows, no more than it takes, and goes on
    /// only while the finger is held well past one.
    func testMovingTheCaretPastTheEdges() {
        write(60, 40)
        tap(300)
        bringRuler(to: 260)
        tap(edge - 14)
        var was = place
        hold(0.8, 0, 34)
        XCTAssertLessThan(place, was - 5, "a line or two further down")
        XCTAssertGreaterThan(place, was - 75, "and no more")
        shot("space-line-down")

        was = place
        hold(0.8, 0, 82, still: 1.5)
        shot("space-held-down")
        XCTAssertLessThan(place, was - 80, "it goes on")
        XCTAssertGreaterThan(place, was - 900, "at a pace that can be followed")
        was = place
        hold(2, 4)
        isStill(was, "nothing is taken back")
        app.typeText("Down here ")
        XCTAssertEqual(place, was, accuracy: 20, "the caret is in sight")

        tapAtTheTop()
        was = place
        hold(0.8, 0, -40)
        XCTAssertGreaterThan(place, was + 2, "a line or two further up")
        XCTAssertLessThan(place, was + 75, "and no more")
        was = place
        hold(0.8, 0, -200, still: 1)
        shot("space-held-up")
        XCTAssertGreaterThan(place, was + 80)
        XCTAssertLessThan(place, was + 900)
        was = place
        app.typeText("Up here ")
        XCTAssertEqual(place, was, accuracy: 45, "the caret is in sight, and there is a line more above the ruler at most")
    }

    /// Typing on the last line in sight keeps to its line, and Return brings
    /// the next one up.
    func testTypingAtTheEdge() {
        write(60, 40)
        tap(300)
        bringRuler(to: 260)
        tap(edge - 30)
        hold(1.5)
        var was = place
        app.typeText("on ")
        XCTAssertEqual(place, was, accuracy: 20)
        was = place
        app.typeText("\nA line of its own")
        XCTAssertLessThan(place, was - 5)
        XCTAssertGreaterThan(place, was - 120)
        shot("typed-at-the-edge")
    }

    /// Down by hand as far as it goes, with the caret left far above.
    private func goToTheEnd(_ last: XCUIElement, _ why: String, _ line: UInt = #line) {
        for _ in 0..<60 {
            let was = last.frame.minY
            drag(430, 170, fast: true)
            if abs(last.frame.minY - was) < 1, last.frame.maxY < edge { break }
        }
        Thread.sleep(forTimeInterval: 1.5)
        let was = last.frame
        XCTAssertLessThan(was.maxY, edge - 40, "\(why): the end is in sight", line: line)
        XCTAssertGreaterThan(was.maxY, edge - 260, "\(why): and there is nothing past it", line: line)
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(last.frame.minY, was.minY, accuracy: 1, "\(why): and it stays there", line: line)
    }

    private func roundTheEnd(_ last: XCUIElement, _ name: String) {
        goToTheEnd(last, "no keyboard")
        shot("end-\(name)-hidden")
        for _ in 0..<4 { drag(190, 420) }
        tap(300)
        goToTheEnd(last, "keyboard up")
        shot("end-\(name)-keyboard")
        for _ in 0..<4 { drag(190, 420) }
        tap(edge - 14)
        hold(3, 4)
        hold(0.8, 0, 82, still: 1)
        goToTheEnd(last, "after the space bar")
        shot("end-\(name)-space")
        hideKeyboard()
        goToTheEnd(last, "keyboard put away")
        for _ in 0..<4 { drag(190, 420) }
        tap(300)
        goToTheEnd(last, "keyboard back")
        app.typeText("Up here ")
        goToTheEnd(last, "after typing far above")
        shot("end-\(name)-typed")
    }

    func testTheEndOfWordsCanBeReached() {
        write(150, 1)
        roundTheEnd(ruler, "words")
    }

    func testTheEndOfAPhotoCanBeReached() {
        write(60, 40, photo: true)
        roundTheEnd(app.textViews["caption"].firstMatch, "photo")
    }

    /// A post opened again is all there, however little of it has been seen:
    /// typing in the middle leaves the page where it is.
    func testTypingInTheMiddleOfAPostOpenedAgain() {
        write(60, 40)
        back()
        Thread.sleep(forTimeInterval: 1)
        app.terminate()
        launch(fresh: false)
        app.staticTexts["A long one"].firstMatch.tap()
        XCTAssertTrue(page.waitForExistence(timeout: 5))
        for _ in 0..<5 { drag(600, 250) }
        tap(300)
        let was = place
        app.typeText("Here ")
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(place, was, accuracy: 45, "a line more at most")
        shot("reopened-typed")
    }
}
