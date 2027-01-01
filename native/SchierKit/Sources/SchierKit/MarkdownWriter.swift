import Foundation
import Synchronization

/// Writes a document as the Markdown the site stores.
///
/// The site renders with src/server/markdown.ts, which is CommonMark with
/// blackfriday's habits, so the rules here are its rules: an italic that
/// ends against a letter is only an asterisk there, a numbered item needs a
/// full stop, only some characters can be escaped. Whatever Markdown cannot
/// say in place (bold ending mid-word after a comma, say) is written as the
/// inline HTML tag instead. Fixtures/contract.json holds documents and what
/// they are written as; MarkdownTests checks this side of it and
/// test/native.test.ts that the site renders each as it looks in the app.
public struct MarkdownWriter {
    /// Where the site keeps a photo or video, or nil while it is only here;
    /// one with nowhere to point is left out.
    var path: (MediaBlock) -> String?

    public init(path: @escaping (MediaBlock) -> String? = { $0.path }) {
        self.path = path
    }

    public func write(_ document: PostDocument) -> String {
        write(document.blocks)
    }

    public func write(_ blocks: [Block]) -> String {
        var out = ""
        var list = ListState()
        var previous: Block?
        var summaryEnded = false

        func add(_ text: String, after separator: String = "\n\n") {
            if !out.isEmpty { out += separator }
            out += text
        }

        for block in blocks {
            var isList = false
            switch block {
            case .paragraph(let p):
                let lines = InlineWriter.lines(p.spans, heading: p.kind == .heading || p.kind == .subheading)
                // Markdown has no empty paragraphs; the site would show none.
                guard !lines.isEmpty else { continue }
                switch p.kind {
                case .body: add(lines.joined(separator: "  \n"))
                case .heading: add("## " + lines.joined(separator: " "))
                case .subheading: add("### " + lines.joined(separator: " "))
                case .quote:
                    let quoted = lines.joined(separator: "  \n> ")
                    if case .paragraph(let last)? = previous, last.kind == .quote { add("> " + quoted, after: "\n>\n") } else { add("> " + quoted) }
                case .bullet(let level), .numbered(let level):
                    isList = true
                    var numbered = false
                    if case .numbered = p.kind { numbered = true }
                    let item = list.next(level: level, numbered: numbered)
                    let pad = String(repeating: " ", count: item.content)
                    add(String(repeating: " ", count: item.indent) + item.marker + lines.joined(separator: "  \n" + pad), after: item.startsList ? "\n\n" : "\n")
                }
            case .code(let code): add(Self.fence(code))
            case .media(let media):
                guard let path = path(media) else { continue }
                add(Self.image(media, InlineWriter.alt(media.caption), path))
            case .gallery(let items):
                let there = items.compactMap { item in path(item).map { (item, $0) } }
                guard let first = there.first else { continue }
                // While only one of several is on the site, it is a photo.
                if there.count == 1, items.count > 1 { add(Self.image(first.0, InlineWriter.alt(first.0.caption), first.1)) }
                else { add((["```gallery"] + there.map { Self.image($0, InlineWriter.galleryAlt($0.caption), $1) } + ["```"]).joined(separator: "\n")) }
            case .widget(let widget): add(widget.fence)
            case .divider: add("---")
            case .summaryBreak:
                guard !summaryEnded else { continue }
                summaryEnded = true
                add("<!--more-->")
            }
            if !isList { list = ListState() }
            previous = block
        }
        return out.isEmpty ? "" : out + "\n"
    }

    /// Where the next list item goes: how far in, and its marker. An item is
    /// never more than one deeper than the one before it.
    struct ListState {
        private var levels: [(numbered: Bool, count: Int, content: Int)] = []

        mutating func next(level asked: Int, numbered: Bool) -> (indent: Int, marker: String, content: Int, startsList: Bool) {
            let level = min(max(asked, 0), levels.count)
            let isFirst = levels.isEmpty
            if levels.count > level + 1 { levels.removeLast(levels.count - level - 1) }
            var changed = false
            if levels.count == level + 1 {
                if levels[level].numbered == numbered {
                    levels[level].count += 1
                } else {
                    levels[level] = (numbered, 1, 0)
                    changed = true
                }
            } else {
                levels.append((numbered, 1, 0))
            }
            let indent = level == 0 ? 0 : levels[level - 1].content
            let marker = numbered ? "\(levels[level].count). " : "- "
            levels[level].content = indent + marker.count
            return (indent, marker, levels[level].content, isFirst || (changed && level == 0))
        }
    }

