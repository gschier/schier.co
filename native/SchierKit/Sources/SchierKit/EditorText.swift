import Foundation

/// What a paragraph of the editor's text is, on every one of its characters
/// and the newline that ends it.
public final class BlockMark: NSObject, Sendable {
    public enum Kind: Hashable, Sendable {
        /// The post's title: always the first paragraph, and only that one.
        case title
        case text(ParagraphKind)
        /// A line of a code block; the lines of one share its group.
        case code(group: UUID, language: String)
        /// A paragraph of one attachment character: a photo, a video, a
        /// gallery of them, a widget, a divider or the summary break.
        case object(UUID)
    }

    public let kind: Kind
    public init(_ kind: Kind) { self.kind = kind }

    override public func isEqual(_ object: Any?) -> Bool { (object as? BlockMark)?.kind == kind }
    override public var hash: Int { kind.hashValue }

    public static let title = BlockMark(.title)
    public static let body = BlockMark(.text(.body))

    public var isCode: Bool { if case .code = kind { true } else { false } }
    public var object: UUID? { if case .object(let id) = kind { id } else { nil } }
    public var text: ParagraphKind? { if case .text(let kind) = kind { kind } else { nil } }
}

extension NSAttributedString.Key {
    public static let block = NSAttributedString.Key("co.schier.block")
    /// The InlineStyle's raw value, as an NSNumber.
    public static let inlineStyle = NSAttributedString.Key("co.schier.style")
    /// Where a link goes. Not .link, which text views draw and open
    /// themselves.
    public static let address = NSAttributedString.Key("co.schier.address")
}

/// What an attachment character stands for.
public enum EditorObject: Hashable, Sendable {
    case media(MediaBlock)
    case gallery([MediaBlock])
    case widget(WidgetBlock)
    case divider
    case summaryBreak

    var block: Block {
        switch self {
        case .media(let m): .media(m)
        case .gallery(let all): .gallery(all)
        case .widget(let w): .widget(w)
        case .divider: .divider
        case .summaryBreak: .summaryBreak
        }
    }

    init?(_ block: Block) {
        switch block {
        case .media(let m): self = .media(m)
        case .gallery(let all): self = .gallery(all)
        case .widget(let w): self = .widget(w)
        case .divider: self = .divider
        case .summaryBreak: self = .summaryBreak
        case .paragraph, .code: return nil
        }
    }

    /// Its photos and videos: one, a gallery's, or none.
    public var items: [MediaBlock] { block.items }
}

/// The post being edited, as one run of text: its title, then its body,
/// with photos, widgets and the rest as single characters in it. Everything
/// the editor does to a post happens here, on plain attributed text, so it
/// is the same on every platform and can be tested without a screen.
///
/// Every paragraph ends in a newline, the last one too, so each has
/// somewhere to keep what it is even when it is empty. That last newline is
/// never shown to be there: a selection stops before it.
@MainActor
public final class EditorText {
    public let storage: NSMutableAttributedString
    public private(set) var objects: [UUID: EditorObject] = [:]
    public private(set) var selection = NSRange(location: 0, length: 0)
    /// What is typed next looks like this.
    public private(set) var typingStyle: InlineStyle = []
    public private(set) var typingAddress: String?

    /// Draws paragraphs in [range] afresh (fonts, spacing, attachments).
    public var decorate: (EditorText, NSRange) -> Void = { _, _ in }
    /// Told after every change to the text, an object or what is typed next.
    public var changed: () -> Void = {}

    static let objectCharacter = "\u{FFFC}"

    public init(storage: NSMutableAttributedString = NSMutableAttributedString(), document: PostDocument = PostDocument()) {
        self.storage = storage
        load(document)
    }

    var string: NSString { storage.string as NSString }
    /// The furthest a caret can go.
    public var end: Int { max(storage.length - 1, 0) }

    // MARK: Documents

    /// Shows [document], forgetting what was here and how to undo it.
    public func load(_ document: PostDocument) {
        undoStack = []
        redoStack = []
        lastChange = nil
        objects = [:]
        let text = NSMutableAttributedString()
        text.append(line(document.title.split(whereSeparator: \.isNewline).joined(separator: " "), .title))
        text.append(attributed(document.blocks))
        if document.blocks.isEmpty { text.append(line("", .body)) }
        storage.setAttributedString(text)
        normalize(NSRange(location: 0, length: storage.length))
        selection = NSRange(location: 0, length: 0)
        settleTyping()
    }

    public var document: PostDocument {
        var document = PostDocument()
        var code: (group: UUID, language: String, lines: [String])?
        func endCode() {
            if let c = code { document.blocks.append(.code(CodeBlock(language: c.language, text: c.lines.joined(separator: "\n")))) }
            code = nil
        }
        eachParagraph { range, mark in
            let words = NSRange(location: range.location, length: range.length - 1)
            if case .code(let group, let language) = mark.kind {
                if code?.group != group { endCode(); code = (group, language, []) }
                code!.lines.append(string.substring(with: words))
                return
            }
            endCode()
            switch mark.kind {
            case .title: document.title = string.substring(with: words)
            case .text(let kind): document.blocks.append(.paragraph(Paragraph(kind, spans(in: words))))
            case .object(let id): if let object = objects[id] { document.blocks.append(object.block) }
            case .code: break
            }
        }
        endCode()
        // The empty line kept under the last object, or a new post's.
        while case .paragraph(let p)? = document.blocks.last, p.kind == .body, p.spans.isEmpty { document.blocks.removeLast() }
        return document
    }

    private func attributes(_ mark: BlockMark, _ style: InlineStyle = [], address: String? = nil) -> [NSAttributedString.Key: Any] {
        var out: [NSAttributedString.Key: Any] = [.block: mark]
        if !style.isEmpty { out[.inlineStyle] = style.rawValue as NSNumber }
        if let address { out[.address] = address }
        return out
    }

    /// What is typed next, in full.
    public var typingAttributes: [NSAttributedString.Key: Any] {
        attributes(mark(at: selection.location), typingStyle, address: typingAddress)
    }

