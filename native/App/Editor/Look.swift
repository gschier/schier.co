import SchierKit
import SwiftUI
import UIKit

/// How the page looks: one face, a few sizes, and a lot of room.
enum Look {
    static let accent = UIColor(named: "AccentColor")!
    static let paper = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.082, green: 0.094, blue: 0.114, alpha: 1) : .white }
    /// The page the site draws a post of this accent on, behind it while it
    /// loads.
    static func sitePaper(_ accent: String?) -> UIColor {
        let palette = Palette(accent: accent ?? "")
        return UIColor { UIColor(hex: $0.userInterfaceStyle == .dark ? palette.dark.paper : palette.light.paper) }
    }
    static let ink = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.89, green: 0.91, blue: 0.94, alpha: 1) : UIColor(red: 0.11, green: 0.13, blue: 0.16, alpha: 1) }
    static let faded = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.60, green: 0.65, blue: 0.72, alpha: 1) : UIColor(red: 0.41, green: 0.46, blue: 0.53, alpha: 1) }
    /// Marks and rules: there, and no more.
    static let faint = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.17) : UIColor(red: 0.1, green: 0.2, blue: 0.35, alpha: 0.16) }
    static let codeGround = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.06) : UIColor(red: 0.1, green: 0.25, blue: 0.5, alpha: 0.05) }

    /// How far a list or quote is set in, for each level.
    static let step: CGFloat = 26
    static let codePadding: CGFloat = 14
    /// The room above code, for its language.
    static let codeHead: CGFloat = 30
    static let widestColumn: CGFloat = 680

    private static func scaled(_ size: CGFloat, _ weight: UIFont.Weight, _ style: UIFont.TextStyle, mono: Bool = false) -> UIFont {
        UIFontMetrics(forTextStyle: style).scaledFont(for: mono ? .monospacedSystemFont(ofSize: size, weight: weight) : .systemFont(ofSize: size, weight: weight))
    }

    /// The fonts for the text size in use, made once for each.
    @MainActor struct Fonts {
        let title = scaled(29, .bold, .title1)
        let heading = scaled(23, .bold, .title2)
        let subheading = scaled(19, .semibold, .title3)
        let body = scaled(18, .regular, .body)
        let code = scaled(15, .regular, .body, mono: true)
        let caption = scaled(15, .regular, .subheadline)
        let small = scaled(13, .medium, .footnote)
        private var styled: [String: UIFont] = [:]

        mutating func font(_ mark: BlockMark, _ style: InlineStyle) -> UIFont {
            let base: UIFont = switch mark.kind {
            case .title: title
            case .text(.heading): heading
            case .text(.subheading): subheading
            case .code: code
            default: body
            }
            guard !style.isEmpty else { return base }
            let key = "\(base.pointSize)-\(base.fontName)-\(style.rawValue)"
            if let font = styled[key] { return font }
            var font = style.contains(.code) ? UIFont.monospacedSystemFont(ofSize: base.pointSize * 0.88, weight: .regular) : base
            var traits = font.fontDescriptor.symbolicTraits
            if style.contains(.bold) { traits.insert(.traitBold) }
            if style.contains(.italic) { traits.insert(.traitItalic) }
            if let descriptor = font.fontDescriptor.withSymbolicTraits(traits) { font = UIFont(descriptor: descriptor, size: 0) }
            styled[key] = font
            return font
        }
    }

    static var fonts = Fonts()

    static func paragraphStyle(_ text: EditorText, _ range: NSRange, _ mark: BlockMark) -> NSParagraphStyle {
        let style = NSMutableParagraphStyle()
        let body = fonts.body.pointSize
        style.lineSpacing = body * 0.36
        style.paragraphSpacing = body * 0.62
        switch mark.kind {
        case .title:
            style.lineSpacing = 2
            style.paragraphSpacing = body * 0.7
        case .text(.heading):
            style.lineSpacing = 2
            style.paragraphSpacingBefore = body * 0.9
            style.paragraphSpacing = body * 0.42
        case .text(.subheading):
            style.lineSpacing = 2
            style.paragraphSpacingBefore = body * 0.55
            style.paragraphSpacing = body * 0.3
        case .text(.quote):
            style.firstLineHeadIndent = 20
            style.headIndent = 20
        case .text(.bullet(let level)), .text(.numbered(let level)):
            style.firstLineHeadIndent = step * CGFloat(level + 1)
            style.headIndent = style.firstLineHeadIndent
            style.paragraphSpacing = body * 0.24
            // Room again where the list ends.
            if text.end >= range.upperBound, text.mark(at: range.upperBound).text?.listLevel == nil { style.paragraphSpacing = body * 0.62 }
        case .code:
            style.firstLineHeadIndent = codePadding
            style.headIndent = codePadding
            style.tailIndent = -codePadding
            style.lineSpacing = 4
            style.paragraphSpacing = 0
            style.lineBreakMode = .byCharWrapping
            style.defaultTabInterval = fonts.code.pointSize * 0.6 * 4
            style.tabStops = []
            if let block = text.codeBlock(at: range.location) {
                if block.location == range.location { style.paragraphSpacingBefore = codeHead }
                if block.upperBound == range.upperBound { style.paragraphSpacing = codePadding + body * 0.7 }
            }
        case .object:
            style.lineSpacing = 0
            style.paragraphSpacing = body * 0.62
        case .text(.body): break
        }
        return style
    }

    /// Everything about how a character of [mark] in [style] is drawn.
    static func attributes(_ mark: BlockMark, _ style: InlineStyle, isLink: Bool) -> [NSAttributedString.Key: Any] {
        var out: [NSAttributedString.Key: Any] = [.font: fonts.font(mark, style), .foregroundColor: ink]
        if case .title = mark.kind { out[.kern] = -0.4 }
        if mark.text == .quote { out[.foregroundColor] = faded }
        if isLink {
            out[.foregroundColor] = accent
            out[.underlineStyle] = NSUnderlineStyle.single.rawValue
            out[.underlineColor] = accent.withAlphaComponent(0.35)
        }
        return out
    }
}

