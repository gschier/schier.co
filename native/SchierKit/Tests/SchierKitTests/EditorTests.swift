import Foundation
import Testing
@testable import SchierKit

@MainActor
extension EditorText {
    /// Types as a keyboard does: each character asked about first, then put
    /// in by the text view if it is not done here.
    func keys(_ text: String) {
        for ch in text { key(String(ch), replacing: selection) }
    }

    func key(_ text: String, replacing range: NSRange) {
        guard !type(text, replacing: range) else { return }
        storage.replaceCharacters(in: range, with: NSAttributedString(string: text, attributes: typingAttributes))
        typed(selection: NSRange(location: range.location + text.utf16.count, length: 0))
    }

    func backspace(_ times: Int = 1) {
        for _ in 0..<times {
            if selection.length > 0 { key("", replacing: selection) }
            else if selection.location > 0 { key("", replacing: NSRange(location: selection.location - 1, length: 1)) }
        }
    }

    func caret(after words: String) {
        select(NSRange(location: (storage.string as NSString).range(of: words).upperBound, length: 0))
    }

    func select(_ words: String) { select((storage.string as NSString).range(of: words)) }

    var markdown: String { MarkdownWriter().write(document) }

    /// What must hold after anything at all.
    func check(_ note: String = "", _ location: SourceLocation = #_sourceLocation) {
        let string = storage.string as NSString
        #expect(string.hasSuffix("\n"), "ends in a newline \(note)", sourceLocation: location)
        #expect(selection.upperBound <= end, "the caret is before it \(note)", sourceLocation: location)
        var first = true
        eachParagraph { range, mark in
            #expect((mark == .title) == first, "the title is first \(note)", sourceLocation: location)
            first = false
            var run = NSRange()
            _ = storage.attribute(.block, at: range.location, longestEffectiveRange: &run, in: range)
            #expect(run == range, "a paragraph is one thing \(note)", sourceLocation: location)
            let text = string.substring(with: range)
            if let id = mark.object {
                #expect(text == "\u{FFFC}\n" && objects[id] != nil, "an object is alone \(note)", sourceLocation: location)
            } else {
                #expect(!text.contains("\u{FFFC}"), "nothing stray \(note)", sourceLocation: location)
            }
        }
        #expect(mark(at: end).object == nil, "there is a line after the last object \(note)", sourceLocation: location)
    }
}

@MainActor
@Suite struct EditorTests {
    /// An editor with a title, and the caret in the empty body.
    func body(_ text: String = "") -> EditorText {
        let e = EditorText()
        e.keys("A title\n")
        e.keys(text)
        return e
    }

    @Test func titleThenBody() {
        let e = EditorText()
        #expect(e.storage.string == "\n\n")
        e.keys("Hello there\nFirst words.\nMore.")
        e.check()
        #expect(e.document == PostDocument(title: "Hello there", blocks: [.paragraph(Paragraph(.body, "First words.")), .paragraph(Paragraph(.body, "More."))]))
        // Back up into the title, as in any text.
        e.caret(after: "there\n")
        e.backspace()
        e.check()
        #expect(e.document.title == "Hello thereFirst words.")
    }

    @Test(arguments: [
        ("# ", "## x\n"), ("## ", "## x\n"), ("### ", "### x\n"), ("- ", "- x\n"), ("* ", "- x\n"), ("1. ", "1. x\n"), ("> ", "> x\n"),
        ("```swift\n", "```swift\nx\n```\n"), ("``` ", "```\nx\n```\n"), ("---\n", "---\n\nx\n"), ("<!--more-->\n", "<!--more-->\n\nx\n"),
    ])
    func blockShortcuts(typed: String, written: String) {
        let e = body()
        e.keys(typed + "x")
        e.check()
        #expect(e.markdown == written)
    }

    @Test func undoOfAShortcutBringsBackWhatWasTyped() {
        let e = body("- ")
        #expect(e.mark(at: e.selection.location).text == .bullet(level: 0))
        e.undo()
        #expect(e.storage.string == "A title\n- \n")
        #expect(e.mark(at: e.selection.location) == .body)
        e.keys("five")
        #expect(e.markdown == "\\- five\n")
    }