    private func line(_ text: String, _ mark: BlockMark) -> NSAttributedString {
        NSAttributedString(string: text + "\n", attributes: attributes(mark))
    }

    private func line(_ spans: [Span], _ mark: BlockMark) -> NSAttributedString {
        let out = NSMutableAttributedString()
        for span in spans { out.append(NSAttributedString(string: span.text.replacing("\n", with: "\u{2028}"), attributes: attributes(mark, span.style, address: span.link))) }
        out.append(NSAttributedString(string: "\n", attributes: attributes(mark)))
        return out
    }

    /// [blocks] as paragraphs, keeping their objects here under new names.
    private func attributed(_ blocks: [Block]) -> NSAttributedString {
        let out = NSMutableAttributedString()
        func add(_ object: EditorObject) {
            let id = UUID()
            objects[id] = object
            out.append(line(Self.objectCharacter, BlockMark(.object(id))))
        }
        for block in blocks {
            switch block {
            case .paragraph(let p): out.append(line(p.spans, BlockMark(.text(p.kind))))
            case .code(let c):
                let mark = BlockMark(.code(group: UUID(), language: c.language))
                for text in c.text.split(separator: "\n", omittingEmptySubsequences: false) { out.append(line(String(text), mark)) }
            case .media, .gallery, .widget, .divider, .summaryBreak: if let object = EditorObject(block) { add(object) }
            }
        }
        return out
    }

    private func spans(in range: NSRange) -> [Span] {
        guard range.length > 0 else { return [] }
        var out: [Span] = []
        storage.enumerateAttributes(in: range) { attributes, range, _ in
            out.append(Span(string.substring(with: range), Self.style(attributes), link: attributes[.address] as? String))
        }
        return Span.merged(out)
    }

    // MARK: Looking

    public static func style(_ attributes: [NSAttributedString.Key: Any]) -> InlineStyle {
        InlineStyle(rawValue: (attributes[.inlineStyle] as? NSNumber)?.intValue ?? 0)
    }

    public func paragraph(at location: Int) -> NSRange {
        string.paragraphRange(for: NSRange(location: min(max(location, 0), end), length: 0))
    }

    public func mark(at location: Int) -> BlockMark {
        guard storage.length > 0 else { return .title }
        return storage.attribute(.block, at: min(max(location, 0), end), effectiveRange: nil) as? BlockMark ?? .body
    }

    /// Every paragraph touching [range], or all of them.
    public func eachParagraph(in range: NSRange? = nil, _ body: (NSRange, BlockMark) -> Void) {
        let last = range?.upperBound ?? storage.length
        var at = paragraph(at: range?.location ?? 0).location
        while at < storage.length {
            let p = paragraph(at: at)
            body(p, mark(at: p.location))
            at = p.upperBound
            if at >= last { break }
        }
    }

    private func words(in p: NSRange) -> String { string.substring(with: NSRange(location: p.location, length: p.length - 1)) }

    public func location(of object: UUID) -> Int? {
        var found: Int?
        storage.enumerateAttribute(.block, in: NSRange(location: 0, length: storage.length)) { value, range, stop in
            if (value as? BlockMark)?.object == object { found = range.location; stop.pointee = true }
        }
        return found
    }

    /// The whole code block around [location].
    public func codeBlock(at location: Int) -> NSRange? {
        guard case .code(let group, _) = mark(at: location).kind else { return nil }
        var range = paragraph(at: location)
        func isSame(_ at: Int) -> Bool { if case .code(group, _) = mark(at: at).kind { true } else { false } }
        while range.location > 0, isSame(range.location - 1) { range = range.union(paragraph(at: range.location - 1)) }
        while range.upperBound < storage.length, isSame(range.upperBound) { range = range.union(paragraph(at: range.upperBound)) }
        return range
    }

    /// The number a numbered item shows.
    public func number(at location: Int) -> Int {
        guard case .text(.numbered(let level)) = mark(at: location).kind else { return 1 }
        var n = 1
        var p = paragraph(at: location)
        while p.location > 0 {
            p = paragraph(at: p.location - 1)
            guard let kind = mark(at: p.location).text, let other = kind.listLevel, other >= level else { break }
            if other == level { if case .numbered = kind { n += 1 } else { break } }
        }
        return n
    }

    /// The styles on all of what is selected, or on what is typed next.
    public var selectedStyle: InlineStyle {
        guard selection.length > 0 else { return typingStyle }
        var all: InlineStyle = [.bold, .italic, .code]
        var isText = false
        eachStyled(in: selection) { _, style in
            isText = true
            all.formIntersection(style)
        }
        return isText ? all : []
    }

    /// The runs of [range] that can be styled: not the title, code or objects.
    private func eachStyled(in range: NSRange, _ body: (NSRange, InlineStyle) -> Void) {
        storage.enumerateAttributes(in: range) { attributes, run, _ in
            guard (attributes[.block] as? BlockMark)?.text != nil, string.substring(with: run) != "\n" else { return }
            body(run, Self.style(attributes))
        }
    }

    /// The link the caret or selection is in, and its whole range.
    public func link(at location: Int) -> (address: String, range: NSRange)? {
        for at in [location, location - 1] where at >= 0 && at < storage.length {
            var range = NSRange()
            if let address = storage.attribute(.address, at: at, longestEffectiveRange: &range, in: paragraph(at: at)) as? String { return (address, range) }
        }
        return nil
    }

    // MARK: Selecting

    /// Takes the selection the text view has, and gives back the one it
    /// should have.
    @discardableResult
    public func select(_ range: NSRange) -> NSRange {
        let start = min(max(range.location, 0), end)
        let fixed = NSRange(location: start, length: min(max(range.upperBound, start), end) - start)
        if fixed != selection {
            selection = fixed
            settleTyping()
            lastChange = nil
        }
        return fixed
    }