    /// A photo's line, or a video's, which is written as one.
    private static func image(_ media: MediaBlock, _ alt: String, _ path: String) -> String {
        "![\(alt)](\(InlineWriter.destination(path))\(media.kind == .video && media.loops ? " \"loop\"" : ""))"
    }

    /// A code block, fenced with whatever its text does not hold: tildes when
    /// a line starts with backticks (the site's own fence tracking,
    /// markdown.ts prepare, does not count them), else longer backticks.
    static func fence(_ code: CodeBlock) -> String {
        let lines = code.text.split(separator: "\n", omittingEmptySubsequences: false)
        func longest(_ mark: Character) -> Int {
            lines.map { $0.drop { $0 == " " }.prefix { $0 == mark }.count }.max() ?? 0
        }
        let ticks = longest("`"), tildes = longest("~")
        let mark = ticks < 3 ? "```" : tildes < 3 ? "~~~" : String(repeating: "`", count: ticks + 1)
        let language = CodeBlock.cleanLanguage(code.language)
        return "\(mark)\(language)\n\(code.text)\(code.text.isEmpty ? "" : "\n")\(mark)"
    }
}

extension CodeBlock {
    /// A language as a fence can name it: one word, and never one the site
    /// reads as something other than code.
    public static func cleanLanguage(_ language: String) -> String {
        let word = language.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().prefix { !$0.isWhitespace && $0 != "`" && $0 != "~" }
        return word == "widget" || word == "gallery" ? "" : String(word)
    }
}

/// Text with bold, italic, code and links, as inline Markdown.
enum InlineWriter {
    struct Cell {
        var ch: Character
        var style: InlineStyle
        /// Which link it is in; the number only tells neighbours apart.
        var link: Int?
        /// It must be escaped where it stands.
        var escape = false
    }

    struct Line {
        var cells: [Cell]
        var links: [String]
        /// Links that are a bare address, written <address>.
        var bare: Set<Int> = []
    }

    static let lineBreak: Character = "\u{2028}"

    /// Paragraphs already written, since all but one are the same as before
    /// at each key and the post is asked for as Markdown after most of them.
    private static let written = Mutex<[Paragraph: [String]]>([:])
    private struct Paragraph: Hashable { var spans: [Span]; var heading: Bool }

    /// Each line of a paragraph, blank ones left out.
    static func lines(_ spans: [Span], heading: Bool) -> [String] {
        let key = Paragraph(spans: spans, heading: heading)
        if let lines = written.withLock({ $0[key] }) { return lines }
        let lines = write(spans, heading: heading)
        written.withLock {
            if $0.count > 5000 { $0 = [:] }
            $0[key] = lines
        }
        return lines
    }

    private static func write(_ spans: [Span], heading: Bool) -> [String] {
        var lines = [Line(cells: [], links: [])]
        var before: String?
        for span in Span.merged(spans) {
            let link = span.link.flatMap(Link.clean)
            // One link, however many styles are inside it.
            if let link, link != before { for i in lines.indices { lines[i].links.append(link) } }
            before = link
            for ch in span.text {
                if ch == lineBreak || ch.isNewline {
                    lines.append(Line(cells: [], links: lines[0].links))
                } else {
                    let index = lines.count - 1
                    lines[index].cells.append(Cell(ch: ch, style: span.style, link: link == nil ? nil : lines[index].links.count - 1))
                }
            }
        }
        let several = lines.count > 1
        return lines.compactMap { line in
            var line = line
            trim(&line.cells)
            guard !line.cells.isEmpty else { return nil }
            findAddresses(&line)
            tidyEdges(&line.cells)
            markEscapes(&line, heading: heading, tables: several && !heading)
            var writer = Writer(line: line)
            writer.links()
            // Code that needs three backticks around it, first on a line,
            // looks to the site like a fence. A space of no width keeps it
            // from being first.
            return writer.out.hasPrefix("```") ? "&#8203;" + writer.out : writer.out
        }
    }

    static func alt(_ caption: String) -> String {
        var line = Line(cells: caption.split(whereSeparator: \.isNewline).joined(separator: " ").map { Cell(ch: $0, style: []) }, links: [])
        trim(&line.cells)
        markEscapes(&line, heading: true, tables: false)
        return line.cells.map { ($0.escape || $0.ch == "]" ? "\\" : "") + String($0.ch) }.joined()
    }

    /// A caption in a gallery, which the site reads as it is but for these
    /// three (escapeAlt in src/lib/gallery.ts). Anything more would be seen,
    /// and would not be what the web editor writes.
    static func galleryAlt(_ caption: String) -> String {
        caption.split(whereSeparator: \.isNewline).joined(separator: " ").unicodeScalars.reduce(into: "") {
            if "\\[]".unicodeScalars.contains($1) { $0 += "\\" }
            $0.unicodeScalars.append($1)
        }
    }

