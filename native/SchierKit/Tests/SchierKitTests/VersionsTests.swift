import Foundation
import Testing
@testable import SchierKit

// Earlier copies on this device, and the site's versions.
extension LibraryTests {
    static func long(_ word: String, _ count: Int = 60) -> String { Array(repeating: word, count: count).joined(separator: " ") }

    // MARK: On this device

    @Test func copiesAreTakenNowAndThenWhileWriting() async throws {
        let library = try library(signedIn: false)
        let id = library.newPost()
        for n in 1...20 { library.edit(id) { $0.document = Self.document("T", "Words \(n).") } }
        #expect(library.snapshots(id).isEmpty, "not at every key")
        library.snapshotEvery = 0
        library.edit(id) { $0.document = Self.document("T", "Words 21.") }
        #expect(library.snapshots(id).map(\.document.plainText) == ["Words 20."])
        #expect(library.snapshots(id).first?.reason == .writing)
        library.snapshotEvery = 300
        library.edit(id) { $0.document = Self.document("T", "Words 22.") }
        library.flush()

        // Another sitting begins by keeping what the last one left.
        let again = try self.library(signedIn: false)
        again.edit(id) { $0.document = Self.document("T", "Words 23.") }
        again.edit(id) { $0.document = Self.document("T", "Words 24.") }
        #expect(again.snapshots(id).map(\.document.plainText) == ["Words 22.", "Words 20."])
    }

    @Test func whatIsTakenOutByMistakeCanBeHadBack() async throws {
        let library = try library(signedIn: false)
        let id = library.newPost()
        let asset = try library.add(try photo(), to: id)
        library.edit(id) { $0.document = PostDocument(title: "Long", blocks: [.paragraph(Paragraph(.body, Self.long("word"))), .media(MediaBlock(kind: .image, asset: asset.id, caption: "A bench"))]); $0.details.tags = ["kept"] }
        let full = library.records[id]!.document
        // A word less is only writing.
        library.edit(id) { $0.document.blocks[0] = .paragraph(Paragraph(.body, Self.long("word", 59))) }
        #expect(library.snapshots(id).isEmpty)
        // All of it goes, a stroke at a time, which is one copy of it whole.
        for n in stride(from: 50, through: 0, by: -10) { library.edit(id) { $0.document.blocks[0] = .paragraph(Paragraph(.body, Self.long("word", n))) } }
        library.edit(id) { $0.document = PostDocument() }
        #expect(library.snapshots(id).map(\.document) == [full])
        #expect(library.snapshots(id).first?.reason == .clearing)
        library.close(id)

        // It was never saved and has nothing in it, and is not thrown away.
        let again = try self.library(signedIn: false)
        #expect(again.records[id]?.isBlank == false)
        let copy = try #require(again.snapshots(id).first)
        #expect(FileManager.default.fileExists(atPath: again.store.url(of: copy.assets[asset.id]!, in: id).path), "its photo too")
        try again.recover(copy, in: id)
        #expect(again.records[id]?.document == full && again.records[id]?.details.tags == ["kept"] && again.records[id]?.assets[asset.id] != nil)
        #expect(again.reloads[id] == 1)
        #expect(await site.said().isEmpty)

        // Written again and lost again, there is a copy of that too.
        again.edit(id) { $0.document.blocks.append(.paragraph(Paragraph(.body, Self.long("more")))) }
        again.edit(id) { $0.document = PostDocument(title: "Long") }
        #expect(again.snapshots(id).first?.document.plainText.contains("more more") == true)
    }

    @Test func recoveringKeepsWhatItReplacesAndSavesNothing() async throws {
        let library = try library()
        let id = await shared(library)
        library.snapshotEvery = 0
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        library.edit(id) { $0.document = Self.document("Shared", "Three."); $0.details.unlisted = true }
        #expect(library.snapshots(id).map(\.document.plainText) == ["Two."], "what the site has is not copied")
        try library.recover(library.snapshots(id)[0], in: id)
        #expect(library.records[id]?.document.plainText == "Two." && library.records[id]?.standing == .unsaved)
        #expect(library.snapshots(id).map(\.document.plainText) == ["Three.", "Two."])
        #expect(await site.the("pst_1")?.content == "One.\n")

        // For a published post, who can find it is not a copy's to change.
        library.snapshotEvery = 300
        try await library.publish(id)
        try library.recover(library.snapshots(id)[0], in: id)
        #expect(library.records[id]?.document.plainText == "Three." && library.records[id]?.details.unlisted == false)
        #expect(library.records[id]?.standing == .edited)
        #expect(await site.the("pst_1")?.content == "Two.\n")
    }

