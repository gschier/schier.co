import Foundation

/// A post as the app edits it. This, not Markdown, is what is kept on the
/// device, so nothing about it is lost or reinterpreted when it is opened
/// again. MarkdownWriter turns it into what the site stores.
public struct PostDocument: Codable, Hashable, Sendable {
    public var title: String
    public var blocks: [Block]

    public init(title: String = "", blocks: [Block] = []) {
        self.title = title
        self.blocks = blocks
    }

    public var isEmpty: Bool {
        title.allSatisfy(\.isWhitespace) && blocks.allSatisfy(\.isBlank)
    }

    /// The words of the body, for the library's search and snippets.
    public var plainText: String {
        blocks.compactMap { block in
            switch block {
            case .paragraph(let p): p.text
            case .code(let c): c.text
            case .media(let m): m.caption
            case .widget, .divider, .summaryBreak: nil
            }
        }
        .filter { !$0.isEmpty }
        .joined(separator: "\n")
    }

    /// Roughly how much there is, to notice when a good part of it goes. An
    /// object is a paragraph's worth.
    var weight: Int {
        blocks.reduce(title.utf8.count) {
            switch $1 {
            case .paragraph(let p): $0 + p.spans.reduce(0) { $0 + $1.text.utf8.count }
            case .code(let c): $0 + c.text.utf8.count
            case .media, .widget: $0 + 200
            case .divider, .summaryBreak: $0 + 1
            }
        }
    }

    public var media: [MediaBlock] {
        blocks.compactMap { if case .media(let m) = $0 { m } else { nil } }
    }

    public var widgets: [WidgetBlock] {
        blocks.compactMap { if case .widget(let w) = $0 { w } else { nil } }
    }
}

public enum Block: Codable, Hashable, Sendable {
    case paragraph(Paragraph)
    case code(CodeBlock)
    case media(MediaBlock)
    case widget(WidgetBlock)
    case divider
    /// Where the post's summary ends: the site's `<!--more-->`.
    case summaryBreak

    var isBlank: Bool {
        if case .paragraph(let p) = self { return p.text.allSatisfy(\.isWhitespace) }
        return false
    }
}

/// A run of text. A line break inside a paragraph is U+2028.
public struct Paragraph: Codable, Hashable, Sendable {
    public var kind: ParagraphKind
    public var spans: [Span]

    public init(_ kind: ParagraphKind = .body, _ spans: [Span] = []) {
        self.kind = kind
        self.spans = spans
    }

    public init(_ kind: ParagraphKind = .body, _ text: String) {
        self.init(kind, text.isEmpty ? [] : [Span(text)])
    }

    public var text: String { spans.map(\.text).joined() }
}

public enum ParagraphKind: Codable, Hashable, Sendable {
    case body
    /// The site's H2; a post's title is its H1.
    case heading
    /// H3.
    case subheading
    case quote
    case bullet(level: Int)
    case numbered(level: Int)

    /// How deep a list item is nested, from 0; nil for anything else.
    public var listLevel: Int? {
        switch self {
        case .bullet(let level), .numbered(let level): level
        default: nil
        }
    }

    public func atLevel(_ level: Int) -> ParagraphKind {
        switch self {
        case .bullet: .bullet(level: level)
        case .numbered: .numbered(level: level)
        default: self
        }
    }
}

public struct InlineStyle: OptionSet, Codable, Hashable, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }

    public static let bold = InlineStyle(rawValue: 1)
    public static let italic = InlineStyle(rawValue: 2)
    public static let code = InlineStyle(rawValue: 4)
}

public struct Span: Codable, Hashable, Sendable {
    public var text: String
    public var style: InlineStyle
    public var link: String?

    public init(_ text: String, _ style: InlineStyle = [], link: String? = nil) {
        self.text = text
        self.style = style
        self.link = link
    }

    /// [spans] with neighbours that look the same joined and empty ones gone.
    public static func merged(_ spans: [Span]) -> [Span] {
        spans.reduce(into: []) { out, span in
            guard !span.text.isEmpty else { return }
            if let last = out.last, last.style == span.style, last.link == span.link {
                out[out.count - 1].text += span.text
            } else {
                out.append(span)
            }
        }
    }
}

public struct CodeBlock: Codable, Hashable, Sendable {
    /// What follows the fence, as in swift. Empty for plain.
    public var language: String
    /// The code exactly as typed, lines joined by \n.
    public var text: String

    public init(language: String = "", text: String = "") {
        self.language = language
        self.text = text
    }
}

/// A photo or video on a line of its own. [asset] names its file on this
/// device and how its upload is going (PostRecord.assets); one that came
/// from the site has only [path].
public struct MediaBlock: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, Sendable { case image, video }

    public var kind: Kind
    public var asset: UUID?
    /// Where the site keeps it, `/media/...`, for one with no asset here.
    public var path: String?
    public var caption: String
    /// A video that plays muted, on a loop, with no controls.
    public var loops: Bool

    public init(kind: Kind, asset: UUID? = nil, path: String? = nil, caption: String = "", loops: Bool = false) {
        self.kind = kind
        self.asset = asset
        self.path = path
        self.caption = caption
        self.loops = loops
    }
}