    @Test(arguments: [
        ("a **bold** b", "a **bold** b\n"), ("an *italic* b", "an *italic* b\n"), ("an _italic_ b", "an *italic* b\n"), ("some `code` b", "some `code` b\n"),
        ("a [link](example.com) b", "a [link](https://example.com) b\n"), ("2 * 3 * 4", "2 \\* 3 \\* 4\n"), ("snake_case_name", "snake_case_name\n"), ("`a * b * c`", "`a * b * c`\n"),
        ("see https://example.com/a_b. Then", "see <https://example.com/a_b>. Then\n"),
    ])
    func inlineShortcuts(typed: String, written: String) {
        let e = body(typed)
        e.check()
        #expect(e.markdown == written)
    }

    @Test func returnsInLists() {
        let e = body("- one\ntwo\n")
        e.indent(by: 1)
        e.keys("inside\n\nthree\n\nafter")
        e.check()
        #expect(e.markdown == "- one\n- two\n  - inside\n- three\n\nafter\n")
    }

    @Test func numbersAndIndents() {
        let e = body("1. one\ntwo\n")
        #expect(e.number(at: e.selection.location) == 3)
        #expect(e.canIndent(by: 1))
        e.indent(by: 1)
        #expect(!e.canIndent(by: 1))
        #expect(e.number(at: e.selection.location) == 1)
        e.indent(by: -1)
        #expect(e.number(at: e.selection.location) == 3)
    }

    @Test func backspaceUndoesABlockBeforeItJoins() {
        let e = body("words\n## head")
        e.select(NSRange(location: e.paragraph(at: e.selection.location).location, length: 0))
        e.backspace()
        #expect(e.markdown == "words\n\nhead\n")
        e.backspace()
        #expect(e.markdown == "wordshead\n")
        e.check()
        let list = body("- a\n")
        list.indent(by: 1)
        list.backspace()
        #expect(list.mark(at: list.selection.location).text == .bullet(level: 0))
        list.backspace()
        #expect(list.mark(at: list.selection.location) == .body)
    }

    @Test func headingsEndAtReturn() {
        let e = body("## head\nbody")
        #expect(e.markdown == "## head\n\nbody\n")
        e.caret(after: "A title\n")
        e.keys("\n")
        #expect(e.mark(at: e.selection.location).text == .heading)
        #expect(e.document.blocks.first == .paragraph(Paragraph()))
        e.check()
    }

    @Test func codeKeepsWhatIsTyped() {
        let e = body("```js\nif (x) {\n")
        e.indent(by: 1)
        e.keys("a * b * c\n**no**\n")
        e.backspace(2)
        e.keys("}")
        #expect(e.markdown == "```js\nif (x) {\n  a * b * c\n  **no**\n}\n```\n")
        // Out of it with an empty last line.
        e.keys("\n\nafter")
        e.check()
        #expect(e.markdown == "```js\nif (x) {\n  a * b * c\n  **no**\n}\n```\n\nafter\n")
        e.setLanguage("TypeScript", ofCodeAt: e.location(ofText: "if"))
        #expect(e.markdown.hasPrefix("```typescript\n"))
    }

    @Test func leavingAndUndoingCode() {
        let e = body("```js\na\nb")
        e.leaveCode()
        e.keys("after")
        e.check()
        #expect(e.markdown == "```js\na\nb\n```\n\nafter\n")
        e.caret(after: "a\n")
        e.toggleCode()
        e.check()
        #expect(e.markdown == "a\n\nb\n\nafter\n")
    }

    @Test func formatsASelectionAcrossParagraphs() {
        let e = body("one two\nthree four")
        e.select(NSRange(location: e.location(ofText: "two"), length: ("two\nthree" as NSString).length))
        e.toggle(.bold)
        #expect(e.markdown == "one **two**\n\n**three** four\n")
        #expect(e.selectedStyle == .bold)
        e.toggle(.italic)
        #expect(e.selectedStyle == [.bold, .italic])
        e.toggle(.bold)
        #expect(e.markdown == "one *two*\n\n*three* four\n")
        e.toggle(.bullet(level: 0))
        #expect(e.markdown == "- one *two*\n- *three* four\n")
        e.toggle(.bullet(level: 0))
        e.check()
        #expect(e.markdown == "one *two*\n\n*three* four\n")
    }

    @Test func stylesWhatIsTypedNext() {
        let e = body("a ")
        e.toggle(.bold)
        e.keys("bold")
        e.toggle(.bold)
        e.keys(" plain")
        #expect(e.markdown == "a **bold** plain\n")
        // A caret put at the end of bold goes on in bold, but not in code or
        // a link.
        e.caret(after: "bold")
        e.keys("er")
        #expect(e.markdown == "a **bolder** plain\n")
        e.select("plain")
        e.toggle(.code)
        e.caret(after: "plain")
        e.keys("s")
        #expect(e.markdown == "a **bolder** `plain`s\n")
    }

