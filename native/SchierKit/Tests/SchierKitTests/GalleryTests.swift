import Foundation
import Testing
@testable import SchierKit

/// A photo the site keeps, and its line in a gallery.
private func photo(_ n: Int, _ caption: String = "") -> MediaBlock { MediaBlock(kind: .image, path: "/media/images/a/\(n).jpg", caption: caption) }

// A gallery is a photo with more photos: written as the site's fence, read
// back from it, and a plain photo again when one is left.
@Suite struct GalleryMarkdownTests {
    @Test func writesTheSitesFence() {
        #expect(MarkdownWriter().write([.gallery([photo(1, "The rows [in] clamps"), photo(2)])]) == "```gallery\n![The rows \\[in\\] clamps](/media/images/a/1.jpg)\n![](/media/images/a/2.jpg)\n```\n")
        // One by itself is an image, as ever.
        #expect(MarkdownWriter().write([.media(photo(1, "A bench"))]) == "![A bench](/media/images/a/1.jpg)\n")
    }

    /// Byte for byte what the web editor's card writes (galleryFence in
    /// src/lib/gallery.ts), captions included, and back again unchanged.
    @Test(arguments: [
        "```gallery\n![One](/media/images/a/1.jpg)\n![Two](/media/images/a/2.jpg)\n```\n",
        "Before.\n\n```gallery\n![](/media/images/a/1.jpg)\n![](/media/images/a/2.jpg)\n![](/media/images/a/3.jpg)\n```\n\nAfter.\n",
        // A gallery's captions are not Markdown, so nothing else is escaped.
        "```gallery\n![It's *very* flat_ & 3 < 4, `ok` ~~no~~ &amp; \\[x\\] \\\\ #1!](/media/images/a/1.jpg)\n![Füße 👍🏽 \"said\" (so)](/media/images/a/2.jpg)\n```\n",
        "```gallery\n![ spaces kept ](/media/images/a/1.jpg)\n![b](/media/images/a/2.jpg)\n```\n",
        // Videos among them, and one the site has alone in a fence.
        "```gallery\n![One](/media/images/a/1.jpg)\n![Sawing](/media/video/1-ab.mp4)\n![](/media/video/2-cd.mp4 \"loop\")\n```\n",
        "```gallery\n![Alone](/media/images/a/1.jpg)\n```\n",
        "```gallery\n![Same](/media/images/a/1.jpg)\n![Same](/media/images/a/1.jpg)\n```\n\n```gallery\n![](/media/images/a/2.jpg)\n![](/media/images/a/3.jpg)\n```\n",
    ])
    func keepsTheWebsGalleriesExactly(markdown: String) throws {
        let document = try #require(MarkdownReader.read(markdown))
        #expect(MarkdownWriter().write(document) == markdown)
        #expect(document.blocks.contains { if case .gallery = $0 { true } else { false } })
    }

    /// Anything in one the app would lose or rewrite leaves the post to the
    /// web.
    @Test(arguments: [
        "```gallery\n```\n", "```gallery\n\n```\n", "```gallery\n![a](/media/images/a/1.jpg)\n\n![b](/media/images/a/2.jpg)\n```\n", "```gallery\n![a](/media/images/a/1.jpg)\nA note to myself\n```\n",
        "```gallery\n![a](https://elsewhere.example/x.png)\n![b](/media/images/a/2.jpg)\n```\n", "```gallery\n![a](/media/images/a/1.jpg \"A title\")\n![b](/media/images/a/2.jpg)\n```\n",
        "```gallery\n  ![a](/media/images/a/1.jpg)\n![b](/media/images/a/2.jpg)\n```\n", "~~~gallery\n![a](/media/images/a/1.jpg)\n~~~\n", "````gallery\n![a](/media/images/a/1.jpg)\n````\n",
        "```gallery wide\n![a](/media/images/a/1.jpg)\n```\n", "```gallery \n![a](/media/images/a/1.jpg)\n```\n", "```gallery\n![a \\* b](/media/images/a/1.jpg)\n```\n", "```gallery\n![a](/media/images/a/1.jpg)\n",
        "```gallery\n![a](/media/images/a/1.jpg) ![b](/media/images/a/2.jpg)\n```\n", "```gallery\n![a](/media/images/a/1.jpg)\n![b](/media/images/a/2.jpg)\n```\n<div>html</div>\n",
    ])
    func leavesTheRestToTheWeb(markdown: String) {
        #expect(MarkdownReader.read(markdown) == nil)
    }

