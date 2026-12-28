import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import SchierKit

/// The site, as src/server/postActions.ts behaves, with ways to go wrong.
actor FakeSite: SiteAPI {
    var held: [String: SitePost] = [:]
    var calls: [String] = []
    var clock = 0
    /// Thrown by the next call of that name, before anything happens.
    var fails: [String: SiteError] = [:]
    /// The next call of that name happens, and its answer is lost.
    var loses: Set<String> = []
    var sent = 0
    var catalogue = [CatalogueEntry(name: "hello", title: "Hello shapes", description: "", versions: [1], latest: 1, props: helloDefinition.props)]
    var statuses: [VideoStatus.Status] = [.processing, .ready]

    func fail(_ call: String, _ error: SiteError) { fails[call] = error }
    func lose(_ call: String) { loses.insert(call) }
    func said() -> [String] { calls }
    func the(_ id: String) -> SitePost? { held[id] }
    var all: [SitePost] { Array(held.values) }
    func put(_ post: SitePost) { held[post.id] = stamp(post) }

    /// Someone at the web editor.
    func webEdits(_ id: String, _ change: @Sendable (inout SitePost) -> Void) {
        change(&held[id]!)
        held[id] = stamp(held[id]!)
    }

    private func stamp(_ post: SitePost) -> SitePost {
        var post = post
        clock += 1
        post.updatedAt = String(format: "2026-12-28T10:00:00.%03dZ", clock)
        if post.editedAt.isEmpty || held[post.id]?.content != post.content { post.editedAt = post.updatedAt }
        if post.date.isEmpty { post.date = post.updatedAt }
        return post
    }

    private func called<T>(_ name: String, _ work: () throws -> T) throws -> T {
        calls.append(name)
        if let error = fails.removeValue(forKey: name) { throw error }
        let result = try work()
        if loses.remove(name) != nil { throw SiteError.unanswered }
        return result
    }

    private func found(_ key: String) throws -> SitePost {
        guard let post = held[key] ?? held.values.first(where: { $0.slug == key }) else { throw SiteError.refused("No post has the slug or id \"\(key)\"") }
        return post
    }

    private func fill(_ post: inout SitePost, _ f: PostFields) throws {
        if let slug = f.slug, slug != post.slug {
            if held.values.contains(where: { $0.slug == slug && $0.id != post.id }) { throw SiteError.refused("Another post already has the slug \"\(slug)\"; choose another slug") }
            post.slug = slug
        }
        post.title = f.title.split(separator: " ").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
        (post.content, post.summary, post.tags, post.image, post.unlisted) = (f.content, f.summary, f.tags, f.image, f.unlisted)
    }

    func posts(offset: Int, limit: Int) throws -> PostList {
        try called("posts") {
            let all = held.values.sorted { $0.id < $1.id }.map { PostSummary(id: $0.id, slug: $0.slug, title: $0.title, published: $0.published, unlisted: $0.unlisted, date: Date(timeIntervalSince1970: 0), editedAt: try! Date($0.editedAt, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true))) }
            return PostList(total: all.count, posts: Array(all.dropFirst(offset).prefix(limit)))
        }
    }

    func post(_ key: String) throws -> SitePost { try called("post") { try found(key) } }

    func create(_ f: PostFields) throws -> SitePost {
        try called("create") {
            var post = SitePost(id: "pst_\(held.count + 1)", slug: "", title: "", content: "")
            try fill(&post, f)
            held[post.id] = stamp(post)
            return held[post.id]!
        }
    }

    func update(_ id: String, _ f: PostFields, expectedUpdatedAt: String) throws -> SitePost {
        try called("update") {
            var post = try found(id)
            guard post.updatedAt == expectedUpdatedAt else { throw SiteError.refused("\"\(post.slug)\" has changed since \(expectedUpdatedAt); get it again before saving") }
            try fill(&post, f)
            held[id] = stamp(post)
            return held[id]!
        }
    }

    private func change(_ name: String, _ id: String, _ work: (inout SitePost) -> Void) throws -> SitePost {
        try called(name) {
            var post = try found(id)
            work(&post)
            held[id] = stamp(post)
            return held[id]!
        }
    }

    func publish(_ id: String) throws -> SitePost { try change("publish", id) { $0.published = true } }
    func unpublish(_ id: String) throws -> SitePost { try change("unpublish", id) { $0.published = false } }
    func setUnlisted(_ id: String, _ unlisted: Bool) throws -> SitePost { try change("unlist", id) { $0.unlisted = unlisted } }
    func delete(_ id: String) throws { try called("delete") { _ = try found(id); held[id] = nil } }
    func preview(_ markdown: String) throws -> RenderedPreview { try called("preview") { RenderedPreview(html: "<p>\(markdown)</p>", summary: "") } }
    func widgets() throws -> [CatalogueEntry] { try called("widgets") { catalogue } }

    func uploadImage(_ file: URL, contentType: String, name: String, post: String?, progress: @escaping @Sendable (Double) -> Void) throws -> String {
        try called("image") {
            progress(0.5)
            return "/media/images/a/\(calls.filter { $0 == "image" }.count).jpg"
        }
    }

    func uploadVideo(_ file: URL, contentType: String, name: String, post: String?, progress: @escaping @Sendable (Double) -> Void) throws -> String {
        try called("video") { "/media/video/1-ab.mp4" }
    }

    func videoStatus(_ path: String) throws -> VideoStatus {
        try called("videoStatus") { VideoStatus(path: path, status: statuses.count > 1 ? statuses.removeFirst() : statuses[0], width: 1920, height: 1080) }
    }

    func newsletterStatus(_ id: String) throws -> NewsletterStatus {
        try called("newsletterStatus") {
            NewsletterStatus(configured: true, confirmed: 2, canSend: sent == 0, sends: sent == 0 ? [] : [.init(key: "post:x", recipients: 2, createdAt: Date())])
        }
    }

    func newsletter(_ id: String, dryRun: Bool) throws -> NewsletterResult {
        try called(dryRun ? "dryRun" : "send") {
            if !dryRun { sent += 1 }
            return NewsletterResult(recipients: 2, dryRun: dryRun, email: .init(subject: "New post", text: "Read it"))
        }
    }
}