    @Test func theTitleTakesNoFormatting() {
        let e = EditorText()
        e.keys("A title")
        e.select("title")
        e.toggle(.bold)
        e.toggle(.heading)
        e.setLink("https://example.com")
        #expect(e.document == PostDocument(title: "A title"))
        e.keys("**x**")
        #expect(e.document.title == "A **x**")
    }

    @Test func links() {
        let e = body("read the docs now")
        e.select("the docs")
        e.setLink("example.com/docs")
        #expect(e.markdown == "read [the docs](https://example.com/docs) now\n")
        e.caret(after: "the d")
        #expect(e.link(at: e.selection.location)?.address == "https://example.com/docs")
        e.setLink("https://example.com/other", words: "them")
        #expect(e.markdown == "read [them](https://example.com/other) now\n")
        e.caret(after: "the")
        e.setLink("")
        #expect(e.markdown == "read them now\n")
        e.select("them")
        e.paste(text: "https://example.com/pasted\n")
        #expect(e.markdown == "read [them](https://example.com/pasted) now\n")
        e.keys(" and ")
        e.setLink("https://example.com")
        #expect(e.markdown.contains("and <https://example.com>"))
    }

    @Test func objectsHaveLinesOfTheirOwn() {
        let e = body("above\nbelow")
        e.caret(after: "abo")
        e.insert(.divider)
        e.check()
        #expect(e.markdown == "above\n\n---\n\nbelow\n")
        #expect(e.selection.location == e.location(ofText: "below"))
        e.insert(.divider)
        #expect(e.markdown == "above\n\n---\n\n---\n\nbelow\n")
        // Typing beside one makes a line.
        e.select(NSRange(location: e.location(ofText: "\u{FFFC}") + 1, length: 0))
        e.keys("between")
        e.check()
        #expect(e.markdown == "above\n\n---\n\nbetween\n\n---\n\nbelow\n")
        e.select(NSRange(location: e.location(ofText: "\u{FFFC}"), length: 0))
        e.keys("before")
        #expect(e.markdown == "above\n\nbefore\n\n---\n\nbetween\n\n---\n\nbelow\n")
        // Backspace after one selects it first.
        e.select(NSRange(location: e.location(ofText: "below"), length: 0))
        e.backspace()
        #expect(e.selection.length == 1)
        #expect(e.markdown.contains("between\n\n---"))
        e.backspace()
        e.check()
        #expect(e.markdown == "above\n\nbefore\n\n---\n\nbetween\n\nbelow\n")
        e.undo()
        #expect(e.markdown == "above\n\nbefore\n\n---\n\nbetween\n\n---\n\nbelow\n")
    }

    @Test func anObjectInAnEmptyPost() {
        let e = EditorText()
        e.insert(.media(MediaBlock(kind: .image, path: "/media/images/a/1.jpg")))
        e.check()
        #expect(e.markdown == "![](/media/images/a/1.jpg)\n")
        e.keys("Under it")
        #expect(e.markdown == "![](/media/images/a/1.jpg)\n\nUnder it\n")
        // Everything deleted, title and all.
        e.select(NSRange(location: 0, length: e.storage.length))
        e.backspace()
        e.check()
        #expect(e.document.isEmpty)
    }

    @Test func deletingTheTitlesLineAboveAPhotoKeepsATitle() {
        let e = EditorText(document: PostDocument(title: "T", blocks: [.divider, .paragraph(Paragraph(.body, "x"))]))
        e.key("", replacing: NSRange(location: 0, length: 2))
        e.check()
        #expect(e.document == PostDocument(title: "", blocks: [.divider, .paragraph(Paragraph(.body, "x"))]))
    }

    @Test func oneSummaryBreakThatMoves() {
        let e = body("one\ntwo\nthree")
        e.caret(after: "one")
        e.insert(.summaryBreak)
        #expect(e.markdown == "one\n\n<!--more-->\n\ntwo\n\nthree\n")
        e.caret(after: "two")
        e.insert(.summaryBreak)
        e.check()
        #expect(e.markdown == "one\n\ntwo\n\n<!--more-->\n\nthree\n")
        let id = e.summaryBreak!
        e.move(id, by: -1)
        #expect(e.markdown == "one\n\n<!--more-->\n\ntwo\n\nthree\n")
        e.move(id, by: -1)
        e.move(id, by: -1)
        #expect(e.markdown == "<!--more-->\n\none\n\ntwo\n\nthree\n")
        #expect(e.document.title == "A title")
        for _ in 0..<5 { e.move(id, by: 1); e.check() }
        #expect(e.markdown == "one\n\ntwo\n\nthree\n\n<!--more-->\n")
        e.undo()
        #expect(e.markdown == "one\n\ntwo\n\n<!--more-->\n\nthree\n")
    }