    /// What is typed next takes the look of what it follows. A link or code
    /// does not grow when typed at the end of.
    private func settleTyping() {
        typingStyle = []
        typingAddress = nil
        let p = paragraph(at: selection.location)
        guard storage.length > 0, mark(at: selection.location).text != nil else { return }
        let inside = selection.location > p.location
        let before = storage.attributes(at: inside ? selection.location - 1 : selection.location, effectiveRange: nil)
        let after = storage.attributes(at: selection.location, effectiveRange: nil)
        typingStyle = Self.style(before)
        if !Self.style(after).contains(.code) || !inside { typingStyle.remove(.code) }
        if inside, let address = before[.address] as? String, after[.address] as? String == address { typingAddress = address }
    }

    // MARK: Undo

    private struct Snapshot {
        let text: NSAttributedString
        let objects: [UUID: EditorObject]
        let selection: NSRange
    }

    public enum Change: Equatable {
        case typing, deleting, command
        /// Edits to one object that belong together, such as a widget's.
        case object(UUID)
        /// And to the caption of one of its photos.
        case caption(UUID, Int)
    }

    private var undoStack: [Snapshot] = []
    private var redoStack: [Snapshot] = []
    private var lastChange: (kind: Change, at: Date, location: Int)?

    public var canUndo: Bool { !undoStack.isEmpty }
    public var canRedo: Bool { !redoStack.isEmpty }

    private var snapshot: Snapshot { Snapshot(text: NSAttributedString(attributedString: storage), objects: objects, selection: selection) }

    /// Marks a place to undo to, before a change of [kind], unless it goes
    /// on from the last one.
    private func checkpoint(_ kind: Change) {
        let now = Date()
        if let last = lastChange, last.kind == kind, kind != .command, now.timeIntervalSince(last.at) < 1.2 {
            lastChange = (kind, now, last.location)
            return
        }
        undoStack.append(snapshot)
        if undoStack.count > 300 { undoStack.removeFirst() }
        redoStack = []
        lastChange = (kind, now, selection.location)
    }

    public func undo() { step(from: &undoStack, to: &redoStack) }
    public func redo() { step(from: &redoStack, to: &undoStack) }

    private func step(from: inout [Snapshot], to: inout [Snapshot]) {
        guard let last = from.popLast() else { return }
        to.append(snapshot)
        objects = last.objects
        storage.setAttributedString(last.text)
        selection = last.selection
        lastChange = nil
        settleTyping()
        decorate(self, NSRange(location: 0, length: storage.length))
        changed()
    }

    // MARK: Changing

    /// Replaces [range] and puts the caret after what went in.
    private func replace(_ range: NSRange, with text: NSAttributedString) {
        storage.replaceCharacters(in: range, with: text)
        selection = NSRange(location: range.location + text.length, length: 0)
    }

    private func finish(_ range: NSRange) {
        normalize(range)
        settleTyping()
        changed()
    }

    /// Puts right what an edit left: every paragraph one thing throughout,
    /// the title first and once, and each object on a line of its own.
    private func normalize(_ range: NSRange) {
        if storage.length == 0 { storage.append(line("", .title)) }
        if !string.hasSuffix("\n") { storage.append(NSAttributedString(string: "\n", attributes: attributes(mark(at: storage.length - 1)))) }
        var touched = string.paragraphRange(for: NSRange(location: min(range.location, end), length: min(range.length, storage.length - min(range.location, end))))

        func insert(_ text: NSAttributedString, at location: Int) {
            storage.insert(text, at: location)
            if selection.location >= location, !(selection.location == location && text.string == "\n") { selection.location += text.length }
            touched.length += text.length
        }

        var at = touched.location
        while at < touched.upperBound {
            var p = paragraph(at: at)
            var mark = mark(at: p.location)

            // An object shares its line with nothing.
            let object = string.range(of: Self.objectCharacter, range: p)
            if object.location != NSNotFound, p.length > 2 {
                let id = (storage.attribute(.block, at: object.location, effectiveRange: nil) as? BlockMark)?.object
                if id.flatMap({ objects[$0] }) == nil {
                    storage.deleteCharacters(in: object)
                    touched.length -= 1
                    if selection.location > object.location { selection.location -= 1 }
                    continue
                }
                if object.location > p.location {
                    // The words before it keep what they were.
                    insert(NSAttributedString(string: "\n", attributes: attributes(mark.object == nil ? mark : .body)), at: object.location)
                    p = paragraph(at: at)
                } else {
                    let after = storage.attribute(.block, at: object.location + 1, effectiveRange: nil) as? BlockMark
                    insert(NSAttributedString(string: "\n", attributes: attributes(BlockMark(.object(id!)))), at: object.location + 1)
                    let rest = paragraph(at: object.location + 2)
                    storage.addAttribute(.block, value: after?.object == nil && after != nil ? after! : BlockMark.body, range: rest)
                    p = paragraph(at: at)
                }
                mark = self.mark(at: p.location)
            } else if mark.object != nil, object.location == NSNotFound {
                mark = .body
            }

            if p.location == 0 {
                if mark.object != nil {
                    // Something must be the title.
                    insert(line("", .title), at: 0)
                    at = 1
                    continue
                }
                mark = .title
            } else if mark == .title {
                mark = .body
            }
            storage.addAttribute(.block, value: mark, range: p)
            if mark.text == nil {
                storage.removeAttribute(.inlineStyle, range: p)
                storage.removeAttribute(.address, range: p)
            }
            at = p.upperBound
        }
        // An object is never last: there is always a line to write on after it.
        if mark(at: end).object != nil {
            storage.append(line("", .body))
            touched.length = storage.length - touched.location
        }
        selection = NSRange(location: min(selection.location, end), length: min(selection.length, end - min(selection.location, end)))
        decorate(self, NSRange(location: touched.location, length: min(touched.length, storage.length - touched.location)))
    }

    // MARK: Typing