@MainActor
@Suite struct LibraryTests {
    let site = FakeSite()
    let folder = URL.temporaryDirectory.appending(path: "schier-tests/\(UUID().uuidString)")

    func library(signedIn: Bool = true) throws -> Library {
        let access = signedIn ? Access(token: "t", clientID: "c", expires: .distantFuture) : nil
        let library = Library(site: URL(string: "https://site.test")!, store: try PostStore(root: folder), access: MemoryAccessStore(access), api: site)
        library.syncDelay = .milliseconds(10)
        return library
    }

    static func document(_ title: String, _ body: String) -> PostDocument {
        PostDocument(title: title, blocks: [.paragraph(Paragraph(.body, body))])
    }

    /// Waits for something to come true.
    func until(_ what: String = "", _ location: SourceLocation = #_sourceLocation, _ test: () async -> Bool) async {
        for _ in 0..<400 {
            if await test() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        Issue.record("never happened: \(what)", sourceLocation: location)
    }

    func settled(_ library: Library, _ id: UUID) async {
        await until("settled") { library.records[id]?.standing == .saved && library.syncing.isEmpty }
    }

    func photo() throws -> MediaIntake {
        let file = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).jpg")
        try Data("photo".utf8).write(to: file)
        return MediaIntake(file: file, asset: MediaAsset(kind: .image, file: "\(UUID().uuidString).jpg", contentType: "image/jpeg", width: 400, height: 300))
    }

    // MARK: On this device