    @Test func movesPastAWholeCodeBlock() {
        let e = EditorText(document: PostDocument(title: "T", blocks: [.divider, .code(CodeBlock(text: "a\nb\nc")), .paragraph(Paragraph(.body, "x"))]))
        e.move(e.objects.keys.first!, by: 1)
        #expect(e.markdown == "```\na\nb\nc\n```\n\n---\n\nx\n")
    }

    @Test func widgetSettingsAndCaptionsUndo() {
        let e = body()
        let id = e.insert(.widget(WidgetBlock(helloDefinition)))
        e.update(id) { if case .widget(var w) = $0 { w.values["count"] = .number(9); $0 = .widget(w) } }
        #expect(e.markdown.contains("count: 9"))
        // What the app learns by itself is not undone.
        e.update(id, change: nil) { if case .widget(var w) = $0 { w.height = 300; $0 = .widget(w) } }
        e.undo()
        #expect(e.markdown.contains("count: 5"))
        e.redo()
        #expect(e.markdown.contains("count: 9"))
        let photo = e.insert(.media(MediaBlock(kind: .image, path: "/media/images/a/1.jpg")))
        for caption in ["A", "A b", "A be", "A bench"] {
            e.update(photo, change: .object(photo)) { if case .media(var m) = $0 { m.caption = caption; $0 = .media(m) } }
        }
        #expect(e.markdown.contains("![A bench]"))
        e.undo()
        #expect(e.markdown.contains("![]"))
    }

    @Test func pastesText() {
        let e = body("start end")
        e.caret(after: "start ")
        e.paste(text: "middle ")
        #expect(e.markdown == "start middle end\n")
        e.paste(text: "one\r\n\r\n  two\nthree ")
        e.check()
        #expect(e.markdown == "start middle one\n\ntwo\n\nthree\n\nend\n")
        let code = body("```\n")
        code.paste(text: "a\n\n    b\n")
        code.check()
        #expect(code.document.blocks == [.code(CodeBlock(text: "a\n\n    b\n"))])
    }

    @Test func pastesBlocks() {
        let blocks: [Block] = [.paragraph(Paragraph(.heading, "H")), .paragraph(Paragraph(.body, [Span("b", .bold)])), .divider, .code(CodeBlock(text: "x\ny"))]
        let empty = body()
        empty.paste(blocks)
        empty.check()
        #expect(empty.document.blocks == blocks)
        let middle = body("beforeafter")
        middle.caret(after: "before")
        middle.paste(blocks)
        middle.check()
        #expect(middle.markdown == "beforeH\n\n**b**\n\n---\n\n```\nx\ny\n```\n\nafter\n")
        let title = EditorText()
        title.paste(blocks)
        title.check()
        #expect(title.document.title == "H")
        #expect(title.document.blocks == Array(blocks.dropFirst()))
        let object = body()
        object.paste([.divider])
        object.check()
        #expect(object.document.blocks == [.divider])
    }

    @Test func copiesWhatIsSelected() {
        let e = EditorText(document: PostDocument(title: "The title", blocks: [
            .paragraph(Paragraph(.body, [Span("plain "), Span("bold", .bold)])), .widget(WidgetBlock(helloDefinition)), .paragraph(Paragraph(.bullet(level: 0), "item")),
        ]))
        e.select(NSRange(location: 0, length: e.end))
        #expect(e.copied() == [.paragraph(Paragraph(.body, "The title"))] + e.document.blocks)
        e.select(NSRange(location: e.location(ofText: "ain"), length: 6))
        #expect(e.copied() == [.paragraph(Paragraph(.body, [Span("ain "), Span("bo", .bold)]))])
    }

    @Test func undoGoesAllTheWayBackAndForward() {
        let e = EditorText()
        let start = e.document
        e.keys("T\nwords **bold** and\n- a\nb\n\n")
        e.insert(.divider)
        e.keys("end")
        let done = e.document
        while e.canUndo { e.undo(); e.check() }
        #expect(e.document == start)
        while e.canRedo { e.redo(); e.check() }
        #expect(e.document == done)
        // A change after undoing drops what could be redone.
        e.undo()
        e.keys("!")
        #expect(!e.canRedo)
    }

