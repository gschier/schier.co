import Foundation
import Testing
@testable import SchierKit

/// A screen whose text is seen from 116 to 486, scrolled to 7000, as it is on
/// a phone with the keyboard up.
struct CursorHoldTests {
    let offset: CGFloat = 7000
    let top: CGFloat = 116
    let bottom: CGFloat = 486

    func hold(at screen: CGFloat) -> CursorHold { CursorHold(at: CGPoint(x: 200, y: offset + screen), offset: offset) }
    func nudge(_ hold: CursorHold, _ minY: CGFloat, _ height: CGFloat = 22) -> CGFloat {
        hold.nudge(caret: offset + minY, offset + minY + height, top: offset + top, bottom: offset + bottom)
    }

    @Test func nothingMovesWhileTheCaretIsSeen() {
        for y in [top, 300, bottom - 22] {
            let hold = hold(at: y + 11)
            #expect(nudge(hold, y) == 0, "touching an edge is seen")
            #expect(hold.speed(top: top, bottom: bottom) == 0)
        }
    }

    @Test func anEdgeGivesNoMoreThanItTakes() {
        #expect(nudge(hold(at: 480), 470) == 6)
        #expect(nudge(hold(at: 120), 110) == -6)
    }

    @Test func aSmallStepOntoAPhotoIsNoLeap() {
        // Its caret is as tall as it is, most of it under the bar.
        var hold = hold(at: 440)
        hold.move(to: CGPoint(x: 200, y: offset + 460))
        #expect(nudge(hold, 460, 500) == 2)
        // From below, onto its last part.
        hold.move(to: CGPoint(x: 200, y: offset + 130))
        #expect(nudge(hold, -360, 500) == -4)
    }

    @Test func thePageKeepsGoingOnlyWellPastAnEdge() {
        var hold = hold(at: 475)
        hold.move(to: CGPoint(x: 200, y: offset + bottom + 30))
        #expect(hold.speed(top: top, bottom: bottom) == 0)
        hold.move(to: CGPoint(x: 200, y: offset + bottom + 60))
        let slow = hold.speed(top: top, bottom: bottom)
        hold.move(to: CGPoint(x: 200, y: offset + bottom + 80))
        #expect(slow > 0 && hold.speed(top: top, bottom: bottom) > slow)
        hold.move(to: CGPoint(x: 200, y: offset - 900))
        #expect(hold.speed(top: top, bottom: bottom) == -CursorHold.fastest)
        // Back among the text, it stops.
        hold.move(to: CGPoint(x: 200, y: offset + 300))
        #expect(hold.speed(top: top, bottom: bottom) == 0)
    }

    /// The jump of three screens: the keyboard's next point knows nothing of
    /// what was scrolled, and the caret went back to where that was.
    @Test func whatWasScrolledIsNotTakenBack() {
        var hold = hold(at: 475)
        hold.move(to: CGPoint(x: 200, y: offset + 560))
        for _ in 0..<300 { hold.carry(8) }
        hold.move(to: CGPoint(x: 204, y: offset + 559))
        #expect(hold.target == CGPoint(x: 204, y: offset + 559 + 2400))
        #expect(hold.speed(top: top, bottom: bottom) > 0, "and the finger is as far past the edge as it was")
    }
}