    @Test func aCaptionKeepsWhatItSaysEitherWay() throws {
        let caption = "A *star*, [brackets], a \\ and `ticks` &amp; <b>"
        let gallery = MarkdownWriter().write([.gallery([photo(1, caption), photo(2)])])
        #expect(MarkdownReader.read(gallery)?.media.map(\.caption) == [caption, ""])
        let single = MarkdownWriter().write([.media(photo(1, caption))])
        #expect(MarkdownReader.read(single)?.media.map(\.caption) == [caption])
    }

    /// While some are not on the site yet, it has the ones that are.
    @Test func leavesOutPhotosTheSiteDoesNotHave() {
        let all = (1...3).map { _ in MediaBlock(kind: .image, asset: UUID(), caption: "c") }
        func written(_ there: Int...) -> String { MarkdownWriter { m in all.firstIndex(of: m).flatMap { there.contains($0) ? "/media/images/a/\($0).jpg" : nil } }.write([.gallery(all)]) }
        #expect(written() == "")
        #expect(written(1) == "![c](/media/images/a/1.jpg)\n")
        #expect(written(0, 2) == "```gallery\n![c](/media/images/a/0.jpg)\n![c](/media/images/a/2.jpg)\n```\n")
    }

    @Test func reopensAnyGallery() {
        var rng = Seeded(31)
        let bits = ["a", " ", "two words", "*", "_", "`", "[", "]", "(", ")", "<b>", "&amp;", "\\", "!", "![", "](", "```", "é", "日", "👍", "\"", "#"]
        for _ in 0..<500 {
            let items = (0..<Int.random(in: 1...5, using: &rng)).map { photo($0, (0..<Int.random(in: 0...6, using: &rng)).map { _ in bits.randomElement(using: &rng)! }.joined()) }
            let markdown = MarkdownWriter().write([.gallery(items)])
            #expect(MarkdownReader.read(markdown)?.blocks == [.gallery(items)], "\(markdown)")
        }
    }

    /// What was kept on a device before there were galleries opens as it
    /// was, and a post without one is still kept the same way.
    @Test func aPhotoIsKeptAsItAlwaysWas() throws {
        let old = #"[{"media":{"_0":{"caption":"A bench","kind":"image","loops":false,"path":"\/media\/images\/a\/1.jpg"}}}]"#
        #expect(try JSONDecoder().decode([Block].self, from: Data(old.utf8)) == [.media(photo(1, "A bench"))])
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        #expect(String(decoding: try encoder.encode([Block.media(photo(1, "A bench"))]), as: UTF8.self) == old)
        let gallery = PostDocument(title: "G", blocks: [.gallery([photo(1, "One"), photo(2)])])
        #expect(try JSONDecoder().decode(PostDocument.self, from: JSONEncoder().encode(gallery)) == gallery)
    }
}

@MainActor
@Suite struct GalleryEditingTests {
    private func editor(_ blocks: [Block]) -> EditorText { EditorText(document: PostDocument(title: "T", blocks: blocks)) }
    private func object(_ e: EditorText) -> UUID { e.objects.first { !$0.value.items.isEmpty && e.location(of: $0.key) != nil }!.key }

    @Test func photosChosenTogetherAreOneGallery() {
        let e = EditorText()
        e.keys("T\nabove\nbelow")
        e.caret(after: "above")
        e.insert([photo(3, ""), photo(1, ""), photo(2, "")])
        e.check()
        #expect(e.document.blocks[1] == .gallery([photo(3), photo(1), photo(2)]), "in the order they were chosen")
        #expect(e.selection.location == e.location(ofText: "below"), "and writing goes on after it")
        // All of it is undone at once.
        e.undo()
        #expect(e.markdown == "above\n\nbelow\n")
        e.insert([photo(1)])
        #expect(e.document.blocks[1] == .media(photo(1)))
        e.insert([MediaBlock]())
        #expect(e.document.blocks.count == 3)
    }

    @Test func aVideoChosenWithPhotosStandsAlone() {
        let video = MediaBlock(kind: .video, path: "/media/video/1-a.mp4")
        #expect(EditorText.grouped([photo(1), photo(2), video, photo(3)]) == [.gallery([photo(1), photo(2)]), .media(video), .media(photo(3))])
        let e = EditorText()
        e.insert([photo(1), video])
        e.check()
        #expect(e.document.blocks == [.media(photo(1)), .media(video)])
        e.undo()
        #expect(e.document.isEmpty)
    }