    /// Whether what the keyboard is about to do is done here instead: a new
    /// line, a shortcut, or anything that joins, splits or removes blocks.
    /// Plain typing is left to the text view, which calls typed() after.
    public func type(_ text: String, replacing asked: NSRange) -> Bool {
        let range = NSRange(location: min(asked.location, end), length: max(0, min(asked.upperBound, end) - min(asked.location, end)))
        let mark = mark(at: range.location)
        let p = paragraph(at: range.location)

        if text == "\n" {
            newline(replacing: range)
            return true
        }
        if text.isEmpty {
            if selection.length == 0, range.length == 1, range.upperBound == selection.location, string.character(at: range.location) == 10 {
                deleteBackwardAtStart()
                return true
            }
            checkpoint(.deleting)
            guard range != asked || !isWithinLine(range) else { return false }
            guard range.length > 0 else { return true }
            replace(range, with: NSAttributedString())
            finish(NSRange(location: range.location, length: 0))
            return true
        }
        if text.contains(where: \.isNewline), text != "\u{2028}" {
            selection = range
            paste(text: text)
            return true
        }
        // Beside an object, a line of its own.
        if mark.object != nil, range.length == 0 {
            checkpoint(.typing)
            let before = range.location == p.location
            let line = NSMutableAttributedString(string: text + "\n", attributes: attributes(.body))
            storage.insert(line, at: before ? p.location : p.upperBound)
            selection = NSRange(location: (before ? p.location : p.upperBound) + (text as NSString).length, length: 0)
            finish(NSRange(location: p.location, length: p.length + line.length))
            return true
        }
        if range.length == 0, mark.text != nil {
            if text == " " {
                if blockShortcut(p, caret: range.location) { return true }
                linkAddress(before: range.location)
            } else if text.count == 1, "*_`)".contains(text), inlineShortcut(text, p, caret: range.location) {
                return true
            }
        }
        checkpoint(.typing)
        guard range != asked || !isWithinLine(range) else { return false }
        let start = attributes(mark.object == nil ? mark : .body, typingStyle)
        replace(range, with: NSAttributedString(string: text, attributes: start))
        finish(NSRange(location: range.location, length: (text as NSString).length))
        return true
    }

    /// Before the text view starts composing (Japanese, say, or an accent),
    /// which it does by itself until typed() is called.
    public func willCompose() { checkpoint(.typing) }

    private func isWithinLine(_ range: NSRange) -> Bool {
        range.length == 0 || (string.range(of: "\n", range: range).location == NSNotFound && string.range(of: Self.objectCharacter, range: range).location == NSNotFound)
    }

    /// After the text view has changed the text itself, with its selection
    /// as it now is.
    public func typed(selection now: NSRange) {
        let style = typingStyle, address = typingAddress
        selection = NSRange(location: min(now.location, storage.length), length: 0)
        normalize(paragraph(at: min(now.location, end)))
        selection = NSRange(location: min(now.location, end), length: min(now.length, end - min(now.location, end)))
        typingStyle = style
        typingAddress = address
        changed()
    }