extension UIColor {
    var color: Color { Color(self) }

    /// From #rrggbb.
    convenience init(hex: String) {
        let all = Int(hex.dropFirst(), radix: 16) ?? 0
        self.init(red: CGFloat(all >> 16) / 255, green: CGFloat(all >> 8 & 255) / 255, blue: CGFloat(all & 255) / 255, alpha: 1)
    }

    /// As #rrggbb, the nearest the web can say.
    var hex: String {
        var (r, g, b): (CGFloat, CGFloat, CGFloat) = (0, 0, 0)
        getRed(&r, green: &g, blue: &b, alpha: nil)
        return Accent.hex(red: r, green: g, blue: b)
    }
}

/// An object's place in the text: a line as tall as the view laid over it.
nonisolated final class ObjectAttachment: NSTextAttachment {
    let id: UUID
    nonisolated(unsafe) var height: CGFloat = 80

    init(id: UUID) {
        self.id = id
        super.init(data: nil, ofType: nil)
        // Nothing of its own to see, rather than a missing file's icon.
        image = UIImage()
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func attachmentBounds(for textContainer: NSTextContainer?, proposedLineFragment lineFrag: CGRect, glyphPosition position: CGPoint, characterIndex charIndex: Int) -> CGRect {
        CGRect(x: 0, y: 0, width: max(lineFrag.width - 1, 1), height: height)
    }
}

/// Draws what is not text: bullets and numbers, a quote's bar, and the
/// ground under code. None of it is in the text, so the caret never meets it.
nonisolated final class PageLayout: NSLayoutManager {
    nonisolated(unsafe) weak var text: EditorText?

    /// All of the page is laid out, from the top. A text view turns this on,
    /// and then the height of what has not been seen is a guess that changes
    /// as it is scrolled to, typed in or moved through: the page jumps by
    /// screens, and seems to end before it does.
    override var allowsNonContiguousLayout: Bool {
        get { false }
        set {}
    }

    /// Where the lines of [range] are, without the room above and below.
    @MainActor func frame(of range: NSRange) -> CGRect {
        let glyphs = glyphRange(forCharacterRange: range, actualCharacterRange: nil)
        guard glyphs.length > 0 else { return .zero }
        var out = CGRect.null
        enumerateLineFragments(forGlyphRange: glyphs) { _, used, container, _, _ in
            out = out.union(CGRect(x: 0, y: used.minY, width: container.size.width, height: used.height))
        }
        return out.isNull ? .zero : out
    }

    override func drawBackground(forGlyphRange glyphs: NSRange, at origin: CGPoint) {
        super.drawBackground(forGlyphRange: glyphs, at: origin)
        // Text views draw on the main thread.
        nonisolated(unsafe) let layout = self
        MainActor.assumeIsolated { layout.drawMarks(glyphs, at: origin) }
    }

    @MainActor private func drawMarks(_ glyphs: NSRange, at origin: CGPoint) {
        guard let text, let context = UIGraphicsGetCurrentContext() else { return }
        var drawnTo = 0
        text.eachParagraph(in: characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)) { range, mark in
            guard range.location >= drawnTo else { return }
            switch mark.kind {
            case .code:
                guard let block = text.codeBlock(at: range.location) else { return }
                drawnTo = block.upperBound
                let lines = frame(of: block)
                let ground = CGRect(x: 0, y: lines.minY - Look.codeHead + 4, width: lines.width, height: lines.height + Look.codeHead + Look.codePadding - 6).offsetBy(dx: origin.x, dy: origin.y)
                Look.codeGround.setFill()
                UIBezierPath(roundedRect: ground, cornerRadius: 10).fill()
            case .text(.quote):
                var whole = range
                while whole.upperBound < text.storage.length, text.mark(at: whole.upperBound).text == .quote { whole = whole.union(text.paragraph(at: whole.upperBound)) }
                while whole.location > 0, text.mark(at: whole.location - 1).text == .quote { whole = whole.union(text.paragraph(at: whole.location - 1)) }
                drawnTo = whole.upperBound
                let lines = frame(of: whole)
                Look.accent.withAlphaComponent(0.4).setFill()
                UIBezierPath(roundedRect: CGRect(x: 2, y: lines.minY, width: 3, height: lines.height - 5).offsetBy(dx: origin.x, dy: origin.y), cornerRadius: 1.5).fill()
            case .text(.bullet(let level)):
                let line = lineFragmentRect(forGlyphAt: glyphIndexForCharacter(at: range.location), effectiveRange: nil)
                let baseline = location(forGlyphAt: glyphIndexForCharacter(at: range.location)).y
                let size = Look.fonts.body.pointSize
                let middle = CGPoint(x: origin.x + Look.step * CGFloat(level) + 11, y: origin.y + line.minY + baseline - Look.fonts.body.xHeight / 2 - 0.5)
                let radius = size * 0.13
                let dot = CGRect(x: middle.x - radius, y: middle.y - radius, width: radius * 2, height: radius * 2)
                if level % 2 == 0 {
                    Look.accent.setFill()
                    context.fillEllipse(in: dot)
                } else {
                    Look.accent.setStroke()
                    context.setLineWidth(1.4)
                    context.strokeEllipse(in: dot)
                }
            case .text(.numbered(let level)):
                let line = lineFragmentRect(forGlyphAt: glyphIndexForCharacter(at: range.location), effectiveRange: nil)
                let baseline = location(forGlyphAt: glyphIndexForCharacter(at: range.location)).y
                let font = UIFont.monospacedDigitSystemFont(ofSize: Look.fonts.body.pointSize * 0.9, weight: .medium)
                let number = NSAttributedString(string: "\(text.number(at: range.location)).", attributes: [.font: font, .foregroundColor: Look.accent])
                let width = number.size().width
                number.draw(at: CGPoint(x: origin.x + Look.step * CGFloat(level + 1) - width - 7, y: origin.y + line.minY + baseline - font.ascender))
            default: break
            }
            // Code inside a line has its ground drawn behind it.
            if mark.text != nil { inlineCode(range, at: origin) }
        }
    }

    @MainActor private func inlineCode(_ range: NSRange, at origin: CGPoint) {
        guard let storage = textStorage, let container = textContainers.first else { return }
        storage.enumerateAttribute(.inlineStyle, in: range) { value, run, _ in
            guard InlineStyle(rawValue: (value as? NSNumber)?.intValue ?? 0).contains(.code) else { return }
            Look.codeGround.setFill()
            let font = storage.attribute(.font, at: run.location, effectiveRange: nil) as? UIFont ?? Look.fonts.code
            enumerateEnclosingRects(forGlyphRange: glyphRange(forCharacterRange: run, actualCharacterRange: nil), withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0), in: container) { rect, _ in
                let box = CGRect(x: rect.minX - 2.5, y: rect.minY, width: rect.width + 5, height: min(rect.height, font.lineHeight + 3)).offsetBy(dx: origin.x, dy: origin.y)
                UIBezierPath(roundedRect: box, cornerRadius: 4).fill()
            }
        }
    }
}