    @Test func nothingIsReplacedWhenItCannotBeKeptFirst() async throws {
        let library = try library()
        let id = await conflicted(library)
        library.flush()
        // Nowhere to put a copy.
        try Data().write(to: library.store.folder(id).appending(path: "snapshots"))
        #expect(throws: SiteError.self) { try library.useSites(id) }
        #expect(library.records[id]?.document.plainText == "Mine." && library.records[id]?.standing == .conflict)
    }

    @Test func copiesAreLetGoOfInTime() {
        let now = Date(timeIntervalSinceReferenceDate: 800_000_000), hour = 3600.0, day = 24 * hour
        func kept(_ ages: [(Double, Snapshot.Reason)], most: Int = 60) -> [Double] {
            let all = ages.map { (id: $0.0, taken: now.addingTimeInterval(-$0.0), reason: $0.1) }
            let surplus = Snapshot.surplus(all, now: now, most: most)
            return ages.map(\.0).filter { !surplus.contains($0) }
        }
        // The last hour whole, then one an hour, then one a day.
        let hourly = (0..<12).map { (Double($0) * 300, Snapshot.Reason.writing) }
        #expect(kept(hourly).count == 12)
        let daily = (0..<(24 * 12)).map { (Double($0) * 300, Snapshot.Reason.writing) }
        #expect((35...36).contains(kept(daily).count))
        let monthly = (0..<(24 * 60)).map { (Double($0) * hour, Snapshot.Reason.writing) }
        #expect((52...55).contains(kept(monthly).count))
        #expect(kept(monthly).last! < 30 * day)
        // One from before something was lost stays among its neighbours.
        let lost = 5 * day + 60
        #expect(kept(monthly + [(lost, .clearing), (lost + 1, .writing)]).contains(lost))
        #expect(!kept(monthly + [(lost, .clearing), (lost + 1, .writing)]).contains(lost + 1))
        // Never too many, and never none.
        #expect(kept((0..<200).map { (Double($0), .replacing) }).count == 60)
        #expect(kept([(90 * day, .writing), (91 * day, .writing)]).count == 2)
    }

    @Test func aDamagedCopyIsPassedOverAndNothingItMayNeedIsDeleted() throws {
        let library = try library(signedIn: false)
        library.snapshotEvery = 0
        let id = library.newPost()
        let asset = try library.add(try photo(), to: id)
        library.edit(id) { $0.document = PostDocument(title: "P", blocks: [.media(MediaBlock(kind: .image, asset: asset.id))]) }
        library.edit(id) { $0.document = Self.document("P", "Words.") }
        #expect(library.snapshots(id).count == 1)
        let folder = library.store.folder(id).appending(path: "snapshots")
        let file = try #require(FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).first)
        try Data("{ half".utf8).write(to: file)
        #expect(library.snapshots(id).isEmpty)
        library.close(id)
        #expect(FileManager.default.fileExists(atPath: library.store.url(of: asset, in: id).path))
        #expect(try self.library(signedIn: false).records[id]?.document.plainText == "Words.")
    }

    // MARK: On the site

    @Test func restoringAVersionKeepsWhatWasNotSaved() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        try await library.save(id)
        library.edit(id) { $0.document = Self.document("Shared", "Unsaved.") }

