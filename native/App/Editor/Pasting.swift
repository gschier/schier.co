import SchierKit
import UIKit
import UniformTypeIdentifiers

/// Text copied from elsewhere with its formatting: what the site can say of
/// it (bold, italics, code, links, headings and lists) and nothing more.
enum RichPaste {
    static func blocks(from board: UIPasteboard) -> [Block]? {
        let text: NSAttributedString?
        if let rtf = board.data(forPasteboardType: UTType.rtf.identifier) {
            text = try? NSAttributedString(data: rtf, options: [.documentType: NSAttributedString.DocumentType.rtf], documentAttributes: nil)
        } else if let html = board.data(forPasteboardType: UTType.html.identifier), html.count < 1_000_000, var source = String(data: html, encoding: .utf8) {
            // Nothing in it is fetched: pasting is not visiting.
            source = source.replacing(/(?is)<(script|style|iframe|object|video|audio)\b.*?<\/\1>|<(img|link|source|embed|meta|input)\b[^>]*>/, with: "")
            text = try? NSAttributedString(data: Data(source.utf8), options: [.documentType: NSAttributedString.DocumentType.html, .characterEncoding: String.Encoding.utf8.rawValue], documentAttributes: nil)
        } else {
            return nil
        }
        guard let text, text.length > 0 else { return nil }
        let blocks = blocks(from: text)
        // With no formatting, the plain text says it better.
        let isPlain = blocks.allSatisfy { if case .paragraph(let p) = $0 { p.kind == .body && p.spans.allSatisfy { $0.style.isEmpty && $0.link == nil } } else { false } }
        return isPlain ? nil : blocks
    }

    static func blocks(from text: NSAttributedString) -> [Block] {
        let string = text.string as NSString
        // The size most of it is in is the body's.
        var sizes: [CGFloat: Int] = [:]
        text.enumerateAttribute(.font, in: NSRange(location: 0, length: text.length)) { font, range, _ in sizes[(font as? UIFont)?.pointSize ?? 12, default: 0] += range.length }
        let body = sizes.max { $0.value < $1.value }?.key ?? 12

        var out: [Block] = []
        string.enumerateSubstrings(in: NSRange(location: 0, length: string.length), options: [.byParagraphs]) { words, range, _, _ in
            guard var words, !words.allSatisfy(\.isWhitespace) else { return }
            var range = range
            var kind = ParagraphKind.body
            let style = text.attribute(.paragraphStyle, at: range.location, effectiveRange: nil) as? NSParagraphStyle
            if let list = style?.textLists.last {
                let level = min((style?.textLists.count ?? 1) - 1, EditorText.deepest)
                kind = [.decimal, .lowercaseAlpha, .uppercaseAlpha, .lowercaseRoman, .uppercaseRoman].contains(list.markerFormat) ? .numbered(level: level) : .bullet(level: level)
                // The marker is in the text, between tabs.
                if let marker = words.prefixMatch(of: /\t?[^\t]{1,5}\t/) {
                    let length = marker.output.utf16.count
                    range = NSRange(location: range.location + length, length: range.length - length)
                    words = String(words.dropFirst(marker.output.count))
                }
            }
            guard range.length > 0 else { return }
            var spans: [Span] = []
            var largest: CGFloat = 0, allBold = true
            text.enumerateAttributes(in: range) { attributes, run, _ in
                let font = attributes[.font] as? UIFont
                let traits = font?.fontDescriptor.symbolicTraits ?? []
                var inline: InlineStyle = []
                if traits.contains(.traitBold) { inline.insert(.bold) } else { allBold = false }
                if traits.contains(.traitItalic) { inline.insert(.italic) }
                if traits.contains(.traitMonoSpace) { inline.insert(.code) }
                largest = max(largest, font?.pointSize ?? 0)
                let link = (attributes[.link] as? URL)?.absoluteString ?? attributes[.link] as? String
                spans.append(Span(string.substring(with: run).replacing("\u{FFFC}", with: "").replacing("\u{00A0}", with: " "), inline, link: link.flatMap(Link.clean)))
            }
            if kind == .body, allBold, largest >= body * 1.15 {
                kind = largest >= body * 1.35 ? .heading : .subheading
                for i in spans.indices { spans[i].style.remove(.bold) }
            }
            out.append(.paragraph(Paragraph(kind, Span.merged(spans))))
        }
        return out
    }
}

/// The languages offered for code: the ones the blog uses most, by the
/// names Shiki knows them by (src/server/markdown.ts).
enum Languages {
    static let all: [(String, String)] = [
        ("", "Plain"), ("bash", "Shell"), ("css", "CSS"), ("diff", "Diff"), ("go", "Go"), ("html", "HTML"), ("java", "Java"), ("javascript", "JavaScript"), ("json", "JSON"), ("jsx", "JSX"),
        ("kotlin", "Kotlin"), ("markdown", "Markdown"), ("python", "Python"), ("ruby", "Ruby"), ("rust", "Rust"), ("sql", "SQL"), ("swift", "Swift"), ("toml", "TOML"), ("tsx", "TSX"), ("typescript", "TypeScript"), ("yaml", "YAML"),
    ]
    private static let short = ["js": "javascript", "ts": "typescript", "sh": "bash", "shell": "bash", "py": "python", "rb": "ruby", "rs": "rust", "md": "markdown", "yml": "yaml", "golang": "go"]

    static func name(_ language: String) -> String {
        all.first { $0.0 == (short[language] ?? language) }?.1 ?? language
    }
}
