import Foundation
import SchierKit

// Documents, what they are written as, and how each should look on the
// site, shared with test/native.test.ts through Fixtures/contract.json: this
// side checks the app still writes the same Markdown, that side that the
// site's renderer shows it as the app does.
//
//   UPDATE_CONTRACT=1 swift test --filter contract     writes the file again
//   FUZZ=5000 FUZZ_OUT=/tmp/fuzz.json swift test --filter fuzz
//                                                      writes many more, for
//   CONTRACT=/tmp/fuzz.json node --test test/native.test.ts

struct ContractCase: Codable, Equatable {
    var name: String
    var markdown: String
    var blocks: [Seen]

    /// A block as a reader should see it.
    struct Seen: Codable, Equatable {
        var kind: String
        var level: Int?
        var text: String
        /// A digit for each code point of text: 1 bold, 2 italic, 4 code.
        var marks: String?
        var links: [String]?
        /// A code block's language, an image's address, a widget's pin.
        var of: String?
    }

    init(_ name: String, _ blocks: [Block]) {
        self.name = name
        markdown = MarkdownWriter().write(blocks)
        self.blocks = blocks.compactMap(Seen.init)
    }
}

extension ContractCase.Seen {
    init?(_ block: Block) {
        switch block {
        case .paragraph(let p):
            let text = p.text
            guard !text.allSatisfy({ $0.isWhitespace && !p.spans.contains { $0.style.contains(.code) } }) else { return nil }
            var level: Int?
            switch p.kind {
            case .body: kind = "p"
            case .heading: kind = "h2"
            case .subheading: kind = "h3"
            case .quote: kind = "quote"
            case .bullet(let l): kind = "ul"; level = l
            case .numbered(let l): kind = "ol"; level = l
            }
            self.level = level
            self.text = text
            marks = p.spans.map { span in String(repeating: String(span.style.rawValue), count: span.text.unicodeScalars.count) }.joined()
            // A link with nothing in it but space is only the space.
            links = Span.merged(p.spans.map { Span($0.text, link: $0.link) }).filter { !$0.text.allSatisfy(\.isWhitespace) }.compactMap(\.link)
        case .code(let c):
            kind = "code"; text = c.text; of = CodeBlock.cleanLanguage(c.language)
        case .media(let m):
            kind = m.kind.rawValue + (m.loops ? "-loop" : ""); text = m.caption; of = m.path
        case .gallery(let all):
            kind = "gallery"; text = all.map(\.caption).joined(separator: " | "); links = all.compactMap(\.path)
        case .widget(let w):
            kind = "widget"; text = w.fence; of = w.pin
        case .divider: kind = "hr"; text = ""
        case .summaryBreak: kind = "more"; text = ""
        }
    }
}

let helloDefinition = WidgetDefinition(
    name: "hello", version: 1, title: "Hello shapes", summary: "A row of shapes to click, for trying widgets out.",
    props: [
        PropSpec(key: "count", label: "Count", help: "How many shapes are in the row.", type: .number, default: .number(5), min: 1, max: 12, step: 1),
        PropSpec(key: "shape", label: "Shape", type: .enum, default: .string("bars"), options: [.init(value: "bars", label: "Bars"), .init(value: "dots", label: "Dots"), .init(value: "diamonds", label: "Diamonds")]),
        PropSpec(key: "animate", label: "Animate", type: .boolean, default: .bool(true)),
        PropSpec(key: "caption", label: "Caption", type: .string, default: .string("Click a shape to pick it.")),
    ]
)

private func p(_ kind: ParagraphKind = .body, _ spans: Span...) -> Block { .paragraph(Paragraph(kind, spans)) }
private func t(_ text: String, _ kind: ParagraphKind = .body) -> Block { .paragraph(Paragraph(kind, text)) }