    @Test func writesOfflineWithoutSigningIn() async throws {
        let library = try library(signedIn: false)
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("Offline", "On a plane.") }
        library.flush()
        #expect(library.records[id]?.standing == .local)
        let again = try self.library(signedIn: false)
        #expect(again.records[id] == library.records[id])
        #expect(await site.said().isEmpty)
    }

    @Test func savesByItselfSoonAfterAChange() async throws {
        let library = try library(signedIn: false)
        let id = library.newPost()
        library.edit(id) { $0.document.title = "Kept" }
        await until("written") { (try? self.library(signedIn: false).records[id]?.document.title) == "Kept" }
    }

    @Test func anEmptyPostLeavesNothing() throws {
        let library = try library()
        let id = library.newPost()
        library.edit(id) { $0.document.title = "x" }
        library.flush()
        library.edit(id) { $0.document.title = "" }
        library.close(id)
        #expect(library.records.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: library.store.folder(id).path))
    }

    @Test func recoversFromADamagedFile() throws {
        let store = try PostStore(root: folder)
        var record = PostRecord(document: Self.document("One", "1"))
        try store.save(record)
        record.document.title = "Two"
        try store.save(record)
        let file = store.folder(record.id).appending(path: "post.json")
        try Data("{ half a rec".utf8).write(to: file)
        let loaded = store.load()
        #expect(loaded.records.map(\.document.title) == ["One"])
        #expect(loaded.unreadable.isEmpty)
        // The damaged one is set aside, not lost.
        #expect(try FileManager.default.contentsOfDirectory(atPath: store.folder(record.id).path).contains { $0.hasPrefix("post.unreadable") })
        // With nothing good at all, it is told, and kept.
        try Data().write(to: file)
        try Data().write(to: store.folder(record.id).appending(path: "post.previous.json"))
        #expect(store.load().unreadable.count == 1)
    }

    @Test func aCrashBetweenMovesLosesNothing() throws {
        let store = try PostStore(root: folder)
        let record = PostRecord(document: Self.document("One", "1"))
        try store.save(record)
        let f = store.folder(record.id)
        try FileManager.default.moveItem(at: f.appending(path: "post.json"), to: f.appending(path: "post.previous.json"))
        #expect(store.load().records == [record])
    }

    @Test func keepsPhotosWithThePostAndTidiesThemWhenItIsClosed() async throws {
        let library = try library(signedIn: false)
        let id = library.newPost()
        let kept = try library.add(try photo(), to: id), removed = try library.add(try photo(), to: id)
        library.edit(id) { $0.document.blocks = [.media(MediaBlock(kind: .image, asset: kept.id))] }
        library.flush()
        #expect(FileManager.default.fileExists(atPath: library.store.url(of: removed, in: id).path), "undo can still bring it back")
        library.close(id)
        #expect(FileManager.default.fileExists(atPath: library.store.url(of: kept, in: id).path))
        #expect(!FileManager.default.fileExists(atPath: library.store.url(of: removed, in: id).path))
    }

    // MARK: Drafts

    @Test func draftsSaveThemselvesToTheSiteAndNothingElseHappens() async throws {
        let library = try library()
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("my draft", "Words.") }
        await settled(library, id)
        library.edit(id) { $0.document = Self.document("my draft", "More words.") }
        await until("saved again") { await site.the("pst_1")?.content == "More words.\n" }
        await settled(library, id)
        let post = await site.the("pst_1")
        #expect(post?.title == "My Draft")
        #expect(post?.slug == "my-draft")
        #expect(post?.published == false)
        #expect(library.records[id]?.document.title == "my draft", "the title stays as it was typed here")
        #expect(await Set(site.said()) == ["create", "post", "update"])
        // Nothing to save, so nothing is.
        let before = await site.said().filter { $0 != "post" }
        library.sync(id)
        await settled(library, id)
        #expect(await site.said().filter { $0 != "post" } == before)
    }

    @Test func anUntitledDraftGetsItsAddressFromItsTitleLater() async throws {
        let library = try library()
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("", "Words first.") }
        await settled(library, id)
        #expect(library.records[id]!.link!.post.slug.hasPrefix("untitled-"))
        library.edit(id) { $0.document.title = "Named & Known" }
        await until("renamed") { library.records[id]?.link?.post.slug == "named-and-known" }
    }

    @Test func aTakenAddressGetsANumber() async throws {
        await site.put(SitePost(id: "pst_old", slug: "same", title: "Same", content: "theirs"))
        let library = try library()
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("Same", "mine") }
        await settled(library, id)
        #expect(library.records[id]?.link?.post.slug == "same-2")
        #expect(await site.the("pst_old")?.content == "theirs")
        #expect(library.records[id]?.isChanged == false)
        // One asked for by name is the writer's to change.
        library.edit(id) { $0.details.slug = "same" }
        await until("refused") { if case .refused(let why) = library.records[id]?.standing { why.contains("already has the slug") } else { false } }
    }

    @Test func aLostAnswerToCreatingMakesOnePost() async throws {
        let library = try library()
        await site.lose("create")
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("Once", "Words.") }
        await until("tried") { library.trouble == .unanswered }
        #expect(library.records[id]?.link == nil)
        library.sync(id)
        await settled(library, id)
        #expect(await site.all.count == 1)
        #expect(await site.said().filter { $0 == "create" }.count == 1)
    }

    @Test func aLostAnswerToSavingIsNotAConflict() async throws {
        let library = try library()
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("T", "One.") }
        await settled(library, id)
        await site.lose("update")
        library.edit(id) { $0.document = Self.document("T", "Two.") }
        await until("tried") { library.trouble == .unanswered }
        library.edit(id) { $0.document = Self.document("T", "Three.") }
        library.sync(id)
        await until("saved") { await site.the("pst_1")?.content == "Three.\n" }
        #expect(library.records[id]?.conflict == nil)
    }

    @Test func offlineKeepsTryingWithoutLosingWords() async throws {
        let library = try library()
        await site.fail("create", .offline)
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("T", "Words.") }
        await until("offline") { library.trouble == .offline }
        #expect(library.records[id]?.standing == .local)
        library.sync(id)
        await settled(library, id)
        await until("no trouble left") { library.trouble == nil }
    }

    @Test func runningOutOfAccessKeepsWriting() async throws {
        let library = try library()
        await site.fail("create", .signedOut)
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("T", "Words.") }
        await until("signed out") { library.needsSignIn }
        library.edit(id) { $0.document = Self.document("T", "More.") }
        library.flush()
        #expect(try self.library().records[id]?.document.plainText == "More.")
    }

    // MARK: Changed on both sides

    func shared(_ library: Library) async -> UUID {
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("Shared", "One.") }
        await settled(library, id)
        return id
    }

    @Test func takesInAChangeFromTheWebWhenNothingChangedHere() async throws {
        let library = try library()
        let id = await shared(library)
        await site.webEdits("pst_1") { $0.content = "One, **edited**.\n"; $0.title = "Renamed" }
        library.sync(id)
        await until("taken in") { library.records[id]?.document.title == "Renamed" }
        #expect(library.records[id]?.document.blocks == [.paragraph(Paragraph(.body, [Span("One, "), Span("edited", .bold), Span(".")]))])
        #expect(library.reloads[id] == 1)
        #expect(library.records[id]?.isChanged == false)
    }

    @Test func neverSavesOverAChangeFromTheWeb() async throws {
        let library = try library()
        let id = await shared(library)
        await site.webEdits("pst_1") { $0.content = "Theirs.\n" }
        library.edit(id) { $0.document = Self.document("Shared", "Mine.") }
        await until("stopped") { library.records[id]?.standing == .conflict }
        library.edit(id) { $0.document = Self.document("Shared", "Mine, and more.") }
        library.sync(id)
        try await Task.sleep(for: .milliseconds(80))
        #expect(await site.the("pst_1")?.content == "Theirs.\n")
        #expect(library.records[id]?.document.plainText == "Mine, and more.")

        // Keeping both leaves the site's alone.
        library.keepBoth(id)
        await settled(library, id)
        #expect(await site.the("pst_1")?.content == "Theirs.\n")
        #expect(await site.the("pst_2")?.content == "Mine, and more.\n")
    }

    @Test func aChangeThatLandsBetweenLookingAndSavingIsCaught() async throws {
        let library = try library()
        let id = await shared(library)
        // The look finds nothing new; the save is refused by the site.
        await site.fail("update", .refused("\"shared\" has changed since then; get it again before saving"))
        library.edit(id) { $0.document = Self.document("Shared", "Mine.") }
        await until("told why") { if case .refused = library.records[id]?.standing { true } else { false } }
        // And when it really had:
        let before = library.records[id]!.link!.post.updatedAt
        await site.webEdits("pst_1") { $0.summary = "Theirs" }
        await #expect(throws: SiteError.self) { try await site.update("pst_1", library.records[id]!.fields, expectedUpdatedAt: before) }
        library.edit(id) { $0.document = Self.document("Shared", "Mine again.") }
        await until("stopped") { library.records[id]?.standing == .conflict }
    }

    @Test func replacesTheSitesOnlyWhenToldTo() async throws {
        let library = try library()
        let id = await shared(library)
        await site.webEdits("pst_1") { $0.content = "Theirs.\n" }
        library.edit(id) { $0.document = Self.document("Shared", "Mine.") }
        await until("stopped") { library.records[id]?.standing == .conflict }
        try await library.replaceSites(id)
        #expect(await site.the("pst_1")?.content == "Mine.\n")
        #expect(library.records[id]?.standing == .saved)
    }

    @Test func leavesWhatItCannotHoldToTheWeb() async throws {
        let library = try library()
        let id = await shared(library)
        await site.webEdits("pst_1") { $0.content = "<div>html</div>\n" }
        library.sync(id)
        await until("stopped") { library.records[id]?.standing == .conflict }
        #expect(library.useSites(id) == false)
        #expect(library.records[id] == nil)
        #expect(await site.the("pst_1")?.content == "<div>html</div>\n")
    }

    @Test func aPostDeletedOnTheWebIsKeptHere() async throws {
        let library = try library()
        let id = await shared(library)
        try await site.delete("pst_1")
        library.edit(id) { $0.document = Self.document("Shared", "Still here.") }
        await until("stopped") { library.records[id]?.conflict == .deleted }
        #expect(library.records[id]?.document.plainText == "Still here.")
        library.keepBoth(id)
        await settled(library, id)
        #expect(await site.all.map(\.content) == ["Still here.\n"])
    }

    // MARK: Photos and videos

    @Test func uploadsPhotosThenShowsThem() async throws {
        let library = try library()
        let id = library.newPost()
        let asset = try library.add(try photo(), to: id)
        library.edit(id) { $0.document = PostDocument(title: "P", blocks: [.media(MediaBlock(kind: .image, asset: asset.id, caption: "A bench"))]) }
        await settled(library, id)
        #expect(await site.the("pst_1")?.content == "![A bench](/media/images/a/1.jpg)\n")
        #expect(library.progress.isEmpty)
    }

    @Test func aFailedUploadIsToldAndTriedAgain() async throws {
        let library = try library()
        await site.fail("image", .refused("photo.jpg could not be decoded"))
        let id = library.newPost()
        let asset = try library.add(try photo(), to: id)
        library.edit(id) { $0.document = PostDocument(title: "P", blocks: [.paragraph(Paragraph(.body, "Text")), .media(MediaBlock(kind: .image, asset: asset.id))]) }
        await until("failed") { library.records[id]?.assets[asset.id]?.failure != nil }
        // The words are saved without it.
        #expect(await site.the("pst_1")?.content == "Text\n")
        await #expect(throws: Never.self) { try await library.publish(id) }
        #expect(await site.the("pst_1")?.content == "Text\n\n![](/media/images/a/2.jpg)\n")
    }

    @Test func willNotPublishWithoutItsPhotos() async throws {
        let library = try library()
        let id = library.newPost()
        let asset = try library.add(try photo(), to: id)
        try FileManager.default.removeItem(at: library.store.url(of: asset, in: id))
        library.edit(id) { $0.document = PostDocument(title: "P", blocks: [.media(MediaBlock(kind: .image, asset: asset.id)), .paragraph(Paragraph(.body, "a"))]) }
        await #expect(throws: SiteError.self) { try await library.publish(id) }
        #expect(await site.the("pst_1")?.published == false)
    }

    @Test func followsAVideoUntilItIsReady() async throws {
        let library = try library()
        let id = library.newPost()
        let intake = try photo()
        var video = intake.asset
        video.kind = .video
        let asset = try library.add(MediaIntake(file: intake.file, asset: video), to: id)
        library.edit(id) { $0.document = PostDocument(title: "V", blocks: [.media(MediaBlock(kind: .video, asset: asset.id, loops: true))]) }
        await settled(library, id)
        #expect(await site.the("pst_1")?.content == "![](/media/video/1-ab.mp4 \"loop\")\n")
        await library.checkVideos(id)
        #expect(library.records[id]?.unready.count == 1)
        await library.checkVideos(id)
        #expect(library.records[id]?.unready.isEmpty == true)
        #expect(library.records[id]?.assets[asset.id]?.width == 1920)
    }

    // MARK: What readers see

    @Test func publishingIsAskedForAndHappensOnce() async throws {
        let library = try library()
        let id = await shared(library)
        try await library.publish(id)
        #expect(await site.the("pst_1")?.published == true)
        #expect(library.records[id]?.standing == .published)

        // Changes to it stay here until asked for.
        library.edit(id) { $0.document = Self.document("Shared", "Fixed a typo.") }
        library.sync(id)
        await library.refresh()
        try await Task.sleep(for: .milliseconds(80))
        #expect(await site.the("pst_1")?.content == "One.\n")
        #expect(library.records[id]?.standing == .edited)
        try await library.publish(id)
        #expect(await site.the("pst_1")?.content == "Fixed a typo.\n")
        #expect(await site.said().filter { $0 == "publish" }.count == 1)

        try await library.unpublish(id)
        #expect(await site.the("pst_1")?.published == false)
        #expect(library.records[id]?.standing == .saved)
    }

    @Test func aLostAnswerToPublishingIsLookedUpNotRepeated() async throws {
        let library = try library()
        let id = await shared(library)
        await site.lose("publish")
        try await library.publish(id)
        #expect(library.records[id]?.standing == .published)
        #expect(await site.said().filter { $0 == "publish" }.count == 1)
    }

    @Test func unlistingLeavesUnsavedEditsUnsaved() async throws {
        let library = try library()
        let id = await shared(library)
        try await library.publish(id)
        library.edit(id) { $0.document = Self.document("Shared", "Not yet.") }
        try await library.setUnlisted(id, true)
        #expect(await site.the("pst_1")?.unlisted == true)
        #expect(await site.the("pst_1")?.content == "One.\n")
        #expect(library.records[id]?.standing == .edited)
    }

    @Test func aPublishedPostKeepsItsAddress() async throws {
        let library = try library()
        let id = await shared(library)
        try await library.publish(id)
        library.edit(id) { $0.document.title = "Another Name" }
        try await library.publish(id)
        #expect(await site.the("pst_1")?.slug == "shared")
        #expect(await site.the("pst_1")?.title == "Another Name")
    }

    @Test func theNewsletterIsNeverSentTwice() async throws {
        let library = try library()
        let id = await shared(library)
        await #expect(throws: SiteError.self) { try await library.sendNewsletter(id) }
        try await library.publish(id)
        #expect(try await library.newsletterPreview(id).dryRun)
        #expect(await site.sent == 0)

        // The answer is lost: it stays asked for, through a restart too.
        await site.lose("send")
        await #expect(throws: SiteError.unanswered) { try await library.sendNewsletter(id) }
        #expect(library.records[id]?.newsletterAsked != nil)
        await #expect(throws: SiteError.self) { try await library.sendNewsletter(id) }
        let again = try self.library()
        await #expect(throws: SiteError.self) { try await again.sendNewsletter(id) }
        #expect(await site.said().filter { $0 == "send" }.count == 1)
        // The site knows it went.
        #expect(try await again.newsletterStatus(id).sent?.recipients == 2)
        #expect(again.records[id]?.newsletterAsked == nil)
    }

    @Test func aNewsletterThatNeverLeftCanBeAskedForAgain() async throws {
        let library = try library()
        let id = await shared(library)
        try await library.publish(id)
        await site.fail("send", .offline)
        await #expect(throws: SiteError.offline) { try await library.sendNewsletter(id) }
        #expect(try await library.sendNewsletter(id).recipients == 2)
        #expect(await site.sent == 1)
    }

    // MARK: The site's posts

    @Test func opensDraftsItCanHoldAndReadsTheRest() async throws {
        await site.put(SitePost(id: "pst_a", slug: "simple", title: "Simple", content: "Words.\n\n```widget hello@1\ncount: 2\nshape: bars\nanimate: true\ncaption: x\n```\n", tags: ["go"]))
        await site.put(SitePost(id: "pst_b", slug: "html", title: "Html", content: "<div>x</div>\n"))
        await site.put(SitePost(id: "pst_c", slug: "out", title: "Out", content: "Words.\n", published: true))
        let library = try library()
        await library.refresh()
        #expect(library.remote.count == 3)
        func open(_ id: String) async throws -> Library.Opened { try await library.open(library.remote.first { $0.id == id }!) }

        guard case .editor(let id) = try await open("pst_a") else { Issue.record("not edited"); return }
        #expect(library.records[id]?.isChanged == false)
        #expect(library.records[id]?.document.widgets.first?.values["count"] == .number(2))
        #expect(library.records[id]?.details.slug == "")
        #expect(try await open("pst_a") == .editor(id))
        guard case .reader = try await open("pst_b"), case .reader(let post) = try await open("pst_c") else { Issue.record("not read"); return }
        // And again with no connection.
        #expect(try await library.rendered(post) == "<p>Words.\n</p>")
        await site.fail("post", .offline)
        #expect(try await open("pst_c") == .reader(post))
        let before = await site.said()
        #expect(try await library.rendered(post) == "<p>Words.\n</p>")
        #expect(await site.said() == before)
        #expect(await site.the("pst_a")?.updatedAt == library.records[id]?.link?.post.updatedAt, "opening changes nothing")
    }

    @Test func aWidgetKeepsItsVersionWhenTheCatalogueMovesOn() async throws {
        let library = try library()
        await library.refresh()
        let id = library.newPost()
        var widget = WidgetBlock(library.catalogue[0].definition)
        widget.values["count"] = .number(9)
        library.edit(id) { $0.document = PostDocument(title: "W", blocks: [.widget(widget)]) }
        await settled(library, id)
        await site.moveOn()
        await library.refresh()
        #expect(library.catalogue[0].latest == 2)
        let again = try self.library()
        #expect(again.records[id]?.document.widgets == [widget])
        #expect(await site.the("pst_1")?.content.contains("hello@1\ncount: 9") == true)
    }

    @Test func deletingTakesItFromBothOnlyWhenAsked() async throws {
        let library = try library()
        let id = await shared(library)
        library.discard(id)
        #expect(await site.the("pst_1") != nil)
        await library.refresh()
        guard case .editor(let again) = try await library.open(library.remote[0]) else { return }
        try await library.deleteEverywhere(again)
        #expect(await site.the("pst_1") == nil)
        #expect(library.records.isEmpty && library.remote.isEmpty)
    }

    @Test func signingOutKeepsEveryPost() async throws {
        let library = try library()
        let id = await shared(library)
        await library.signOut()
        #expect(!library.isSignedIn && library.remote.isEmpty)
        #expect(library.records[id]?.document.title == "Shared")
        let calls = await site.said().count
        library.edit(id) { $0.document.title = "Later" }
        library.sync(id)
        try await Task.sleep(for: .milliseconds(50))
        #expect(await site.said().count == calls)
    }
}