    /// `## `, `- `, `1. ` and `> ` at the start of a line make it what they
    /// mark, and are gone. Undo brings back what was typed.
    private func blockShortcut(_ p: NSRange, caret: Int) -> Bool {
        guard mark(at: caret).text == .body else { return false }
        let prefix = NSRange(location: p.location, length: caret - p.location)
        let kind: ParagraphKind
        switch string.substring(with: prefix) {
        case "#", "##": kind = .heading
        case "###": kind = .subheading
        case "-", "*", "+": kind = .bullet(level: 0)
        case ">": kind = .quote
        case let s where s.wholeMatch(of: /[0-9]{1,3}[.)]/) != nil: kind = .numbered(level: 0)
        case let s where s.hasPrefix("```") && !s.dropFirst(3).contains("`"):
            literal(" ", at: caret)
            makeCode(p, language: CodeBlock.cleanLanguage(String(s.dropFirst(3))))
            return true
        default: return false
        }
        literal(" ", at: caret)
        storage.deleteCharacters(in: NSRange(location: p.location, length: prefix.length + 1))
        storage.addAttribute(.block, value: BlockMark(.text(kind)), range: paragraph(at: p.location))
        selection = NSRange(location: p.location, length: 0)
        finish(selection)
        return true
    }

    /// Types [text] as it is, as somewhere for undo to go back to.
    private func literal(_ text: String, at caret: Int) {
        checkpoint(.typing)
        replace(NSRange(location: caret, length: 0), with: NSAttributedString(string: text, attributes: typingAttributes))
        normalize(selection)
        undoStack.append(snapshot)
        redoStack = []
        lastChange = nil
    }

    /// `**bold**`, `*italic*`, `_italic_`, `` `code` `` and
    /// `[words](address)` become what they mark when the last character is
    /// typed.
    private func inlineShortcut(_ typed: String, _ p: NSRange, caret: Int) -> Bool {
        let before = string.substring(with: NSRange(location: p.location, length: caret - p.location)) + typed
        let words: Substring
        let all: Substring
        var style: InlineStyle = []
        var address: String?
        if typed == ")" {
            guard let m = before.firstMatch(of: /\[([^\[\]]+)\]\(([^()\s]+)\)$/), let url = Link.clean(String(m.2)) else { return false }
            (all, words, address) = (m.0, m.1, url)
        } else if typed == "`" {
            guard let m = before.firstMatch(of: /`([^`]+)`$/) else { return false }
            (all, words, style) = (m.0, m.1, .code)
        } else if let m = before.firstMatch(of: /\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/) {
            (all, words, style) = (m.0, m.1, .bold)
        } else if let m = before.firstMatch(of: /(?:^|[^*\w])(\*([^*\s](?:[^*]*[^*\s])?)\*)$/) ?? before.firstMatch(of: /(?:^|[^_\w])(_([^_\s](?:[^_]*[^_\s])?)_)$/) {
            (all, words, style) = (m.1, m.2, .italic)
        } else {
            return false
        }
        let start = p.location + before[..<all.startIndex].utf16.count
        let lead = before[all.startIndex..<words.startIndex].utf16.count
        // Not when any of it is code already.
        var isCode = false
        storage.enumerateAttribute(.inlineStyle, in: NSRange(location: start, length: caret - start)) { value, _, _ in
            if InlineStyle(rawValue: (value as? NSNumber)?.intValue ?? 0).contains(.code) { isCode = true }
        }
        guard !isCode else { return false }

        literal(typed, at: caret)
        let inside = NSRange(location: start + lead, length: words.utf16.count)
        storage.deleteCharacters(in: NSRange(location: inside.upperBound, length: all.utf16.count - lead - inside.length))
        storage.deleteCharacters(in: NSRange(location: start, length: lead))
        let made = NSRange(location: start, length: inside.length)
        apply(made) { $0.union(style) }
        if let address { storage.addAttribute(.address, value: address, range: made) }
        selection = NSRange(location: made.upperBound, length: 0)
        normalize(made)
        typingStyle = Self.style(storage.attributes(at: start, effectiveRange: nil)).subtracting(style).subtracting(.code)
        typingAddress = nil
        changed()
        return true
    }

    /// An address typed in full becomes a link once something follows it.
    private func linkAddress(before caret: Int) {
        let p = paragraph(at: caret)
        let line = string.substring(with: NSRange(location: p.location, length: caret - p.location))
        guard let word = line.split(whereSeparator: \.isWhitespace).last, line.hasSuffix(word), let url = Link.address(startingIn: String(word)) else { return }
        let range = NSRange(location: caret - word.utf16.count, length: url.utf16.count)
        var plain = true
        storage.enumerateAttributes(in: range) { attributes, _, _ in
            if attributes[.address] != nil || Self.style(attributes).contains(.code) { plain = false }
        }
        guard plain else { return }
        checkpoint(.command)
        storage.addAttribute(.address, value: url, range: range)
        normalize(range)
    }

    private func newline(replacing range: NSRange) {
        checkpoint(.command)
        if range.length > 0 {
            replace(range, with: NSAttributedString())
            normalize(NSRange(location: range.location, length: 0))
        }
        let caret = min(range.location, end)
        let p = paragraph(at: caret)
        let mark = mark(at: caret)
        let text = words(in: p)
        let isAtStart = caret == p.location, isAtEnd = caret == p.upperBound - 1

        /// Splits the line, the new one being [next].
        func split(_ next: BlockMark, first: BlockMark? = nil, adding: String = "") {
            storage.insert(NSAttributedString(string: "\n" + adding, attributes: attributes(first ?? mark)), at: caret)
            let after = paragraph(at: caret + 1)
            storage.addAttribute(.block, value: next, range: after)
            selection = NSRange(location: caret + 1 + adding.utf16.count, length: 0)
            finish(NSRange(location: p.location, length: after.upperBound - p.location))
        }
        func become(_ next: BlockMark) {
            storage.addAttribute(.block, value: next, range: p)
            selection = NSRange(location: caret, length: 0)
            finish(p)
        }

        switch mark.kind {
        case .title:
            let next = p.upperBound
            if isAtEnd, next < storage.length, self.mark(at: next).text != nil, paragraph(at: next).length == 1 {
                // Down to the empty line that is already there.
                selection = NSRange(location: next, length: 0)
                finish(selection)
            } else {
                split(.body)
            }
        case .object:
            storage.insert(line("", .body), at: isAtStart ? p.location : p.upperBound)
            selection = NSRange(location: isAtStart ? p.location : p.upperBound, length: 0)
            finish(NSRange(location: p.location, length: p.length + 1))
        case .code:
            let block = codeBlock(at: caret)!
            if text.allSatisfy(\.isWhitespace), p.upperBound == block.upperBound, block.length > p.length {
                // A second return at the end of the code leaves it.
                storage.replaceCharacters(in: p, with: line("", .body))
                selection = NSRange(location: p.location, length: 0)
                finish(selection)
            } else {
                split(mark, adding: String(text.prefix(caret - p.location).prefix { $0 == " " || $0 == "\t" }))
            }
        case .text(let kind):
            if kind == .body, isAtEnd {
                if text.hasPrefix("```"), !text.dropFirst(3).contains("`") {
                    makeCode(p, language: CodeBlock.cleanLanguage(String(text.dropFirst(3))))
                    return
                }
                if text == "---" || text == "***" || text == "<!--more-->" {
                    storage.replaceCharacters(in: p, with: line("", .body))
                    selection = NSRange(location: p.location, length: 0)
                    put(text == "<!--more-->" ? .summaryBreak : .divider)
                    return
                }
            }
            if let level = kind.listLevel, text.isEmpty {
                become(level > 0 ? BlockMark(.text(kind.atLevel(level - 1))) : .body)
            } else if kind == .quote, text.isEmpty {
                become(.body)
            } else if kind == .heading || kind == .subheading {
                isAtStart && !text.isEmpty ? split(mark, first: .body) : split(.body)
            } else {
                if isAtEnd || !isAtStart { linkAddress(before: caret) }
                split(mark)
            }
        }
    }

    /// Backspace with the caret at the start of a line: a heading or list
    /// item is a plain line first; an object above is selected before it is
    /// deleted.
    private func deleteBackwardAtStart() {
        let p = paragraph(at: selection.location)
        guard p.location > 0 else { return }
        checkpoint(.command)
        func become(_ next: BlockMark) {
            storage.addAttribute(.block, value: next, range: p)
            finish(p)
        }
        let mark = mark(at: p.location)
        if case .text(let kind) = mark.kind, kind != .body {
            return become(kind.listLevel.map { $0 > 0 ? BlockMark(.text(kind.atLevel($0 - 1))) : .body } ?? .body)
        }
        if mark.isCode, codeBlock(at: p.location)?.location == p.location { return become(.body) }
        let above = paragraph(at: p.location - 1)
        if self.mark(at: above.location).object != nil {
            if p.length == 1, p.upperBound < storage.length { storage.deleteCharacters(in: p) }
            selection = NSRange(location: above.location, length: 1)
            finish(above)
            selection = NSRange(location: above.location, length: 1)
            return
        }
        replace(NSRange(location: p.location - 1, length: 1), with: NSAttributedString())
        finish(selection)
    }

    // MARK: Formatting

    private func apply(_ range: NSRange, _ change: (InlineStyle) -> InlineStyle) {
        eachStyled(in: range) { run, style in
            let next = change(style)
            if next.isEmpty { storage.removeAttribute(.inlineStyle, range: run) }
            else { storage.addAttribute(.inlineStyle, value: next.rawValue as NSNumber, range: run) }
        }
    }

    /// Puts [style] on what is selected, or takes it off when it is on all
    /// of it; with nothing selected, on what is typed next.
    public func toggle(_ style: InlineStyle) {
        guard selection.length > 0 else {
            guard mark(at: selection.location).text != nil else { return }
            typingStyle.formSymmetricDifference(style)
            return changed()
        }
        checkpoint(.command)
        let on = selectedStyle.contains(style)
        let kept = selection
        apply(selection) { on ? $0.subtracting(style) : $0.union(style) }
        normalize(selection)
        selection = kept
        settleTyping()
        changed()
    }

    /// Makes the selected paragraphs [kind], or plain again when they all
    /// are already. A list keeps how deep each item is.
    public func toggle(_ kind: ParagraphKind) {
        var marks: [BlockMark] = []
        eachParagraph(in: selection) { _, mark in if mark.text != nil || mark.isCode { marks.append(mark) } }
        guard !marks.isEmpty else { return }
        func isKind(_ mark: BlockMark) -> Bool {
            switch (mark.text, kind) {
            case (.bullet, .bullet), (.numbered, .numbered): true
            case (let have?, _): have == kind
            default: false
            }
        }
        set(marks.allSatisfy(isKind) ? .body : kind)
    }

    public func set(_ kind: ParagraphKind) {
        checkpoint(.command)
        let kept = selection
        eachParagraph(in: selection) { range, mark in
            guard mark.text != nil || mark.isCode else { return }
            let next = kind.listLevel != nil ? kind.atLevel(mark.text?.listLevel ?? 0) : kind
            storage.addAttribute(.block, value: BlockMark(.text(next)), range: range)
        }
        normalize(selection)
        selection = kept
        settleTyping()
        changed()
    }

    /// Makes the selected paragraphs a code block. In one, makes what is
    /// selected of it plain again, or all of it.
    public func toggleCode(language: String = "") {
        if let block = codeBlock(at: selection.location) {
            let kept = selection
            if selection.length == 0 { selection = NSRange(location: block.location, length: block.length - 1) }
            set(.body)
            selection = kept
            settleTyping()
            return
        }
        checkpoint(.command)
        let kept = selection
        let mark = BlockMark(.code(group: UUID(), language: language))
        eachParagraph(in: selection) { range, old in
            if old.text != nil || old.isCode { storage.addAttribute(.block, value: mark, range: range) }
        }
        normalize(selection)
        selection = kept
        if self.mark(at: end).isCode, codeBlock(at: end)?.contains(selection.location) == true { appendLine() }
        settleTyping()
        changed()
    }

    /// Moves the caret from a code block to the line under it, making one if
    /// what follows is not plain.
    public func leaveCode() {
        guard let block = codeBlock(at: selection.location) else { return }
        checkpoint(.command)
        if block.upperBound >= storage.length || mark(at: block.upperBound) != .body {
            storage.insert(line("", .body), at: block.upperBound)
        }
        selection = NSRange(location: block.upperBound, length: 0)
        finish(selection)
    }

    private func appendLine() {
        let at = storage.length
        storage.append(line("", .body))
        let kept = selection
        normalize(NSRange(location: at, length: 1))
        selection = kept
    }

    /// Replaces the line [p] with an empty code block.
    private func makeCode(_ p: NSRange, language: String) {
        let p = paragraph(at: p.location)
        let code = line("", BlockMark(.code(group: UUID(), language: language)))
        storage.replaceCharacters(in: p, with: code)
        if p.location + 1 == storage.length { storage.append(line("", .body)) }
        selection = NSRange(location: p.location, length: 0)
        finish(NSRange(location: p.location, length: 2))
    }

    public func setLanguage(_ language: String, ofCodeAt location: Int) {
        guard let range = codeBlock(at: location), case .code(let group, _) = mark(at: location).kind else { return }
        checkpoint(.command)
        let kept = selection
        storage.addAttribute(.block, value: BlockMark(.code(group: group, language: CodeBlock.cleanLanguage(language))), range: range)
        normalize(range)
        selection = kept
        changed()
    }

    /// How deep an item can go: one more than the one above it.
    public static let deepest = 5

    /// Moves the selected list items in or out a level; in code, adds or
    /// takes away an indent.
    public func indent(by step: Int) {
        guard canIndent(by: step) else { return }
        checkpoint(.command)
        if mark(at: selection.location).isCode {
            var kept = selection
            var starts: [Int] = []
            eachParagraph(in: selection) { range, mark in if mark.isCode { starts.append(range.location) } }
            for (n, start) in starts.enumerated().reversed() {
                if step > 0 {
                    storage.insert(NSAttributedString(string: "  ", attributes: attributes(mark(at: start))), at: start)
                    if n == 0 { kept.location += 2 } else { kept.length += 2 }
                } else {
                    let line = words(in: paragraph(at: start))
                    let count = line.hasPrefix("\t") ? 1 : min(2, line.prefix { $0 == " " }.count)
                    storage.deleteCharacters(in: NSRange(location: start, length: count))
                    if n == 0 { kept.location = max(start, kept.location - count) } else { kept.length = max(0, kept.length - count) }
                }
            }
            normalize(NSRange(location: starts.first ?? 0, length: kept.upperBound - (starts.first ?? 0)))
            selection = kept
        } else {
            let kept = selection
            eachParagraph(in: selection) { range, mark in
                guard let kind = mark.text, let level = kind.listLevel else { return }
                storage.addAttribute(.block, value: BlockMark(.text(kind.atLevel(min(max(level + step, 0), Self.deepest)))), range: range)
            }
            normalize(selection)
            selection = kept
        }
        settleTyping()
        changed()
    }

    public func canIndent(by step: Int) -> Bool {
        let p = paragraph(at: selection.location)
        let mark = mark(at: p.location)
        if mark.isCode { return step > 0 || words(in: p).hasPrefix(" ") || words(in: p).hasPrefix("\t") }
        guard let level = mark.text?.listLevel else { return false }
        if step < 0 { return level > 0 }
        guard p.location > 0, let above = self.mark(at: p.location - 1).text?.listLevel else { return false }
        return level <= above && level < Self.deepest
    }

    /// Links what is selected, or the link the caret is in, or new words.
    /// An empty address takes the link off.
    public func setLink(_ address: String, words: String? = nil) {
        var isText = mark(at: selection.location).text != nil
        eachStyled(in: selection) { _, _ in isText = true }
        guard isText else { return }
        let existing = link(at: selection.location)
        guard let url = Link.clean(address) else {
            guard address.isEmpty, let existing else { return }
            checkpoint(.command)
            storage.removeAttribute(.address, range: existing.range)
            normalize(existing.range)
            settleTyping()
            return changed()
        }
        checkpoint(.command)
        var range = selection.length > 0 ? selection : existing?.range ?? selection
        if range.length == 0 || words != nil && words != string.substring(with: range) {
            let text = words.flatMap { $0.isEmpty ? nil : $0 } ?? address
            let style = range.length > 0 ? Self.style(storage.attributes(at: range.location, effectiveRange: nil)) : typingStyle
            storage.replaceCharacters(in: range, with: NSAttributedString(string: text, attributes: attributes(mark(at: range.location), style)))
            range.length = text.utf16.count
        }
        eachStyled(in: range) { run, _ in storage.addAttribute(.address, value: url, range: run) }
        normalize(range)
        selection = NSRange(location: range.upperBound, length: 0)
        settleTyping()
        changed()
    }

    // MARK: Objects

    /// Puts [object] on a line of its own at the caret: in place of an empty
    /// line, above a line the caret starts, else below the one it is in. The
    /// caret goes on to the line after. There is one summary break, so a
    /// second is the first one moved.
    @discardableResult
    public func insert(_ object: EditorObject) -> UUID {
        checkpoint(.command)
        return put(object)
    }

    @discardableResult
    private func put(_ object: EditorObject) -> UUID {
        if object == .summaryBreak, let id = summaryBreak, let at = location(of: id) {
            storage.deleteCharacters(in: paragraph(at: at))
            if selection.location > at { selection.location -= 2 }
            selection.length = 0
            normalize(NSRange(location: min(at, end), length: 0))
        }
        if selection.length > 0 {
            replace(selection, with: NSAttributedString())
            normalize(selection)
        }
        let id = UUID()
        objects[id] = object
        let new = line(Self.objectCharacter, BlockMark(.object(id)))
        var p = paragraph(at: selection.location)
        let mark = mark(at: p.location)
        if let code = codeBlock(at: p.location) { p = code }
        var at = p.upperBound
        if mark.text != nil, p.length == 1 {
            storage.replaceCharacters(in: p, with: new)
            at = p.location
        } else {
            if mark != .title, !mark.isCode, selection.location == p.location { at = p.location }
            storage.insert(new, at: at)
        }
        selection = NSRange(location: at + 2, length: 0)
        if at + 2 == storage.length { storage.append(line("", .body)) }
        finish(NSRange(location: at, length: 3))
        return id
    }

    /// Puts [media], chosen together, at the caret, to be undone together:
    /// photos that follow each other are a gallery, one by itself a photo,
    /// and a video stands alone.
    public func insert(_ media: [MediaBlock]) {
        guard !media.isEmpty else { return }
        checkpoint(.command)
        for block in Self.grouped(media) { if let object = EditorObject(block) { put(object) } }
    }

    static func grouped(_ media: [MediaBlock]) -> [Block] {
        media.reduce(into: []) { out, next in
            if next.kind == .image, let last = out.last, last.items.allSatisfy({ $0.kind == .image }) { out[out.count - 1] = .gallery(last.items + [next]) }
            else { out.append(.media(next)) }
        }
    }

    /// Gives the object [id] these photos: one is a photo, more are a
    /// gallery, and with none it goes. The caret stays, but for that.
    public func setItems(_ items: [MediaBlock], of id: UUID, change: Change = .command) {
        guard let object = objects[id], location(of: id) != nil else { return }
        guard let next = object.block.with(items).flatMap(EditorObject.init) else { return remove(id) }
        update(id, change: change) { $0 = next }
    }

    public var summaryBreak: UUID? {
        var found: UUID?
        eachParagraph { _, mark in if let id = mark.object, objects[id] == .summaryBreak { found = id } }
        return found
    }

    /// Changes the object [id]. Edits with the same [change] in quick
    /// succession are undone together; nil is not undone, for what the app
    /// learns rather than what the writer does.
    public func update(_ id: UUID, change: Change? = .command, _ edit: (inout EditorObject) -> Void) {
        guard var object = objects[id] else { return }
        edit(&object)
        guard object != objects[id] else { return }
        if let change { checkpoint(change) }
        objects[id] = object
        if let at = location(of: id) { decorate(self, paragraph(at: at)) }
        changed()
    }

    public func remove(_ id: UUID) {
        guard let at = location(of: id) else { return }
        checkpoint(.command)
        storage.deleteCharacters(in: paragraph(at: at))
        selection = NSRange(location: min(at, end), length: 0)
        finish(selection)
    }

    /// The places an object can be moved to: the start of each block after
    /// the title, and the end of the text.
    public var gaps: [Int] {
        var out: [Int] = []
        var lastGroup: UUID?
        eachParagraph { range, mark in
            var group: UUID?
            if case .code(let g, _) = mark.kind { group = g }
            if mark != .title, group == nil || group != lastGroup { out.append(range.location) }
            lastGroup = group
        }
        // Not below the empty line kept at the end.
        return paragraph(at: end).length == 1 && mark(at: end) == .body ? out : out + [storage.length]
    }

    /// Moves the object [id] to the gap at [location].
    public func move(_ id: UUID, to location: Int) {
        guard let at = self.location(of: id), gaps.contains(location), location != at, location != at + 2 else { return }
        checkpoint(.command)
        let text = storage.attributedSubstring(from: paragraph(at: at))
        storage.insert(text, at: location)
        storage.deleteCharacters(in: NSRange(location: location <= at ? at + 2 : at, length: 2))
        // The caret goes on from it, as it does after one is put in.
        selection = NSRange(location: min(location <= at ? location + 2 : location, end), length: 0)
        finish(NSRange(location: 0, length: storage.length))
    }

    /// Moves the object [id] past the block before or after it.
    public func move(_ id: UUID, by step: Int) {
        guard let at = location(of: id) else { return }
        let gaps = gaps
        guard let i = gaps.firstIndex(of: at) else { return }
        let to = step < 0 ? i - 1 : i + 2
        if gaps.indices.contains(to) { move(id, to: gaps[to]) }
    }

    // MARK: Copy and paste

    /// The selected text as blocks, to paste into this or another post.
    public func copied() -> [Block] {
        guard selection.length > 0 else { return [] }
        let part = EditorText()
        part.objects = objects
        let text = NSMutableAttributedString(attributedString: storage.attributedSubstring(from: selection))
        text.enumerateAttribute(.block, in: NSRange(location: 0, length: text.length)) { value, range, _ in
            if value as? BlockMark == .title { text.addAttribute(.block, value: BlockMark.body, range: range) }
        }
        text.insert(part.line("", .title), at: 0)
        part.storage.setAttributedString(text)
        part.normalize(NSRange(location: 0, length: text.length))
        return part.document.blocks
    }

    public func deleteSelection() {
        guard selection.length > 0 else { return }
        checkpoint(.command)
        replace(selection, with: NSAttributedString())
        finish(selection)
    }

    /// Pastes plain text: in code as it is, else a paragraph a line. An
    /// address pasted over words links them.
    public func paste(text: String) {
        let text = text.replacing("\r\n", with: "\n").replacing("\r", with: "\n").replacing("\u{2029}", with: "\n").replacing(Self.objectCharacter, with: "")
        let mark = mark(at: selection.location)
        if mark.isCode {
            checkpoint(.command)
            let lines = NSAttributedString(string: text, attributes: attributes(mark))
            let at = selection.location
            replace(selection, with: lines)
            return finish(NSRange(location: at, length: lines.length))
        }
        let word = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if mark.text != nil, let url = Link.address(startingIn: word), url == word {
            if selection.length > 0, isWithinLine(selection) { return setLink(url) }
            return paste([.paragraph(Paragraph(.body, [Span(url, link: url)]))])
        }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).filter { !$0.allSatisfy(\.isWhitespace) }
        guard !lines.isEmpty else {
            if !text.isEmpty { paste([.paragraph(Paragraph(.body, " "))]) }
            return
        }
        paste(lines.map { .paragraph(Paragraph(.body, lines.count == 1 ? String($0) : $0.trimmingCharacters(in: .whitespaces))) })
    }

    /// Pastes [blocks] at the caret. A single paragraph joins the line; more
    /// keep what they are, the first joining the line only when there is
    /// something on it.
    public func paste(_ blocks: [Block]) {
        guard !blocks.isEmpty else { return }
        if mark(at: selection.location).isCode {
            return paste(text: PostDocument(blocks: blocks).plainText)
        }
        checkpoint(.command)
        if selection.length > 0 {
            replace(selection, with: NSAttributedString())
            normalize(selection)
        }
        let caret = selection.location
        let p = paragraph(at: caret)
        let mark = mark(at: caret)
        var rest = blocks[...]
        var at = caret

        // Beside an object, everything goes on lines of its own.
        if mark.object == nil, case .paragraph(let first)? = rest.first {
            rest.removeFirst()
            let takesKind = p.length == 1 && mark == .body
            let joined = takesKind ? BlockMark(.text(first.kind)) : mark
            let words = NSMutableAttributedString(attributedString: line(first.spans, joined))
            words.deleteCharacters(in: NSRange(location: words.length - 1, length: 1))
            storage.insert(words, at: caret)
            if takesKind { storage.addAttribute(.block, value: joined, range: paragraph(at: caret)) }
            at = caret + words.length
        }
        if rest.isEmpty {
            selection = NSRange(location: at, length: 0)
            return finish(NSRange(location: p.location, length: at - p.location))
        }
        let after: Int
        if mark.object != nil {
            after = caret == p.location ? p.location : p.upperBound
        } else {
            // The words after the caret go below what is pasted.
            let line = paragraph(at: at)
            if at < line.upperBound - 1 {
                storage.insert(NSAttributedString(string: "\n", attributes: attributes(self.mark(at: at))), at: at)
                if mark == .title { storage.addAttribute(.block, value: BlockMark.body, range: paragraph(at: at + 1)) }
            }
            after = paragraph(at: at).upperBound
            if at == line.location, line.length == 1, mark == .body, blocks.count == rest.count {
                // Nothing on the line: it is replaced.
                let text = attributed(Array(rest))
                storage.replaceCharacters(in: line, with: text)
                selection = NSRange(location: line.location + text.length - 1, length: 0)
                return finish(NSRange(location: line.location, length: text.length))
            }
        }
        let text = attributed(Array(rest))
        storage.insert(text, at: after)
        selection = NSRange(location: after + text.length - 1, length: 0)
        finish(NSRange(location: p.location, length: after + text.length - p.location))
    }
}

extension NSString {
    fileprivate func range(of s: String, range: NSRange) -> NSRange { self.range(of: s, options: .literal, range: range) }
}
