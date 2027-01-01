import Foundation

/// Opens Markdown the app could have written itself, and nothing else: a
/// draft made in the app and opened on another device, or a simple one from
/// the web. What it reads is written out again and compared, so a post with
/// anything in it the app would drop or change, down to a space, is refused
/// and stays the web editor's.
public enum MarkdownReader {
    /// The document [markdown] is, or nil when the app cannot hold it
    /// exactly. [definitions] are the widget versions whose settings are
    /// known; a widget pinned to another keeps its lines as they are.
    public static func read(_ markdown: String, title: String = "", definitions: [WidgetDefinition] = []) -> PostDocument? {
        guard !markdown.contains("\r"), let blocks = blocks(markdown, definitions) else { return nil }
        guard trimmedEnd(MarkdownWriter().write(blocks)) == trimmedEnd(markdown) else { return nil }
        return PostDocument(title: title, blocks: blocks)
    }

    /// Without the newlines after the last block, which mean nothing.
    static func trimmedEnd(_ s: String) -> Substring {
        var s = Substring(s)
        while s.last == "\n" { s.removeLast() }
        return s
    }

    private static func blocks(_ markdown: String, _ definitions: [WidgetDefinition]) -> [Block]? {
        let lines = markdown.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var blocks: [Block] = []
        var indents: [Int] = []
        var i = 0

        while i < lines.count {
            let line = lines[i]
            if line.isEmpty { i += 1; continue }

            if let open = line.prefixMatch(of: /(`{3,}|~{3,})(.*)/) {
                let mark = String(open.1), info = String(open.2)
                guard let end = lines[(i + 1)...].firstIndex(of: mark) else { return nil }
                let body = lines[(i + 1)..<end].joined(separator: "\n")
                if info.hasPrefix("widget") {
                    guard mark == "```", info.hasPrefix("widget "), let pin = WidgetBlock.parsePin(String(info.dropFirst(7))) else { return nil }
                    let known = definitions.first { $0.name == pin.name && $0.version == pin.version }
                    blocks.append(.widget(known.flatMap { WidgetBlock.read(body: body, definition: $0) } ?? WidgetBlock(name: pin.name, version: pin.version, body: body)))
                } else if info == "gallery" {
                    // One line that is not a photo of the site's, which the
                    // app would leave out, and the post is the web's.
                    let items = lines[(i + 1)..<end].map(media)
                    guard !items.isEmpty, !items.contains(nil) else { return nil }
                    blocks.append(.gallery(items.compactMap { $0 }))
                } else {
                    blocks.append(.code(CodeBlock(language: info, text: body)))
                }
                indents = []
                i = end + 1
                continue
            }
            if line == "<!--more-->" { blocks.append(.summaryBreak); indents = []; i += 1; continue }
            if line == "---" { blocks.append(.divider); indents = []; i += 1; continue }
            if let media = media(line) {
                blocks.append(.media(media))
                indents = []
                i += 1
                continue
            }

            var kind = ParagraphKind.body
            var text = line
            var continuation = ""
            if line.hasPrefix("## ") { kind = .heading; text = String(line.dropFirst(3)); indents = [] }
            else if line.hasPrefix("### ") { kind = .subheading; text = String(line.dropFirst(4)); indents = [] }
            else if line == ">" { i += 1; continue }
            else if line.hasPrefix("> ") { kind = .quote; text = String(line.dropFirst(2)); continuation = "> "; indents = [] }
            else if let m = line.wholeMatch(of: /( *)(- |[0-9]+\. )(.+)/) {
                let indent = m.1.count
                while let last = indents.last, last > indent { indents.removeLast() }
                if indents.last != indent { indents.append(indent) }
                kind = m.2 == "- " ? .bullet(level: indents.count - 1) : .numbered(level: indents.count - 1)
                text = String(m.3)
                continuation = String(repeating: " ", count: indent + m.2.count)
            } else {
                indents = []
            }
            while text.hasSuffix("  "), kind != .heading, kind != .subheading, i + 1 < lines.count, lines[i + 1].hasPrefix(continuation) {
                i += 1
                text = String(text.dropLast(2)) + String(InlineWriter.lineBreak) + lines[i].dropFirst(continuation.count)
            }
            guard let spans = spans(text) else { return nil }
            blocks.append(.paragraph(Paragraph(kind, spans)))
            i += 1
        }
        return blocks
    }