let contractCases: [ContractCase] = [
    .init("plain paragraphs", [t("One paragraph."), t("Another, after a blank line.")]),
    .init("headings", [t("A section", .heading), t("Words."), t("A part of it", .subheading), t("C# and #hashtags", .heading), t("Ends in a #", .heading), t("An {#id} that is not one", .heading)]),
    .init("bold, italic, both and code", [p(.body, Span("Some "), Span("bold", .bold), Span(", some "), Span("italic", .italic), Span(", "), Span("both", [.bold, .italic]), Span(" and "), Span("code()", .code), Span("."))]),
    .init("styles inside styles", [
        p(.body, Span("all bold with ", .bold), Span("italic", [.bold, .italic])),
        p(.body, Span("italic", [.bold, .italic]), Span(" then bold", .bold)),
        p(.body, Span("bold ", .bold), Span("code", [.bold, .code]), Span(" bold", .bold)),
        p(.body, Span("a", .italic), Span("b", .bold), Span("c")),
    ]),
    .init("bold and italic inside words", [
        p(.body, Span("un"), Span("believ", .bold), Span("able")),
        p(.body, Span("un"), Span("believ", .italic), Span("able")),
        p(.body, Span("ends here,", .bold), Span("then more")),
        p(.body, Span("before"), Span("(this)", .bold), Span("after")),
        p(.body, Span("dashed", .italic), Span("—after")),
    ]),
    .init("spaces at the edges of styles", [p(.body, Span("a"), Span(" bold ", .bold), Span("b"), Span(" italic ", .italic), Span("c")), p(.body, Span("link", link: "https://example.com"), Span(" after"))]),
    .init("characters Markdown uses", [
        t("5 * 3 * 2 = 30, a_b_c, _this_ and [that](there)"), t("`ticks` and \\backslashes\\ and ~~struck~~"), t("<b>not bold</b> &amp; not an entity; a < b > c & d"),
        t("Snowman! ![not an image](x.png)"), t("snake_case_name and __init__"),
    ]),
    .init("lines that look like blocks", [
        t("# not a heading"), t("- not a list"), t("+ nor this"), t("* nor this"), t("1. nor this"), t("2) nor this"), t("> not a quote"), t("---"), t("==="), t("~~~"), t("```"), t("#hashtag stays"), t("-5 degrees"), t("2026. A year."),
        t("<!--more--> in the text"), t("| a | b |"),
    ]),
    .init("lines that look like blocks, in lists and quotes", [t("# not a heading", .bullet(level: 0)), t("- a dash", .bullet(level: 0)), t("1. a number", .numbered(level: 0)), t("> twice", .quote)]),
    .init("links", [
        p(.body, Span("Read "), Span("the docs", link: "https://example.com/a_b(c)?x=1&y=2"), Span(" now.")),
        p(.body, Span("a "), Span("bold link", .bold, link: "https://example.com"), Span(" and "), Span("half ", link: "/blog"), Span("half", .italic, link: "/blog"), Span(".")),
        p(.body, Span("wow!"), Span("link", link: "https://example.com")),
        p(.body, Span("brackets [in] it", link: "https://example.com/x y")),
        p(.body, Span("code", .code, link: "https://example.com")),
        p(.body, Span("mail", link: "mailto:greg@example.com")),
    ]),
    .init("addresses in the text", [
        p(.body, Span("See "), Span("https://example.com/some_long_path_", link: "https://example.com/some_long_path_"), Span(" there.")),
    ]),
    .init("lists", [t("one", .bullet(level: 0)), t("inside", .bullet(level: 1)), t("deeper", .bullet(level: 2)), t("two", .bullet(level: 0)), t("After the list.")]),
    .init("numbered lists", (1...11).map { t("item \($0)", .numbered(level: 0)) } + [t("under eleven", .bullet(level: 1)), t("and again", .numbered(level: 1)), t("twelve", .numbered(level: 0))]),
    .init("a list against another kind", [t("bullet", .bullet(level: 0)), t("number", .numbered(level: 0)), t("number two", .numbered(level: 0))]),
    .init("styles in a list", [p(.bullet(level: 0), Span("bold", .bold), Span(" start")), p(.bullet(level: 0), Span("code", .code)), p(.numbered(level: 1), Span("link", link: "https://example.com"))]),
    .init("quotes", [t("First.", .quote), t("Second, of the same quote.", .quote), t("Outside.")]),
    .init("code keeps its whitespace", [
        .code(CodeBlock(language: "swift", text: "func a() {\n\tif x {\n\n\n        return   \n\t}\n}")),
        .code(CodeBlock(text: "  indented first line\nlast line  \n")),
        .code(CodeBlock(language: "md", text: "```js\n1. a\n  - b\n```\n~~ not a fence")),
        .code(CodeBlock(language: "md", text: "~~~\n```\n~~~")),
        .code(CodeBlock(text: "# not a heading\n- not a list\n<b> & \\* `x`")),
    ]),
    .init("code spans", [p(.body, Span("Type "), Span("a `tick`", .code), Span(" or "), Span("`", .code), Span(" or "), Span("*x* <b> \\n &amp;", .code), Span("."))]
        // One that would open a fence, and a list after it the site must
        // still read as one.
        + [p(.body, Span("``", .code), Span(" first on a line")), t("one", .bullet(level: 0)), t("two", .bullet(level: 1))]),
    .init("a divider and the end of the summary", [t("The opening."), .summaryBreak, t("The rest."), .divider, t("After.")]),
    .init("photos and videos", [
        t("Before."),
        .media(MediaBlock(kind: .image, path: "/media/images/a/1.jpg", caption: "A [bench], *half* built_ with `glue`")),
        .media(MediaBlock(kind: .image, path: "/media/images/a/2.jpg")),
        .media(MediaBlock(kind: .video, path: "/media/video/1-ab.mp4", caption: "Sawing")),
        .media(MediaBlock(kind: .video, path: "/media/video/2-cd.mp4", loops: true)),
        t("After."),
    ]),
    .init("galleries", [
        t("Before."),
        .gallery([
            MediaBlock(kind: .image, path: "/media/images/a/1.jpg", caption: "A [bench], *half* built_ with `glue` & 3 < 4 \\ &amp;"),
            MediaBlock(kind: .image, path: "/media/images/a/2.jpg", caption: "Two"), MediaBlock(kind: .image, path: "/media/images/a/3.jpg"),
        ]),
        .gallery([MediaBlock(kind: .image, path: "/media/images/a/4.jpg", caption: "Clamps"), MediaBlock(kind: .image, path: "/media/images/a/5.jpg", caption: "Off")]),
        t("After."),
    ]),
    .init("a widget", [
        t("Try it:"), .widget(WidgetBlock(helloDefinition)),
        .widget(WidgetBlock(helloDefinition, values: ["count": .number(3), "shape": .string("dots"), "animate": .bool(false), "caption": .string("Mine: \"yes\" # `ok`")])),
        t("Below."),
    ]),
    .init("line breaks in a paragraph", [t("One line\u{2028}- the next\u{2028}and a third"), t("in a list\u{2028}too", .bullet(level: 0)), t("in a quote\u{2028}too", .quote), t("a | b\u{2028}--- | ---")]),
    .init("other scripts and emoji", [p(.body, Span("Füße, 日本語 and "), Span("naïve", .bold), Span(" 👩🏽‍💻 "), Span("ça va", .italic), Span(" fine"))]),
]