    @Test func reopensAsItWasLeft() {
        var rng = Seeded(7)
        for _ in 0..<300 {
            // Neighbouring runs of code are one block once typed; and an
            // empty last line is not kept.
            let document = PostDocument(title: "T", blocks: randomBlocks(&rng))
            #expect(EditorText(document: document).document == document)
        }
    }

    /// Anything, in any order, leaves the text in order and can be undone.
    @Test func survivesAnything() {
        let seeds = Int(ProcessInfo.processInfo.environment["SEEDS"] ?? "") ?? 40
        for seed in 0..<seeds {
            var rng = Seeded(UInt64(seed))
            let e = EditorText(document: PostDocument(title: "Title", blocks: randomBlocks(&rng) + [.divider]))
            let start = e.document
            var steps: [String] = []
            for _ in 0..<60 {
                let location = Int.random(in: 0...e.storage.length, using: &rng)
                let length = Int.random(in: 0..<4, using: &rng) == 0 ? Int.random(in: 0...12, using: &rng) : 0
                if Int.random(in: 0..<3, using: &rng) == 0 { e.select(NSRange(location: location, length: length)); steps.append("select \(location) \(length)") }
                let roll = Int.random(in: 0..<16, using: &rng)
                steps.append("\(roll)")
                switch roll {
                case 0...3: e.keys(["a", "- ", "## ", "**b**", "`c`", "```\n", "> ", "1. ", "https://a.co x", "word "].randomElement(using: &rng)!)
                case 4, 5: e.keys("\n")
                case 6, 7: e.backspace(Int.random(in: 1...3, using: &rng))
                case 8: e.toggle([InlineStyle.bold, .italic, .code].randomElement(using: &rng)!)
                case 9: e.toggle([ParagraphKind.heading, .quote, .bullet(level: 0), .numbered(level: 0)].randomElement(using: &rng)!)
                case 10: e.toggleCode()
                case 11: e.insert([EditorObject.divider, .summaryBreak].randomElement(using: &rng)!)
                case 12: e.indent(by: Bool.random(using: &rng) ? 1 : -1)
                case 13: e.paste(randomBlocks(&rng))
                case 14: if let id = e.objects.keys.sorted(by: { $0.uuidString < $1.uuidString }).first { e.move(id, by: Bool.random(using: &rng) ? 1 : -1) }
                default: Bool.random(using: &rng) ? e.undo() : e.paste(text: "p\n\nq")
                }
                e.check("seed \(seed): \(steps.suffix(6))")
                let markdown = e.markdown
                #expect(MarkdownReader.read(markdown) != nil, "seed \(seed): \(markdown)")
            }
            while e.canUndo { e.undo() }
            #expect(e.document == start, "seed \(seed)")
        }
    }
}

@MainActor
extension EditorText {
    func location(ofText words: String) -> Int { (storage.string as NSString).range(of: words).location }
}

@MainActor
@Suite struct SpeedTests {
    /// A key in a very long post (about 12,000 words) is answered well
    /// within a frame's time, in a debug build.
    @Test func typingInALongPost() {
        let words = String(repeating: "some words of a sentence that goes on, ", count: 5)
        let blocks: [Block] = (0..<300).flatMap { n -> [Block] in
            [.paragraph(Paragraph(.body, [Span("\(n) " + words), Span("bold", .bold), Span(words)])), n % 10 == 0 ? .divider : .paragraph(Paragraph(.bullet(level: 0), "an item"))]
        }
        let e = EditorText(document: PostDocument(title: "Long", blocks: blocks))
        var documents = 0
        e.changed = { documents += e.document.blocks.count > 0 ? 1 : 0 }
        e.select(NSRange(location: e.end / 2, length: 0))
        let clock = ContinuousClock()
        let typing = clock.measure { for _ in 0..<50 { e.keys("a") } } / 50
        let walking = clock.measure { for _ in 0..<50 { e.eachParagraph { _, _ in } } } / 50
        // The first writes it all; after that, what a key changed.
        let first = clock.measure { _ = e.markdown }
        let writing = clock.measure { for _ in 0..<20 { e.keys("b"); _ = e.markdown } } / 20
        print("a key \(typing), a walk \(walking), the markdown \(first) then \(writing)")
        #expect(writing < .milliseconds(80))
        #expect(documents == 70)
        #expect(typing < .milliseconds(60))
    }
}