    @Test func aPhotoBecomesAGalleryAndIsAPhotoAgain() {
        let e = editor([.paragraph(Paragraph(.body, "words")), .media(photo(1, "First"))])
        e.caret(after: "wor")
        let id = object(e), caret = e.selection
        e.setItems([photo(1, "First"), photo(2, "Second"), photo(3, "Third")], of: id)
        #expect(e.markdown == "words\n\n```gallery\n![First](/media/images/a/1.jpg)\n![Second](/media/images/a/2.jpg)\n![Third](/media/images/a/3.jpg)\n```\n")
        e.setItems([photo(3, "Third"), photo(1, "First")], of: id)
        e.setItems([photo(3, "Third")], of: id)
        e.check()
        #expect(e.markdown == "words\n\n![Third](/media/images/a/3.jpg)\n", "what is left keeps its caption")
        #expect(e.selection == caret && e.location(of: id) != nil, "the same object, and the caret where it was")
        for count in [2, 3, 1] { e.undo(); #expect(e.document.media.count == count) }
        for count in [3, 2, 1] { e.redo(); #expect(e.document.media.count == count) }
        // With none it goes, and can be had back.
        e.setItems([], of: id)
        e.check()
        #expect(e.markdown == "words\n")
        e.setItems([photo(1)], of: id)
        #expect(e.markdown == "words\n", "what is gone is not changed")
        e.undo()
        #expect(e.markdown == "words\n\n![Third](/media/images/a/3.jpg)\n")
    }

    /// A fence the site has with one photo in it is not rewritten by being
    /// opened, or captioned.
    @Test func aGalleryOfOneFromTheWebStaysOne() {
        let e = editor([.gallery([photo(1, "Alone")])])
        let id = object(e)
        e.setItems([photo(1, "Still alone")], of: id)
        #expect(e.markdown == "```gallery\n![Still alone](/media/images/a/1.jpg)\n```\n")
        e.setItems([photo(1), photo(2)], of: id)
        e.setItems([photo(2)], of: id)
        #expect(e.markdown == "![](/media/images/a/2.jpg)\n")
    }

    @Test func eachCaptionIsUndoneByItself() {
        let e = editor([.gallery([photo(1), photo(2)])])
        let id = object(e)
        for words in ["O", "On", "One"] { e.setItems([photo(1, words), photo(2)], of: id, change: .caption(id, 0)) }
        for words in ["T", "Tw", "Two"] { e.setItems([photo(1, "One"), photo(2, words)], of: id, change: .caption(id, 1)) }
        e.undo()
        #expect(e.document.media.map(\.caption) == ["One", ""])
        e.undo()
        #expect(e.document.media.map(\.caption) == ["", ""])
    }

    @Test func copiesMovesAndDeletesWhole() {
        let gallery = Block.gallery([photo(1, "One"), photo(2)])
        let e = editor([gallery, .paragraph(Paragraph(.body, "below"))])
        e.move(object(e), by: 1)
        #expect(e.document.blocks == [.paragraph(Paragraph(.body, "below")), gallery])
        e.select(NSRange(location: e.location(ofText: "\u{FFFC}"), length: 1))
        #expect(e.copied() == [gallery])
        e.select(NSRange(location: e.end, length: 0))
        e.paste([gallery])
        e.check()
        #expect(e.document.media.count == 4)
        #expect(e.document.plainText == "below\nOne\nOne")
    }

    /// Any run of edits leaves the text in order, reads back, and undoes.
    @Test func survivesAnything() {
        for seed in 0..<40 {
            var rng = Seeded(UInt64(seed) + 900)
            let e = editor(randomBlocks(&rng) + [.gallery([photo(1, "a"), photo(2, "b"), photo(3)])])
            let start = e.document
            for step in 0..<50 {
                let live = e.objects.keys.filter { !e.objects[$0]!.items.isEmpty && e.location(of: $0) != nil }.sorted { e.location(of: $0)! < e.location(of: $1)! }
                var items = live.first.map { e.objects[$0]!.items } ?? []
                switch Int.random(in: 0..<9, using: &rng) {
                case 0: e.insert((0..<Int.random(in: 1...4, using: &rng)).map { photo($0 + 10) })
                case 1: items.append(photo(step + 20, "new")); if let id = live.first { e.setItems(items, of: id) }
                case 2, 3: items.removeFirst(min(1, items.count)); if let id = live.first { e.setItems(items, of: id) }
                case 4: items.reverse(); if let id = live.first { e.setItems(items, of: id) }
                case 5: if let id = live.last { e.move(id, by: Bool.random(using: &rng) ? 1 : -1) }
                case 6: e.select(NSRange(location: Int.random(in: 0...e.end, using: &rng), length: Int.random(in: 0...2, using: &rng)))
                case 7: e.backspace()
                default: Bool.random(using: &rng) ? e.undo() : e.keys("x")
                }
                e.check("seed \(seed)")
                #expect(MarkdownReader.read(e.markdown)?.media == e.document.media, "seed \(seed): \(e.markdown)")
            }
            while e.canUndo { e.undo() }
            #expect(e.document == start, "seed \(seed)")
        }
    }
}

// Galleries on their way to the site, and back.
extension LibraryTests {
    private func gallery(_ library: Library, _ captions: String...) throws -> (id: UUID, assets: [MediaAsset]) {
        let id = library.newPost()
        let assets = try captions.map { _ in try library.add(try photo(), to: id) }
        library.edit(id) { $0.document = PostDocument(title: "G", blocks: [.gallery(zip(assets, captions).map { MediaBlock(kind: .image, asset: $0.id, caption: $1) })]) }
        return (id, assets)
    }

    @Test func aGalleryIsKeptOfflineAndSavedInOrder() async throws {
        let offline = try library(signedIn: false)
        let (id, assets) = try gallery(offline, "One", "Two", "Three")
        let document = offline.records[id]!.document
        offline.close(id)

        // Quit and opened again, it is all there, files and all.
        let library = try library()
        #expect(library.records[id]?.document == document)
        for asset in assets { #expect(FileManager.default.fileExists(atPath: library.store.url(of: asset, in: id).path)) }
        #expect(library.records[id]?.waiting.map(\.id) == assets.map(\.id))
        try await library.save(id)
        #expect(await site.the("pst_1")?.content == "```gallery\n![One](/media/images/a/1.jpg)\n![Two](/media/images/a/2.jpg)\n![Three](/media/images/a/3.jpg)\n```\n")
        #expect(library.records[id]?.standing == .saved)
        #expect(library.records[id]?.document == document, "here each is still its own file")
        try await library.save(id)
        #expect(await site.said().filter { $0 == "image" }.count == 3, "and none goes up again")
    }

    /// Its preview has them all before then, sends the site nothing but the
    /// words, and leaves nothing behind.
    @Test func aPreviewOfWhatIsOnlyHereIsForOneLook() async throws {
        let library = try library()
        let (id, _) = try gallery(library, "One", "Two")
        let record = library.records[id]!, files = PreviewFiles(store: library.store), post = files.post(record)
        #expect(try await library.rendered(post).components(separatedBy: PreviewFiles.scheme).count == 3)
        #expect(await site.said() == ["preview"])
        #expect(library.records[id] == record && library.store.cached([String: String].self, "page-\(post.id)") == nil)
        // With no connection it says so, rather than show the post without.
        await site.fail("preview", .offline)
        await #expect(throws: SiteError.offline) { try await library.rendered(post) }

        // Once saved it is the site's, kept as any page is.
        try await library.save(id)
        let saved = files.post(library.records[id]!)
        #expect(!saved.content.contains(PreviewFiles.scheme) && saved.content == library.records[id]?.markdown)
        _ = try await library.rendered(saved)
        #expect(library.store.cached([String: String].self, "page-\(post.id)")?["html"]?.contains(PreviewFiles.scheme) == false)
    }

    /// One that will not go up holds up nothing, is told of, and is in its
    /// place once it does.
    @Test func aPhotoThatFailsIsTriedAgainAlone() async throws {
        let library = try library()
        let (id, assets) = try gallery(library, "One", "Two")
        await site.fail("image", .refused("photo.jpg could not be decoded"))
        await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(await site.the("pst_1")?.content == "![Two](/media/images/a/2.jpg)\n")
        #expect(library.records[id]?.standing == .unsaved && library.records[id]?.document.media.count == 2)
        #expect(library.records[id]?.assets[assets[0].id]?.failure != nil)

        // Kept so through a quit, and nothing seen on the site takes its
        // place.
        library.close(id)
        let again = try self.library()
        await again.refresh()
        #expect(again.records[id]?.document.media.map(\.caption) == ["One", "Two"] && again.records[id]?.conflict == nil)
        try await again.save(id)
        #expect(await site.the("pst_1")?.content == "```gallery\n![One](/media/images/a/3.jpg)\n![Two](/media/images/a/2.jpg)\n```\n")
        #expect(await site.said().filter { $0 == "image" }.count == 3)
        #expect(again.records[id]?.standing == .saved)
    }

    @Test func aConnectionLostPartWayGoesOnFromThere() async throws {
        let library = try library()
        let (id, _) = try gallery(library, "One", "Two", "Three")
        await site.pause("update")
        let save = Task { try await library.save(id) }
        await until("uploaded") { await site.isPaused }
        // A photo taken out and the rest put in another order meanwhile.
        library.edit(id) { $0.document.blocks = [.gallery([$0.document.media[2], $0.document.media[0]])] }
        await site.fail("update", .offline)
        await site.resume()
        await #expect(throws: SiteError.self) { try await save.value }
        #expect(library.records[id]?.document.media.map(\.caption) == ["Three", "One"])
        try await library.save(id)
        #expect(await site.the("pst_1")?.content == "```gallery\n![Three](/media/images/a/3.jpg)\n![One](/media/images/a/1.jpg)\n```\n")
        #expect(await site.said().filter { $0 == "image" }.count == 3)
    }

    @Test func aPhotoInTwoPlacesGoesUpOnce() async throws {
        let library = try library()
        let (id, assets) = try gallery(library, "One", "Two")
        library.edit(id) { $0.document.blocks.append(.media(MediaBlock(kind: .image, asset: assets[0].id, caption: "Again"))) }
        #expect(library.records[id]?.waiting.count == 2)
        try await library.save(id)
        #expect(await site.said().filter { $0 == "image" }.count == 2)
        #expect(await site.the("pst_1")?.content.hasSuffix("![Again](/media/images/a/1.jpg)\n") == true)
    }

    /// From the web to the app and back: opened to edit, unchanged until it
    /// is, and taken in again when the web rearranges it.
    @Test func aWebGalleryIsEditedHereAndThere() async throws {
        let web = "Words.\n\n```gallery\n![It's *flat*](/media/images/a/8.jpg)\n![Sawing](/media/video/1-ab.mp4)\n![](/media/images/a/9.jpg)\n```\n"
        await site.put(SitePost(id: "pst_9", slug: "web", title: "Web", content: web))
        let library = try library()
        await library.refresh()
        guard case .editor(let id) = try await library.open(library.remote[0]) else { Issue.record("it is read, not edited"); return }
        #expect(library.records[id]?.isUnsaved == false && library.records[id]?.markdown == web)

        let asset = try library.add(try photo(), to: id)
        library.edit(id) { $0.document.blocks[1] = .gallery($0.document.media + [MediaBlock(kind: .image, asset: asset.id, caption: "From here")]) }
        try await library.save(id)
        let saved = web.replacing("9.jpg)\n", with: "9.jpg)\n![From here](/media/images/a/1.jpg)\n")
        #expect(await site.the("pst_9")?.content == saved)

        // The web moves the last to the front and takes one out; what came
        // from here is still this device's own file.
        let moved = "```gallery\n![From here, moved](/media/images/a/1.jpg)\n![It's *flat*](/media/images/a/8.jpg)\n```\n"
        await site.webEdits("pst_9") { $0.content = moved }
        await library.refresh()
        await until("taken in") { library.records[id]?.markdown == moved }
        #expect(library.records[id]?.document.media.map(\.asset) == [asset.id, nil])
        // Down to one here, it is an image line on the web.
        library.edit(id) { $0.document.blocks = [$0.document.blocks[0].with([$0.document.media[0]])!] }
        try await library.save(id)
        #expect(await site.the("pst_9")?.content == "![From here, moved](/media/images/a/1.jpg)\n")

        // And a version from when there were more comes back whole.
        let revision = try await library.revision("pst_9", 2)
        #expect(library.canEdit(revision))
        try await library.restore(revision, of: "pst_9")
        #expect(library.records[id]?.markdown == saved && library.records[id]?.standing == .saved)
        #expect(library.records[id]?.document.media.last?.asset == asset.id, "with the file that is still here")
    }

    @Test func aPhotoTakenOutIsInTheEarlierCopy() async throws {
        let library = try library(signedIn: false)
        let (id, assets) = try gallery(library, "One", "Two", "Three")
        let full = library.records[id]!.document
        library.edit(id) { $0.document.blocks = [$0.document.blocks[0].with([$0.document.media[1]])!] }
        #expect(library.records[id]?.document.blocks == [.media(MediaBlock(kind: .image, asset: assets[1].id, caption: "Two"))])
        library.close(id)
        let copy = try #require(library.snapshots(id).first)
        #expect(copy.document == full)
        for asset in assets { #expect(FileManager.default.fileExists(atPath: library.store.url(of: asset, in: id).path), "every file is still here") }
        try library.recover(copy, in: id)
        #expect(library.records[id]?.document == full && library.records[id]?.assets.count == 3)
    }
}