/// The same documents every run, from [seed].
struct Seeded: RandomNumberGenerator {
    var state: UInt64
    init(_ seed: UInt64) { state = seed }
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

func randomBlocks(_ rng: inout Seeded) -> [Block] {
    let bits = ["a", "word", "two words", " ", " ", ", ", ".", "!", "*", "**", "_", "`", "[", "]", "(", ")", "<", ">", "#", "-", "- ", "+ ", "1. ", "~~", "|", "&", "&amp;", "\\", "é", "—", "日", "👍", "b", "=", ":", ";", "{#", "}", "$", "@", "x_y"]
    func text(_ rng: inout Seeded) -> String { (0..<Int.random(in: 1...5, using: &rng)).map { _ in bits.randomElement(using: &rng)! }.joined() }
    var deepest = -1
    return (0..<Int.random(in: 1...5, using: &rng)).map { _ in
        let roll = Int.random(in: 0..<20, using: &rng)
        if roll == 0 { deepest = -1; return .code(CodeBlock(language: Bool.random(using: &rng) ? "js" : "", text: text(&rng) + "\n" + text(&rng))) }
        if roll == 1 { deepest = -1; return .divider }
        if roll == 2 { deepest = -1; return .media(MediaBlock(kind: .image, path: "/media/images/a/9.jpg", caption: text(&rng).trimmingCharacters(in: .whitespaces))) }
        var kind: ParagraphKind = [.body, .body, .body, .heading, .subheading, .quote, .bullet(level: 0), .bullet(level: 0), .numbered(level: 0)].randomElement(using: &rng)!
        var spans: [Span] = []
        for _ in 0..<Int.random(in: 1...6, using: &rng) {
            var style = InlineStyle(rawValue: [0, 0, 0, 1, 2, 3, 4, 5, 6].randomElement(using: &rng)!)
            let link = Int.random(in: 0..<8, using: &rng) == 0 ? "https://example.com/p" : nil
            var words = text(&rng)
            if style.contains(.code) { words = words.trimmingCharacters(in: .whitespaces); if words.isEmpty { style = []; words = "a" } }
            spans.append(Span(words, style, link: link))
        }
        // Something to see, so the paragraph is one.
        spans.append(Span("z"))
        if let _ = kind.listLevel {
            let level = Int.random(in: 0...(deepest + 1), using: &rng)
            kind = kind.atLevel(level)
            deepest = level
        } else { deepest = -1 }
        return .paragraph(Paragraph(kind, Span.merged(spans)))
    }
}