extension FakeSite {
    func moveOn() {
        catalogue[0].versions = [1, 2]
        catalogue[0].latest = 2
        catalogue[0].props = []
    }
}

@Suite struct MediaTests {
    func image(_ type: UTType, _ width: Int, _ height: Int, orientation: Int = 1) throws -> URL {
        let file = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).\(type.preferredFilenameExtension!)")
        let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(CGColor(red: 0.2, green: 0.5, blue: 0.9, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width / 2, height: height))
        let out = CGImageDestinationCreateWithURL(file as CFURL, type.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(out, context.makeImage()!, [kCGImagePropertyOrientation: orientation] as CFDictionary)
        #expect(CGImageDestinationFinalize(out))
        return file
    }

    @Test func measuresPhotosUpright() async throws {
        let wide = try await MediaIntake.read(image(.jpeg, 400, 300))
        #expect(wide.asset.width == 400 && wide.asset.height == 300 && wide.asset.contentType == "image/jpeg")
        let turned = try await MediaIntake.read(image(.heic, 400, 300, orientation: 6))
        #expect(turned.asset.width == 300 && turned.asset.height == 400 && turned.asset.contentType == "image/heic")
        #expect(turned.asset.file.hasSuffix(".heic"))
        let picture = await MediaIntake.picture(of: turned.file, kind: .image, pixels: 100)
        #expect(picture?.height == 100 && (picture?.width ?? 0) < 80)
    }

    @Test func makesAJPEGOfWhatTheSiteDoesNotTake() async throws {
        let bmp = try await MediaIntake.read(image(.bmp, 5000, 200))
        #expect(bmp.asset.contentType == "image/jpeg" && bmp.asset.width == 4000)
    }

    @Test func refusesWhatIsNotAPicture() async throws {
        let file = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).png")
        try Data("not a png".utf8).write(to: file)
        await #expect(throws: MediaIntake.Refusal.self) { try await MediaIntake.read(file) }
    }
}

@Suite struct SlugTests {
    @Test func makesTheSitesAddresses() throws {
        let fixtures = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/slugs.json")
        for (title, slug) in try JSONDecoder().decode([String: String].self, from: Data(contentsOf: fixtures)) {
            #expect(Slug.make(title) == slug, "\(title)")
        }
    }
}