    /// A line that is one photo or video the site keeps, and nothing else.
    private static func media(_ line: String) -> MediaBlock? {
        guard let m = line.wholeMatch(of: /!\[((?:[^\]\\]|\\.)*)\]\((\/media\/[^\s)]+)( "loop")?\)/) else { return nil }
        let path = String(m.2)
        return MediaBlock(kind: MediaPath.isVideo(path) ? .video : .image, path: path, caption: unescaped(String(m.1)), loops: m.3 != nil)
    }

    /// Inline Markdown as spans. Anything misread here is written back
    /// differently, which read() catches.
    private static func spans(_ text: String) -> [Span]? {
        let chars = Array(text)
        var out: [Span] = []
        var style: InlineStyle = []
        var linkStart: Int?
        var i = 0

        func put(_ s: String, _ extra: InlineStyle = [], link: String? = nil) { out.append(Span(s, style.union(extra), link: link)) }
        func rest(_ prefix: String) -> Bool { chars[i...].starts(with: prefix) }

        while i < chars.count {
            let ch = chars[i]
            switch ch {
            case "\\" where i + 1 < chars.count:
                put(String(chars[i + 1]))
                i += 2
            case "&" where rest("&#8203;```"):
                i += 7
            case "&" where rest("&#61;"):
                put("=")
                i += 5
            case "`":
                let ticks = chars[i...].prefix { $0 == "`" }.count
                var j = i + ticks, close: Int?
                while j < chars.count {
                    let run = chars[j...].prefix { $0 == "`" }.count
                    if run == ticks { close = j; break }
                    j += max(run, 1)
                }
                guard let close else { return nil }
                var code = String(chars[(i + ticks)..<close])
                if code.hasPrefix(" "), code.hasSuffix(" "), code.count > 2, code.contains(where: { $0 != " " }) { code = String(code.dropFirst().dropLast()) }
                put(code, .code)
                i = close + ticks
            case "*":
                let run = chars[i...].prefix { $0 == "*" }.count
                guard run <= 3 else { return nil }
                if run != 1 { style.formSymmetricDifference(.bold) }
                if run != 2 { style.formSymmetricDifference(.italic) }
                i += run
            case "<":
                if rest("<strong>") { style.insert(.bold); i += 8 }
                else if rest("</strong>") { style.remove(.bold); i += 9 }
                else if rest("<em>") { style.insert(.italic); i += 4 }
                else if rest("</em>") { style.remove(.italic); i += 5 }
                else if rest("<http"), let end = chars[i...].firstIndex(of: ">") {
                    let url = String(chars[(i + 1)..<end])
                    put(url, link: url)
                    i = end + 1
                } else { put("<"); i += 1 }
            case "[":
                guard linkStart == nil else { return nil }
                linkStart = out.count
                i += 1
            case "]" where linkStart != nil:
                guard i + 1 < chars.count, chars[i + 1] == "(", let end = chars[i...].firstIndex(of: ")") else { return nil }
                let url = String(chars[(i + 2)..<end]).replacing("&amp;", with: "&")
                for k in linkStart!..<out.count { out[k].link = url }
                linkStart = nil
                i = end + 1
            default:
                put(String(ch))
                i += 1
            }
        }
        return linkStart == nil && style.isEmpty ? Span.merged(out) : nil
    }

    private static func unescaped(_ text: String) -> String {
        text.replacing(/\\(.)/) { String($0.1) }
    }
}

/// The site's addresses for files it keeps (src/lib/media.ts).
public enum MediaPath {
    static let widths = [320, 640, 960, 1280, 1920, 2560]

    public static func isVideo(_ path: String) -> Bool {
        path.contains(/\.(mp4|m4v|mov|webm)$/.ignoresCase())
    }

    /// The site's WebP copy of the image at [path], about [width] wide. The
    /// site sends one it does not resize to the original.
    public static func thumbnail(_ path: String, width: Int = 1280) -> String {
        guard path.hasPrefix("/media/images/") || path.hasPrefix("/media/video/"), !isVideo(path) else { return path }
        return "/media/variants/\(path.dropFirst("/media/".count))/\(widths.first { $0 >= width } ?? 2560).webp"
    }
}