        #expect(try await library.revisions("pst_1").revisions.map(\.revision) == [2, 1])
        let first = try await library.revision("pst_1", 1)
        #expect(library.canEdit(first))
        #expect(library.records[id]?.document.plainText == "Unsaved.", "looking changes nothing")
        try await library.restore(first, of: "pst_1")
        #expect(library.records[id]?.document.plainText == "One." && library.records[id]?.standing == .saved)
        #expect(library.snapshots(id).map(\.document.plainText) == ["Unsaved."])
        #expect(await site.history["pst_1"]!.map(\.action) == ["create", "update", "restore"])
        #expect(await site.the("pst_1")?.content == "One.\n")
        #expect(library.reloads[id] == 1 && library.saves[id] == 3)
    }

    @Test func aLostAnswerToRestoringRestoresOnce() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        try await library.save(id)
        await site.lose("restore")
        try await library.restore(try await library.revision("pst_1", 1), of: "pst_1")
        #expect(library.records[id]?.document.plainText == "One.")
        #expect(await site.history["pst_1"]!.count == 3)
        // Offline, nothing changes on either side.
        let second = try await library.revision("pst_1", 2)
        await site.fail("restore", .offline)
        await #expect(throws: SiteError.offline) { try await library.restore(second, of: "pst_1") }
        #expect(library.records[id]?.document.plainText == "One.")
    }

    @Test func restoringStopsAtAnotherDevicesSave() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        try await library.save(id)
        let first = try await library.revision("pst_1", 1)
        await site.webEdits("pst_1") { $0.content = "Theirs.\n" }
        await #expect(throws: SiteError.self) { try await library.restore(first, of: "pst_1") }
        #expect(await site.the("pst_1")?.content == "Theirs.\n")
        #expect(library.records[id]?.document.plainText == "Two.")
        // And while both have changed, there is that to settle first.
        library.edit(id) { $0.document = Self.document("Shared", "Mine.") }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        let again = try await library.revision("pst_1", 1)
        await #expect(throws: SiteError.self) { try await library.restore(again, of: "pst_1") }
        #expect(await site.the("pst_1")?.content == "Theirs.\n")
    }

    @Test func whatIsWrittenWhileRestoringIsKeptToo() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        try await library.save(id)
        let first = try await library.revision("pst_1", 1)
        await site.pause("restore")
        let restoring = Task { try await library.restore(first, of: "pst_1") }
        await until("asked") { await site.isPaused }
        library.edit(id) { $0.document = Self.document("Shared", "Typed meanwhile.") }
        await site.resume()
        _ = try await restoring.value
        #expect(library.records[id]?.document.plainText == "One.")
        #expect(library.snapshots(id).map(\.document.plainText) == ["Typed meanwhile."])
    }

    @Test func aVersionThisAppCannotEditIsLeftToTheWeb() async throws {
        let library = try library()
        await site.put(SitePost(id: "pst_9", slug: "old", title: "Old", content: "<div>x</div>\n"))
        await site.webEdits("pst_9") { $0.content = "Simple.\n" }
        await library.refresh()
        guard case .editor(let id) = try await library.open(library.remote[0]) else { Issue.record("not edited"); return }
        let first = try await library.revision("pst_9", 1)
        #expect(!library.canEdit(first))
        await #expect(throws: SiteError.self) { try await library.restore(first, of: "pst_9") }
        #expect(await site.the("pst_9")?.content == "Simple.\n")
        // Only read here, there is nothing here to lose.
        library.discard(id)
        #expect(try await library.restore(first, of: "pst_9").content == "<div>x</div>\n")
        #expect(library.records.isEmpty)
    }

    @Test func aPublishedPostGetsItsWordsBackAndStaysWhereItIs() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.document = Self.document("Renamed", "Two.") }
        try await library.publish(id)
        try await library.restore(try await library.revision("pst_1", 1), of: "pst_1")
        let post = await site.the("pst_1")
        #expect(post?.content == "One.\n" && post?.title == "Shared" && post?.slug == "renamed" && post?.published == true)
        #expect(library.records[id]?.standing == .published)
        #expect(await site.said().filter { $0 == "publish" }.count == 1)
        #expect(await site.sent == 0)
    }
}

@Suite struct ComparisonTests {
    @Test func tellsChangesAsTheSiteDoes() throws {
        struct Case: Decodable { var name: String, from: String, to: String, rows: [String] }
        func said(_ part: TextDiff.Part) -> String { part.kind == .same ? part.text : part.kind == .removed ? "[-\(part.text)-]" : "{+\(part.text)+}" }
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../test/diff.json")
        for one in try JSONDecoder().decode([Case].self, from: Data(contentsOf: file)) {
            let rows = TextDiff.rows(from: one.from, to: one.to).map { row in
                switch row {
                case .skipped(let n): "skipped \(n)"
                case .edited(let parts): "changed \(parts.map(said).joined())"
                case .line(let part): "\(part.kind) \(part.text)"
                }
            }
            #expect(rows == one.rows, "\(one.name)")
        }
        let long = { (word: String) in (0..<5000).map { "\(word)\($0)" }.joined(separator: "\n") }
        #expect(TextDiff.rows(from: long("a"), to: long("b")).count == 10_000)
    }

    @MainActor @Test func comparesWhatIsHereWithWhatIsThere() {
        let post = SitePost(id: "pst_1", slug: "a-post", title: "A Post of Mine", content: "One.\n", tags: ["go"])
        var record = PostRecord(document: LibraryTests.document("a post of mine", "One."), details: PostDetails(tags: ["go"]))
        record.link = SiteLink(post: post, sent: PostFields(title: "a post of mine", content: "One.\n", tags: ["go"]))
        record.details.slug = "a-post"
        #expect(Comparison(from: Said(post), to: Said(record)).isEmpty, "a title the site capitalised is the same title")

        let photo = MediaAsset(kind: .image, file: "x.jpg", contentType: "image/jpeg", width: 4, height: 3)
        record.assets[photo.id] = photo
        record.document.blocks.append(.media(MediaBlock(kind: .image, asset: photo.id, caption: "New")))
        record.details.unlisted = true
        let compared = Comparison(from: Said(post), to: Said(record))
        #expect(compared.fields == [.init(name: "Who can find it", from: "Everyone", to: "Only with the link")])
        #expect(compared.rows.last == .line(.init(kind: .added, text: "![New](not-uploaded-yet)")))
    }
}