    /// A link's address with nothing in it that would end it early.
    static func destination(_ url: String) -> String {
        var out = ""
        for ch in url {
            switch ch {
            case " ": out += "%20"
            case "(": out += "%28"
            case ")": out += "%29"
            case "<": out += "%3C"
            case ">": out += "%3E"
            case "\"": out += "%22"
            case "\\": out += "%5C"
            default: if !ch.isNewline { out.append(ch) }
            }
        }
        // Not to be read as an HTML entity.
        return out.replacing(/&(#?[A-Za-z0-9]+;)/) { "&amp;\($0.1)" }
    }

    // MARK: Getting a line ready

    private static func trim(_ cells: inout [Cell]) {
        func blank(_ c: Cell) -> Bool { c.ch.isWhitespace && !c.style.contains(.code) }
        while let first = cells.first, blank(first) { cells.removeFirst() }
        while let last = cells.last, blank(last) { cells.removeLast() }
    }

    /// Plain text the site would make a link of by itself (http:// and
    /// https://) is written as one, so its underscores need no escaping.
    private static func findAddresses(_ line: inout Line) {
        for (index, url) in line.links.enumerated() {
            let cells = line.cells.filter { $0.link == index }
            if cells.allSatisfy({ $0.style.isEmpty }), String(cells.map(\.ch)) == url, isBare(url) { line.bare.insert(index) }
        }
        var i = 0
        while i < line.cells.count {
            guard "hH".contains(line.cells[i].ch), line.cells[i].link == nil, line.cells[i].style.isEmpty, i == 0 || !line.cells[i - 1].ch.isLetter else { i += 1; continue }
            var end = i
            while end < line.cells.count, line.cells[end].link == nil, line.cells[end].style.isEmpty, !line.cells[end].ch.isWhitespace, line.cells[end].ch != "<", line.cells[end].ch != ">" { end += 1 }
            guard let url = Link.address(startingIn: String(line.cells[i..<end].map(\.ch))) else { i += 1; continue }
            line.links.append(url)
            line.bare.insert(line.links.count - 1)
            for j in i..<(i + url.count) { line.cells[j].link = line.links.count - 1 }
            i += url.count
        }
    }

    private static func isBare(_ url: String) -> Bool {
        url.wholeMatch(of: /https?:\/\/[^\s<>\\]+/.ignoresCase()) != nil
    }

    /// Spaces at the edge of bold, italic or a link are moved out of it:
    /// `**word **` is not bold.
    private static func tidyEdges(_ cells: inout [Cell]) {
        func tidy(_ inside: (Cell) -> AnyHashable?, _ clear: (inout Cell) -> Void) {
            var i = 0
            while i < cells.count {
                guard let run = inside(cells[i]) else { i += 1; continue }
                var end = i
                while end < cells.count, inside(cells[end]) == run { end += 1 }
                var a = i, b = end
                while a < b, cells[a].ch.isWhitespace, !cells[a].style.contains(.code) { clear(&cells[a]); a += 1 }
                while b > a, cells[b - 1].ch.isWhitespace, !cells[b - 1].style.contains(.code) { b -= 1; clear(&cells[b]) }
                i = end
            }
        }
        tidy({ $0.link }) { $0.link = nil }
        // A link is written around the emphasis in it, so each side of its
        // edge is a run of its own.
        tidy({ $0.style.contains(.bold) ? $0.link ?? -1 : nil }) { $0.style.remove(.bold) }
        tidy({ $0.style.contains(.italic) ? [$0.link ?? -1, $0.style.contains(.bold) ? 1 : 0] : nil }) { $0.style.remove(.italic) }
    }

    /// Marks the characters that would be read as Markdown where they are.
    private static func markEscapes(_ line: inout Line, heading: Bool, tables: Bool) {
        let cells = line.cells
        let text = cells.map(\.ch)
        func at(_ i: Int) -> Character? { text.indices.contains(i) ? text[i] : nil }
        func isWord(_ c: Character?) -> Bool { c.map { $0.isLetter || $0.isNumber } ?? false }

        for i in cells.indices where !cells[i].style.contains(.code) {
            if let link = cells[i].link, line.bare.contains(link) { continue }
            let next = at(i + 1), before = at(i - 1)
            let escape: Bool = switch cells[i].ch {
            case "\\", "`", "*", "[": true
            case "]": cells[i].link != nil
            // Between letters it is only an underscore.
            case "_": !(isWord(before) && isWord(next))
            case "<": next.map { $0.isLetter || "/!?".contains($0) } ?? false
            case "&": String(text[i...].prefix(40)).prefixMatch(of: /&#?[A-Za-z0-9]+;/) != nil
            case "~": next == "~" || before == "~"
            case "|": tables
            // Before a link, it would make it an image.
            case "!": i + 1 < cells.count && cells[i].link == nil && cells[i + 1].link.map { !line.bare.contains($0) } ?? false
            case "#": heading && (before == "{" || (before == " " && text[i...].allSatisfy { $0 == "#" }))
            default: false
            }
            line.cells[i].escape = escape
        }

        guard !heading, let first = cells.first, first.style.isEmpty, first.link == nil else { return }
        let string = String(text)
        func start(_ i: Int) { line.cells[i].escape = true }
        if string.hasPrefix(">") || string.hasPrefix("~~~") { start(0) }
        if string.prefixMatch(of: /#{1,6}(\s|$)/) != nil || string.prefixMatch(of: /[-+](\s|$)/) != nil { start(0) }
        if string.wholeMatch(of: /(-\s*){2,}|=+\s*/) != nil { start(0) }
        if let m = string.prefixMatch(of: /([0-9]{1,9})[.)](\s|$)/) { start(m.1.count) }
    }

    // MARK: Writing it

    private struct Writer {
        let line: Line
        var out = ""
        /// Whether what was written last is an emphasis mark, which another
        /// against it would run together with.
        var endsInMark = false

        init(line: Line) { self.line = line }

        mutating func put(_ s: some StringProtocol, mark: Bool = false) {
            guard !s.isEmpty else { return }
            out += s
            endsInMark = mark
        }

        mutating func links() {
            each(line.cells.indices, by: { $0.link }) { writer, range, link in
                guard let link else { return writer.bold(range) }
                let url = writer.line.links[link]
                if writer.line.bare.contains(link) { return writer.put("<\(url)>") }
                writer.put("[")
                writer.bold(range)
                writer.put("](\(InlineWriter.destination(url)))")
            }
        }

        private mutating func bold(_ range: Range<Int>) {
            each(range, by: { $0.style.contains(.bold) }) { writer, run, on in
                guard on else { return writer.italic(run, limits: range) }
                writer.emphasis(run, limits: range, mark: "**", tag: "strong") { $0.italic(run, limits: run, inBold: true) }
            }
        }

        private mutating func italic(_ range: Range<Int>, limits: Range<Int>, inBold: Bool = false) {
            each(range, by: { $0.style.contains(.italic) }) { writer, run, on in
                guard on else { return writer.code(run) }
                writer.emphasis(run, limits: limits, inBold: inBold, mark: "*", tag: "em") { $0.code(run) }
            }
        }

        private mutating func code(_ range: Range<Int>) {
            each(range, by: { $0.style.contains(.code) }) { writer, run, on in
                if on {
                    let text = String(writer.line.cells[run].map(\.ch))
                    let ticks = String(repeating: "`", count: (text.matches(of: /`+/).map(\.output.count).max() ?? 0) + 1)
                    let pad = text.hasPrefix("`") || text.hasSuffix("`") || (text.hasPrefix(" ") && text.hasSuffix(" ") && text.contains { $0 != " " }) ? " " : ""
                    writer.put(ticks + pad + text + pad + ticks)
                } else {
                    // The site cannot escape an equals sign with a backslash.
                    var text = ""
                    for cell in writer.line.cells[run] {
                        if cell.escape { text += cell.ch == "=" ? "&#61;" : "\\\(cell.ch)" } else { text.append(cell.ch) }
                    }
                    writer.put(text)
                }
            }
        }

        /// [run] between [mark]s if the site will read them so where they
        /// stand, else in the HTML [tag].
        private mutating func emphasis(_ run: Range<Int>, limits: Range<Int>, inBold: Bool = false, mark: String, tag: String, _ inner: (inout Writer) -> Void) {
            let isBold = mark == "**"
            let next = run.upperBound < line.cells.count && line.cells[run.upperBound].link == line.cells[run.lowerBound].link ? line.cells[run.upperBound] : nil

            // What stands against each side, as written: the text's edge, a
            // bracket, or a character.
            let before: Side = inBold && run.lowerBound == limits.lowerBound ? .punctuation : endsInMark ? .mark : Side(out.last)
            let after: Side = if inBold && run.upperBound == limits.upperBound { .punctuation }
            else if let next { next.style.contains(.italic) || next.style.contains(.bold) && !inBold && !isBold ? .mark : next.style.contains(.code) ? .punctuation : Side(next.ch) }
            else { run.upperBound == line.cells.count ? .space : .punctuation }

            // The site takes an italic's end only before a space or ASCII
            // punctuation (markdown.ts, intraword), and reads ***both*** with
            // the italic outside.
            let both = isBold && line.cells[run].allSatisfy { $0.style.contains(.italic) }
            let ends = isBold && !both || after == .punctuation && next == nil || after != .word && (next.map { $0.style.contains(.code) || $0.ch.isASCII } ?? true)

            if before != .mark, after != .mark, ends {
                var tried = self
                tried.put(mark, mark: true)
                let start = tried.out.utf8.count
                inner(&tried)
                // Marks that meet are read as one run, so it is what is
                // inside all of them that counts.
                let inside = String(decoding: tried.out.utf8.dropFirst(start), as: UTF8.self).trimmingCharacters(in: CharacterSet(charactersIn: "*"))
                let open = before != .word || Side(inside: inside.first) == .word
                let close = after != .word || Side(inside: inside.last) == .word
                if open, close {
                    tried.put(mark, mark: true)
                    self = tried
                    return
                }
            }
            put("<\(tag)>")
            inner(&self)
            put("</\(tag)>")
        }

        private mutating func each<Key: Equatable>(_ range: Range<Int>, by key: (Cell) -> Key, _ body: (inout Writer, Range<Int>, Key) -> Void) {
            var i = range.lowerBound
            while i < range.upperBound {
                let k = key(line.cells[i])
                var end = i + 1
                while end < range.upperBound, key(line.cells[end]) == k { end += 1 }
                body(&self, i..<end, k)
                i = end
            }
        }
    }

    /// What a character is to CommonMark's emphasis rules.
    private enum Side {
        case space, punctuation, word, mark

        /// Emoji are neither to the site's parser, so are taken for whichever
        /// is safe: a letter outside the marks, punctuation inside.
        init(inside ch: Character?) {
            self = Side(ch) == .word && ch.map { $0.unicodeScalars.first!.value > 0xFFFF } != true ? .word : .punctuation
        }

        init(_ ch: Character?) {
            guard let ch else { self = .space; return }
            if ch.unicodeScalars.first!.value > 0xFFFF { self = .word }
            else if ch.isWhitespace { self = .space }
            else if ch.isPunctuation || ch.isSymbol { self = .punctuation }
            else { self = .word }
        }
    }
}

/// What the app takes for a link's address.
public enum Link {
    /// [text] as an address to save, or nil when it is not one: http, https,
    /// mailto, a path on the site or a place on the page. A bare domain gets
    /// https.
    public static func clean(_ text: String) -> String? {
        let url = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !url.isEmpty, !url.contains(where: \.isNewline) else { return nil }
        if url.hasPrefix("/") || url.hasPrefix("#") { return url }
        if let scheme = url.prefixMatch(of: /([A-Za-z][A-Za-z0-9+.-]*):/) {
            switch scheme.1.lowercased() {
            case "http", "https": return url.count > scheme.0.count + 2 ? url : nil
            case "mailto": return url.count > scheme.0.count ? url : nil
            default: return url.wholeMatch(of: /[A-Za-z0-9.-]+\.[A-Za-z]{2,}:[0-9]+(\/\S*)?/) != nil ? "https://" + url : nil
            }
        }
        if url.wholeMatch(of: /[^\s@]+@[^\s@]+\.[A-Za-z]{2,}/) != nil { return "mailto:" + url }
        return url.wholeMatch(of: /[^\s\/.]+(\.[^\s\/.]+)*\.[^\s\/.0-9]{2,}([\/?#]\S*)?/) != nil ? "https://" + url : nil
    }

    /// The http address [text] starts with, ending where GitHub-flavoured
    /// Markdown ends one: before trailing punctuation and an unopened
    /// bracket.
    public static func address(startingIn text: String) -> String? {
        guard text.prefixMatch(of: /https?:\/\/[A-Za-z0-9]/.ignoresCase()) != nil else { return nil }
        var url = Substring(text.prefix { !$0.isWhitespace && $0 != "<" && $0 != ">" && $0 != "\\" })
        while let last = url.last {
            if "?!.,:;*_~'\"".contains(last) { url.removeLast() }
            else if last == ")", url.filter({ $0 == ")" }).count > url.filter({ $0 == "(" }).count { url.removeLast() }
            else { break }
        }
        return url.count > 8 ? String(url) : nil
    }
}
