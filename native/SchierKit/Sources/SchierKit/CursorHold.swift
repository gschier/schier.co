import Foundation

/// The space bar held to move the caret: where the finger has taken it, and
/// what the page may scroll for it. The page stands still while the caret can
/// be seen, moves no more than it takes when the caret is under an edge, and
/// keeps going only while the finger is well past one.
///
/// Heights are down the page, but for those said to be on the screen, which
/// are from the top of the view.
public struct CursorHold: Sendable {
    /// How far past an edge the finger goes before the page keeps going.
    static let slack: CGFloat = 36
    static let slowest: CGFloat = 40
    static let fastest: CGFloat = 480
    /// A caret taller than this is a photo's or a widget's, and this much of
    /// it is enough to see.
    static let tall: CGFloat = 100
    static let enough: CGFloat = 28

    private let offset: CGFloat
    private var point: CGPoint
    private var carried: CGFloat = 0

    /// Begins at [point], where it can be seen once the page is scrolled to
    /// [offset].
    public init(at point: CGPoint, offset: CGFloat) {
        self.point = point
        self.offset = offset
    }

    /// The finger has moved the caret to [point], as the keyboard counts it:
    /// from where it began, knowing nothing of what was scrolled since.
    public mutating func move(to point: CGPoint) { self.point = point }

    /// The page scrolled under the finger, which goes along with it.
    public mutating func carry(_ step: CGFloat) { carried += step }

    /// Where the caret is wanted.
    public var target: CGPoint { CGPoint(x: point.x, y: point.y + carried) }

    /// How fast to scroll, in points a second, down being more than zero,
    /// while [top] to [bottom] of the screen can be seen.
    public func speed(top: CGFloat, bottom: CGFloat) -> CGFloat {
        let finger = point.y - offset
        let below = finger - bottom - Self.slack, above = top - finger - Self.slack
        func pace(_ past: CGFloat) -> CGFloat { min(Self.slowest + past * 6, Self.fastest) }
        return below > 0 ? pace(below) : above > 0 ? -pace(above) : 0
    }

    /// The least to scroll so a caret from [minY] to [maxY] is seen whole
    /// between [top] and [bottom]. Of one as tall as a photo, only the part
    /// near the finger, or a small step onto it would be a leap.
    public func nudge(caret minY: CGFloat, _ maxY: CGFloat, top: CGFloat, bottom: CGFloat) -> CGFloat {
        var minY = minY, maxY = maxY
        if maxY - minY > Self.tall {
            minY = min(max(target.y - Self.enough / 2, minY), maxY - Self.enough)
            maxY = minY + Self.enough
        }
        return maxY > bottom ? maxY - bottom : minY < top ? minY - top : 0
    }
}
