import Foundation
import Testing
@testable import SchierKit

@Suite struct MarkdownTests {
    static let contract = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/contract.json")

    /// The hand-written cases, and some made at random.
    static func cases(random count: Int) -> [ContractCase] {
        var rng = Seeded(2026)
        return contractCases + (0..<count).map { ContractCase("random \($0)", randomBlocks(&rng)) }
    }

    @Test func contract() throws {
        let cases = Self.cases(random: 60)
        if ProcessInfo.processInfo.environment["UPDATE_CONTRACT"] != nil {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
            try encoder.encode(cases).write(to: Self.contract)
        }
        let kept = try JSONDecoder().decode([ContractCase].self, from: Data(contentsOf: Self.contract))
        for (now, before) in zip(cases, kept) { #expect(now == before, "\(now.name)") }
        #expect(cases.count == kept.count)
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FUZZ_OUT"] != nil))
    func fuzz() throws {
        let env = ProcessInfo.processInfo.environment
        try JSONEncoder().encode(Self.cases(random: Int(env["FUZZ"] ?? "") ?? 2000)).write(to: URL(filePath: env["FUZZ_OUT"]!))
    }

    /// Opening what the app wrote gives back a document that writes the
    /// same, whatever was in it.
    @Test func reopensEverythingItWrites() {
        for c in Self.cases(random: 1500) {
            let read = MarkdownReader.read(c.markdown, definitions: [helloDefinition])
            #expect(read != nil, "\(c.name):\n\(c.markdown)")
            if let read { #expect(MarkdownWriter().write(read) == c.markdown, "\(c.name)") }
        }
    }

    @Test func reopensExactly() {
        let blocks: [Block] = [
            .paragraph(Paragraph(.body, [Span("Some "), Span("bold", .bold), Span(" and "), Span("both", [.bold, .italic]), Span(", "), Span("a link", link: "https://example.com")])),
            .summaryBreak,
            .paragraph(Paragraph(.heading, "A section")),
            .paragraph(Paragraph(.numbered(level: 0), "one")),
            .paragraph(Paragraph(.bullet(level: 1), "inside")),
            .paragraph(Paragraph(.quote, "said\u{2028}twice")),
            .code(CodeBlock(language: "js", text: "a()\n\n  b()  ")),
            .media(MediaBlock(kind: .video, path: "/media/video/1-a.mp4", caption: "It [turns]", loops: true)),
            .widget(WidgetBlock(helloDefinition, values: helloDefinition.defaults.merging(["count": .number(7)]) { $1 })),
            .divider,
        ]
        let document = PostDocument(title: "Title", blocks: blocks)
        #expect(MarkdownReader.read(MarkdownWriter().write(document), title: "Title", definitions: [helloDefinition]) == document)
    }

    /// Anything the app would change by saving it is the web editor's.
    @Test(arguments: [
        "<div>html</div>\n", "* star bullets\n", "Setext\n===\n", "# A first-level heading\n", "one\nsoft wrapped\n", "a  b\n\n\n\nextra blank lines\n",
        "```gallery\n![a](/media/images/a/1.jpg)\n```\n", "| a |\n|---|\n", "note[^1]\n\n[^1]: here\n", "![a](https://elsewhere.example/x.png)\n", "__bold__\n",
        "```widget hello@dev\n```\n", "```widget\n```\n", "text ![inline](/media/images/a/1.jpg)\n", "- a\n\n- loose\n", "\\\"odd\\\" escapes\n", "windows\r\n", "a\ttab at the end\t\n",
    ])
    func refusesWhatItWouldChange(markdown: String) {
        #expect(MarkdownReader.read(markdown) == nil)
    }

    @Test func opensSimpleDraftsFromTheWeb() throws {
        let markdown = "Started at my desk.\n\n## Next\n\n- One\n- Two\n"
        let document = try #require(MarkdownReader.read(markdown, title: "A draft"))
        #expect(document.blocks.count == 4)
        #expect(MarkdownWriter().write(document) == markdown)
        #expect(MarkdownReader.read("No newline at the end") != nil)
        #expect(MarkdownReader.read("")?.blocks == [])
    }

    @Test func leavesOutMediaTheSiteDoesNotHave() {
        let id = UUID()
        let blocks: [Block] = [.paragraph(Paragraph(.body, "a")), .media(MediaBlock(kind: .image, asset: id)), .paragraph(Paragraph(.body, "b"))]
        #expect(MarkdownWriter(path: { _ in nil }).write(blocks) == "a\n\nb\n")
        #expect(MarkdownWriter(path: { $0.asset == id ? "/media/images/a/1.jpg" : nil }).write(blocks) == "a\n\n![](/media/images/a/1.jpg)\n\nb\n")
    }

    @Test func onlyTheFirstSummaryBreakIsWritten() {
        #expect(MarkdownWriter().write([.summaryBreak, .paragraph(Paragraph(.body, "a")), .summaryBreak]) == "<!--more-->\n\na\n")
    }

    @Test func linkAddresses() {
        #expect(Link.clean("example.com/a") == "https://example.com/a")
        #expect(Link.clean(" https://example.com ") == "https://example.com")
        #expect(Link.clean("greg@example.com") == "mailto:greg@example.com")
        #expect(Link.clean("localhost:3000") == nil)
        #expect(Link.clean("example.com:8080/x") == "https://example.com:8080/x")
        #expect(Link.clean("/blog/x") == "/blog/x")
        #expect(Link.clean("javascript:alert(1)") == nil)
        #expect(Link.clean("just words") == nil)
        #expect(Link.clean("1.5") == nil)
        #expect(Link.address(startingIn: "https://example.com/a(b)).") == "https://example.com/a(b)")
    }
}

@Suite struct WidgetTests {
    /// Every kind of setting, a unit and a fractional step.
    static let dial = WidgetDefinition(name: "dial", version: 1, title: "Dial", summary: "", props: [
        PropSpec(key: "label", label: "Label", type: .string, default: .string("Heat")),
        PropSpec(key: "speed", label: "Speed", type: .number, default: .number(1.5), min: 0.5, max: 10, step: 0.5, unit: "×"),
        PropSpec(key: "snap", label: "Snap", type: .boolean, default: .bool(false)),
        PropSpec(key: "scale", label: "Scale", type: .enum, default: .string("linear"), options: [.init(value: "linear", label: "Linear"), .init(value: "log", label: "Logarithmic")]),
    ])

    @Test func writesTheSitesFence() {
        // As fenceText in src/lib/widgets.ts writes hello's defaults.
        #expect(WidgetBlock(helloDefinition).fence == "```widget hello@1\ncount: 5\nshape: bars\nanimate: true\ncaption: Click a shape to pick it.\n```")
        var block = WidgetBlock(Self.dial)
        block.values["speed"] = .number(2)
        block.values["label"] = .string(" two\nlines ")
        #expect(block.fence == "```widget dial@1\nlabel: two lines\nspeed: 2\nsnap: false\nscale: linear\n```")
    }

    @Test func badValuesFallBackToTheDefault() {
        var block = WidgetBlock(Self.dial)
        block.values = ["speed": .number(99), "scale": .string("cubic"), "snap": .string("yes"), "gone": .number(1)]
        #expect(block.props == Self.dial.defaults)
        #expect(Self.dial.props[1].read("11") == nil)
        #expect(Self.dial.props[1].read("0.5") == .number(0.5))
        #expect(Self.dial.props[2].read("TRUE") == .bool(true))
    }

    @Test func movesToANewVersionOnlyWhenAskedKeepingWhatItCan() {
        var block = WidgetBlock(Self.dial)
        block.values["speed"] = .number(8)
        block.values["snap"] = .bool(true)
        var newer = Self.dial
        newer.version = 2
        newer.props[1].max = 4
        newer.props.append(PropSpec(key: "ticks", label: "Ticks", type: .number, default: .number(3), min: 0, max: 9))
        #expect(block.lost(movingTo: newer) == ["Speed"])
        let moved = block.moved(to: newer)
        #expect(moved.pin == "dial@2")
        #expect(moved.props == ["label": .string("Heat"), "speed": .number(1.5), "snap": .bool(true), "scale": .string("linear"), "ticks": .number(3)])
        #expect(block.pin == "dial@1")
    }

    @Test func keepsAVersionItDoesNotKnow() throws {
        let markdown = "```widget dial@4\nlabel: Later\nwhat: is this\n```\n"
        let document = try #require(MarkdownReader.read(markdown, definitions: [Self.dial]))
        #expect(document.widgets.first?.definition == nil)
        #expect(MarkdownWriter().write(document) == markdown)
        // Known, but with a line the app would drop: kept as written too.
        let odd = "```widget dial@1\nspeed: 3\nmystery: 1\n```\n"
        #expect(MarkdownReader.read(odd, definitions: [Self.dial]).map { MarkdownWriter().write($0) } == odd)
    }

    @Test func readsTheCatalogueAsTheSiteSendsIt() throws {
        let json = #"[{"name":"hello","title":"Hello shapes","description":"A row.","versions":[1,2],"latest":2,"props":[{"key":"count","label":"Count","help":"How many.","type":"number","default":5,"min":1,"max":12,"step":1},{"key":"shape","label":"Shape","type":"enum","default":"bars","options":[{"value":"bars","label":"Bars"}]},{"key":"animate","label":"Animate","type":"boolean","default":true},{"key":"caption","label":"Caption","type":"string","default":"1"}],"fence":"x"}]"#
        let entries = try JSONDecoder().decode([CatalogueEntry].self, from: Data(json.utf8))
        #expect(entries[0].definition.defaults == ["count": .number(5), "shape": .string("bars"), "animate": .bool(true), "caption": .string("1")])
        #expect(entries[0].definition.version == 2)
    }
}
