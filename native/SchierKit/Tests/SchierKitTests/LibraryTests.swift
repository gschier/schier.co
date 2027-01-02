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
    /// False for a site from before its API took colors: it passes over one
    /// in a save, and its list says nothing of them.
    var takesColors = true
    var catalogue = [CatalogueEntry(name: "hello", title: "Hello shapes", description: "", versions: [1], latest: 1, props: helloDefinition.props)]
    var statuses: [VideoStatus.Status] = [.processing, .ready]
    /// Every save of each post, oldest first.
    var history: [String: [(action: String, post: SitePost, restored: Int?)]] = [:]

    /// The next call of this name waits for resume(), before anything
    /// happens.
    private var pausing: String?
    private var waiting: CheckedContinuation<Void, Never>?
    var isPaused: Bool { waiting != nil }
    func pause(_ call: String) { pausing = call }
    func resume() {
        waiting?.resume()
        waiting = nil
    }
    private func hold(_ call: String) async {
        guard pausing == call else { return }
        pausing = nil
        await withCheckedContinuation { waiting = $0 }
    }

    func fail(_ call: String, _ error: SiteError) { fails[call] = error }
    func lose(_ call: String) { loses.insert(call) }
    func said() -> [String] { calls }
    func the(_ id: String) -> SitePost? { held[id] }
    var all: [SitePost] { Array(held.values) }
    func put(_ post: SitePost) { held[post.id] = stamp(post, "create") }

    /// Someone at the web editor.
    func webEdits(_ id: String, _ change: @Sendable (inout SitePost) -> Void) {
        var post = held[id]!
        change(&post)
        held[id] = stamp(post)
    }

    private func stamp(_ post: SitePost, _ action: String = "update", restored: Int? = nil) -> SitePost {
        var post = post
        post.accent = post.accent ?? ""
        clock += 1
        post.updatedAt = String(format: "2026-12-28T10:00:00.%03dZ", clock)
        if post.editedAt.isEmpty || held[post.id]?.content != post.content { post.editedAt = post.updatedAt }
        if post.date.isEmpty { post.date = post.updatedAt }
        history[post.id, default: []].append((action, post, restored))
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
            if held.values.contains(where: { $0.slug == slug && $0.id != post.id && ($0.project == nil) == (f.project == nil) }) { throw SiteError.refused("Another post already has the slug \"\(slug)\"; choose another slug") }
            post.slug = slug
        }
        post.title = f.title.split(separator: " ").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
        (post.content, post.summary, post.tags, post.image, post.unlisted) = (f.content, f.summary, f.tags, f.image, f.unlisted)
        post.project = f.project
        var links = (post.links ?? []).map(\.id).filter { !(f.unlink ?? []).contains($0) }
        links += (f.link ?? []).filter { !links.contains($0) }
        setLinks(&post, links)
        if takesColors, let accent = f.accent { post.accent = accent }
    }

    private func setLinks(_ post: inout SitePost, _ ids: [String]) { post.links = ids.map { LinkedEntry(id: $0, slug: $0, title: $0, published: true) } }

    /// Linked from the other side, which is no save of this one.
    func links(_ id: String, _ ids: [String]) { setLinks(&held[id]!, ids) }

    /// False for a site from before there were projects.
    var knowsProjects = true
    func forgetProjects() { knowsProjects = false }

    func projects() throws -> [PostSummary]? {
        try called("projects") {
            guard knowsProjects else { return nil }
            return held.values.filter { $0.project != nil }.sorted { $0.id < $1.id }.map { PostSummary(id: $0.id, slug: $0.slug, title: $0.title, published: $0.published, date: Date(timeIntervalSince1970: 0), editedAt: try! Date($0.editedAt, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)), tags: $0.tags, accent: $0.accent, project: $0.project) }
        }
    }

    func posts(offset: Int, limit: Int) throws -> PostList {
        try called("posts") {
            let all = held.values.filter { $0.project == nil }.sorted { $0.id < $1.id }.map { PostSummary(id: $0.id, slug: $0.slug, title: $0.title, published: $0.published, unlisted: $0.unlisted, date: Date(timeIntervalSince1970: 0), editedAt: try! Date($0.editedAt, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)), accent: takesColors ? $0.accent : nil) }
            return PostList(total: all.count, posts: Array(all.dropFirst(offset).prefix(limit)))
        }
    }

    func post(_ key: String, isProject: Bool) throws -> SitePost {
        try called("post") {
            if isProject, !knowsProjects { throw SiteError.refused(MCPClient.older) }
            let post = try found(key)
            // A post and a project may have the same address.
            guard held[key] == nil, (post.project != nil) != isProject else { return post }
            guard let other = held.values.first(where: { $0.slug == key && ($0.project != nil) == isProject }) else { throw SiteError.refused("No \(isProject ? "project" : "post") has the slug or id \"\(key)\"") }
            return other
        }
    }

    func create(_ f: PostFields) throws -> SitePost {
        try called("create") {
            var post = SitePost(id: "\(f.project == nil ? "pst" : "prj")_\(held.count + 1)", slug: "", title: "", content: "")
            try fill(&post, f)
            held[post.id] = stamp(post, "create")
            return held[post.id]!
        }
    }

    func update(_ id: String, _ f: PostFields, expectedUpdatedAt: String) async throws -> SitePost {
        await hold("update")
        return try called("update") {
            var post = try found(id)
            guard post.updatedAt == expectedUpdatedAt else { throw SiteError.refused("\"\(post.slug)\" has changed since \(expectedUpdatedAt); get it again before saving") }
            try fill(&post, f)
            held[id] = stamp(post)
            return held[id]!
        }
    }

    func revisions(_ id: String, before: Int?) throws -> RevisionList {
        try called("revisions") {
            let all = history[try found(id).id]!.enumerated().map { n, save in RevisionSummary(revision: n + 1, savedAt: Date(timeIntervalSince1970: Double(n)), action: save.action, source: "mcp", restored: save.restored, title: save.post.title, slug: save.post.slug, published: save.post.published) }
            return RevisionList(total: all.count, revisions: all.reversed().filter { $0.revision < before ?? .max })
        }
    }

    func revision(_ id: String, _ number: Int) throws -> Revision {
        try called("revision") {
            let now = try found(id)
            guard let all = history[now.id], all.indices.contains(number - 1) else { throw SiteError.refused("no version \(number)") }
            let old = all[number - 1].post
            return Revision(revision: number, title: old.title, slug: old.slug, content: old.content, summary: old.summary, tags: old.tags, image: old.image, unlisted: old.unlisted, accent: old.accent, restore: .init(expectedUpdatedAt: now.updatedAt, changes: old.saysTheSame(as: now) ? [] : ["content"]), project: old.project)
        }
    }

    func restore(_ id: String, _ number: Int, expectedUpdatedAt: String) async throws -> SitePost {
        await hold("restore")
        return try called("restore") {
            var post = try found(id)
            let old = history[post.id]![number - 1].post
            var back = old
            (back.id, back.published, back.date, back.editedAt, back.updatedAt) = (post.id, post.published, post.date, post.editedAt, post.updatedAt)
            if post.published { (back.slug, back.unlisted) = (post.slug, post.unlisted) }
            if back == post { return post }
            guard post.updatedAt == expectedUpdatedAt else { throw SiteError.refused("\"\(post.slug)\" has changed since \(expectedUpdatedAt); get it again before saving") }
            post = back
            held[id] = stamp(post, "restore", restored: number)
            return held[id]!
        }
    }

    private func change(_ name: String, _ id: String, _ work: (inout SitePost) -> Void) throws -> SitePost {
        try called(name) {
            var post = try found(id)
            work(&post)
            held[id] = stamp(post, name)
            return held[id]!
        }
    }

    func publish(_ id: String) throws -> SitePost { try change("publish", id) { $0.published = true } }
    func unpublish(_ id: String) throws -> SitePost { try change("unpublish", id) { $0.published = false } }
    func setUnlisted(_ id: String, _ unlisted: Bool) throws -> SitePost { try change("unlist", id) { $0.unlisted = unlisted } }
    func delete(_ id: String) throws { try called("delete") { _ = try found(id); held[id] = nil } }
    func preview(_ markdown: String) throws -> RenderedPreview { try called("preview") { RenderedPreview(html: "<p>\(markdown)</p>", summary: "") } }
    func widgets() throws -> [CatalogueEntry] { try called("widgets") { catalogue } }

    /// Every photo sent, taken or not.
    struct Sent: Sendable {
        var name: String
        var contentType: String
        var bytes: Data
    }
    var images: [Sent] = []
    /// What is wrong with a photo, given which it is of those sent.
    private var wrong: @Sendable (Int, Sent) -> SiteError? = { _, _ in nil }
    func judge(_ wrong: @escaping @Sendable (Int, Sent) -> SiteError?) { self.wrong = wrong }
    /// Takes only those [takes] says are small enough.
    func take(_ takes: @escaping @Sendable (Int, Sent) -> Bool) { judge { takes($0, $1) ? nil : .tooLarge("It is larger than the site takes.") } }

    func uploadImage(_ file: URL, contentType: String, name: String, post: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String {
        let sent = Sent(name: name, contentType: contentType, bytes: try Data(contentsOf: file))
        await hold("image")
        return try called("image") {
            images.append(sent)
            if let error = wrong(images.count, sent) { throw error }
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

    // MARK: Saving

    @Test func nothingIsSavedToTheSiteUntilAsked() async throws {
        let library = try library()
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("my draft", "Words.") }
        #expect(library.records[id]?.standing == .local)
        library.close(id)
        await library.refresh()
        try await Task.sleep(for: .milliseconds(500))
        // Nor by opening the app again, or coming back to a connection.
        let again = try self.library()
        await again.refresh()
        #expect(await site.all.isEmpty)
        #expect(await Set(site.said()) == ["posts", "projects", "widgets"])
        #expect(again.records[id]?.document.plainText == "Words.")

        try await again.save(id)
        #expect(await site.the("pst_1")?.content == "Words.\n")
        #expect(again.records[id]?.standing == .saved && again.saves[id] == 1)
        again.edit(id) { $0.document = Self.document("my draft", "More words.") }
        #expect(again.records[id]?.standing == .unsaved)
        again.close(id)
        await again.refresh()
        try await Task.sleep(for: .milliseconds(500))
        #expect(await site.the("pst_1")?.content == "Words.\n")
        #expect(try self.library().records[id]?.standing == .unsaved)

        try await again.save(id)
        let post = await site.the("pst_1")
        #expect(post?.content == "More words.\n")
        #expect(post?.title == "My Draft" && post?.slug == "my-draft" && post?.published == false)
        #expect(again.records[id]?.document.title == "my draft", "the title stays as it was typed here")
        #expect(await site.all.count == 1, "the same draft each time")
        // Nothing to save, so nothing is.
        let before = await site.said().filter { $0 != "post" }
        try await again.save(id)
        #expect(await site.said().filter { $0 != "post" } == before)
    }

    @Test func whatIsTypedDuringASaveStaysUnsavedAndIsNotLost() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        await site.pause("update")
        let saving = Task { try await library.save(id) }
        await until("asked") { await site.isPaused }
        #expect(library.saving == [id])
        library.edit(id) { $0.document = Self.document("Shared", "Two, and three."); $0.details.summary = "S" }
        // Asked for again meanwhile, it waits its turn.
        let again = Task { try await library.save(id) }
        await site.resume()
        try await saving.value
        #expect(library.records[id]?.document.plainText == "Two, and three.")
        try await again.value
        #expect(await site.the("pst_1")?.content == "Two, and three.\n")
        #expect(library.records[id]?.standing == .saved && library.saving.isEmpty)
        #expect(await site.history["pst_1"]!.map(\.post.content) == ["One.\n", "Two.\n", "Two, and three.\n"])
    }

    @Test func anUntitledDraftGetsItsAddressFromItsTitleLater() async throws {
        let library = try library()
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("", "Words first.") }
        try await library.save(id)
        #expect(library.records[id]!.link!.post.slug.hasPrefix("untitled-"))
        library.edit(id) { $0.document.title = "Named & Known" }
        try await library.save(id)
        #expect(library.records[id]?.link?.post.slug == "named-and-known")
    }

    @Test func aTakenAddressGetsANumber() async throws {
        await site.put(SitePost(id: "pst_old", slug: "same", title: "Same", content: "theirs"))
        let library = try library()
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("Same", "mine") }
        try await library.save(id)
        #expect(library.records[id]?.link?.post.slug == "same-2")
        #expect(await site.the("pst_old")?.content == "theirs")
        #expect(library.records[id]?.isChanged == false)
        // One asked for by name is the writer's to change.
        library.edit(id) { $0.details.slug = "same" }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(library.failures[id]?.contains("already has the slug") == true)
        guard case .refused = library.records[id]?.standing else { Issue.record("not told"); return }
        library.edit(id) { $0.details.slug = "another" }
        try await library.save(id)
        #expect(library.failures[id] == nil)
    }

    @Test func aLostAnswerToCreatingMakesOnePost() async throws {
        let library = try library()
        await site.lose("create")
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("Once", "Words.") }
        await #expect(throws: SiteError.unanswered) { try await library.save(id) }
        #expect(library.records[id]?.link == nil && library.failures[id] != nil)
        // Written more, and the app started again, before asking again.
        library.edit(id) { $0.document = Self.document("Twice", "More words.") }
        library.flush()
        let again = try self.library()
        try await again.save(id)
        #expect(await site.all.map(\.content) == ["More words.\n"])
        #expect(await site.all.map(\.slug) == ["twice"])
        #expect(await site.said().filter { $0 == "create" }.count == 1)
    }

    @Test func aLostAnswerIsFoundOutByLookingWithoutSaving() async throws {
        let library = try library()
        await site.lose("create")
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("Once", "Words.") }
        await #expect(throws: SiteError.unanswered) { try await library.save(id) }
        await library.refresh()
        await until("found") { library.records[id]?.standing == .saved && library.failures[id] == nil }
        #expect(await site.said().filter { $0 == "create" || $0 == "update" } == ["create"])
    }

    @Test func aLostAnswerToSavingIsNotAConflict() async throws {
        let library = try library()
        let id = await shared(library)
        await site.lose("update")
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        await #expect(throws: SiteError.unanswered) { try await library.save(id) }
        library.edit(id) { $0.document = Self.document("Shared", "Three.") }
        try await library.save(id)
        #expect(await site.the("pst_1")?.content == "Three.\n")
        #expect(library.records[id]?.conflict == nil)
    }

    @Test func offlineSaysSoAndKeepsTheWords() async throws {
        let library = try library()
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("T", "Words.") }
        await site.fail("create", .offline)
        await #expect(throws: SiteError.offline) { try await library.save(id) }
        #expect(library.records[id]?.standing == .local && library.failures[id] != nil && library.saves[id] == nil)
        // It does not try again by itself.
        await library.refresh()
        try await Task.sleep(for: .milliseconds(80))
        #expect(await site.all.isEmpty)
        try await library.save(id)
        #expect(library.records[id]?.standing == .saved && library.failures[id] == nil && library.trouble == nil)
    }

    @Test func runningOutOfAccessKeepsWriting() async throws {
        let library = try library()
        await site.fail("create", .signedOut)
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("T", "Words.") }
        await #expect(throws: SiteError.signedOut) { try await library.save(id) }
        #expect(library.needsSignIn)
        library.edit(id) { $0.document = Self.document("T", "More.") }
        library.flush()
        #expect(try self.library().records[id]?.document.plainText == "More.")
        // Signed out altogether, asking says so and sends nothing.
        await library.signOut()
        let calls = await site.said().count
        await #expect(throws: SiteError.signedOut) { try await library.save(id) }
        #expect(await site.said().count == calls)
        // And back in, it is the writer's to ask again.
        try library.signIn(Access(token: "t", clientID: "c", expires: .distantFuture))
        await library.refresh()
        #expect(await site.all.isEmpty)
        try await library.save(id)
        #expect(await site.all.map(\.content) == ["More.\n"])
    }

    @Test func savingNeverChangesWhatReadersSee() async throws {
        let library = try library()
        let id = await shared(library)
        try await library.publish(id)
        library.edit(id) { $0.document = Self.document("Shared", "Not yet.") }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(await site.the("pst_1")?.content == "One.\n")

        // Nor when it was published somewhere else and this device had not
        // heard.
        let draft = library.newPost()
        library.edit(draft) { $0.document = Self.document("Other", "One.") }
        try await library.save(draft)
        _ = try await site.publish("pst_2")
        library.edit(draft) { $0.document = Self.document("Other", "Two.") }
        await #expect(throws: SiteError.self) { try await library.save(draft) }
        #expect(await site.the("pst_2")?.content == "One.\n")
        #expect(library.records[draft]?.standing == .edited)
        #expect(library.failures[draft]?.contains("published somewhere else") == true)
        try await library.showChanges(draft)
        #expect(await site.the("pst_2")?.content == "Two.\n")
        #expect(library.failures[draft] == nil)

        // And one unpublished meanwhile is not put out again by it.
        _ = try await site.unpublish("pst_2")
        library.edit(draft) { $0.document = Self.document("Other", "Three.") }
        await #expect(throws: SiteError.self) { try await library.showChanges(draft) }
        #expect(await site.the("pst_2")?.published == false)
        #expect(await site.the("pst_2")?.content == "Three.\n")
        #expect(library.records[draft]?.standing == .saved)
    }

    /// Files written by the app when it saved by itself: a draft with work
    /// it could not send, one never sent, and a published post with an edit.
    @Test func opensWhatTheAutosavingAppLeft() async throws {
        let old = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/autosaving")
        try FileManager.default.createDirectory(at: folder.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: old, to: folder)
        await site.put(SitePost(id: "pst_1", slug: "edited-offline", title: "Edited Offline", content: "What the site has.\n"))
        await site.put(SitePost(id: "pst_2", slug: "out-there", title: "Out There", content: "Read by people.\n", published: true))

        let library = try library()
        #expect(library.diskProblem == nil && library.records.count == 3 && library.remote.count == 2)
        func post(_ title: String) throws -> PostRecord { try #require(library.records.values.first { $0.document.title == title }) }
        #expect(try post("Edited offline").standing == .unsaved)
        #expect(try post("Edited offline").document.blocks.count == 3)
        #expect(try post("Edited offline").details.tags == ["upgrade"])
        #expect(try post("Only here").standing == .local)
        #expect(try post("Out there").standing == .edited)
        await library.refresh()
        try await Task.sleep(for: .milliseconds(200))
        #expect(await !site.said().contains { ["create", "update", "publish", "image"].contains($0) }, "coming up to date sends nothing")
        #expect(try post("Edited offline").document.plainText.hasPrefix("What the site has, and more."))

        // Its first change keeps what the old app left, and Save sends it.
        let id = try post("Edited offline").id
        library.edit(id) { $0.document.blocks = [.paragraph(Paragraph(.body, "Started over."))] }
        #expect(library.snapshots(id).first?.document.blocks.count == 3)
        library.close(id)
        #expect(FileManager.default.fileExists(atPath: library.store.url(of: try #require(library.snapshots(id).first?.assets.values.first), in: id).path))
        try library.recover(library.snapshots(id)[0], in: id)
        try await library.save(id)
        #expect(await site.the("pst_1")?.content.contains("![Not uploaded yet](/media/images/a/1.jpg)") == true)
        let new = try post("Only here").id
        try await library.save(new)
        #expect(await site.held.values.contains { $0.slug == "only-here" })
    }

    // MARK: Changed on both sides

    func shared(_ library: Library) async -> UUID {
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("Shared", "One.") }
        do { try await library.save(id) } catch { Issue.record(error) }
        return id
    }

    /// Theirs saved from somewhere else, and mine here, found out by saving.
    func conflicted(_ library: Library, theirs: String = "Theirs.\n") async -> UUID {
        let id = await shared(library)
        await site.webEdits("pst_1") { $0.content = theirs }
        library.edit(id) { $0.document = Self.document("Shared", "Mine.") }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(library.records[id]?.standing == .conflict)
        return id
    }

    @Test func takesInAChangeFromTheWebWhenNothingChangedHere() async throws {
        let library = try library()
        let id = await shared(library)
        await site.webEdits("pst_1") { $0.content = "One, **edited**.\n"; $0.title = "Renamed" }
        library.check(id)
        await until("taken in") { library.records[id]?.document.title == "Renamed" }
        #expect(library.records[id]?.document.blocks == [.paragraph(Paragraph(.body, [Span("One, "), Span("edited", .bold), Span(".")]))])
        #expect(library.reloads[id] == 1)
        #expect(library.records[id]?.isChanged == false)
    }

    @Test func aRefreshFindsAConflictAndTouchesNeitherSide() async throws {
        let library = try library()
        let id = await shared(library)
        await site.webEdits("pst_1") { $0.content = "Theirs.\n" }
        library.edit(id) { $0.document = Self.document("Shared", "Mine.") }
        await library.refresh()
        await until("found") { library.records[id]?.standing == .conflict }
        #expect(await site.the("pst_1")?.content == "Theirs.\n")
        #expect(library.records[id]?.document.plainText == "Mine.")
    }

    @Test func theSameChangeMadeTwiceIsNoConflict() async throws {
        let library = try library()
        let id = await shared(library)
        await site.webEdits("pst_1") { $0.content = "Two.\n" }
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        try await library.save(id)
        #expect(library.records[id]?.standing == .saved)
        #expect(await !site.said().contains("update"))
    }

    @Test func neverSavesOverAChangeFromTheWeb() async throws {
        let library = try library()
        let id = await conflicted(library)
        library.edit(id) { $0.document = Self.document("Shared", "Mine, and more.") }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(await site.the("pst_1")?.content == "Theirs.\n")
        #expect(library.records[id]?.document.plainText == "Mine, and more.")

        // Keeping both leaves the site's alone, and mine is mine to save.
        library.keepBoth(id)
        #expect(library.records[id]?.standing == .local && library.failures[id] == nil)
        #expect(await site.all.count == 1)
        try await library.save(id)
        #expect(await site.the("pst_1")?.content == "Theirs.\n")
        #expect(await site.the("pst_2")?.content == "Mine, and more.\n")
    }

    @Test func aChangeThatLandsBetweenLookingAndSavingIsCaught() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.document = Self.document("Shared", "Mine.") }
        // The look finds nothing new, and then theirs gets in first.
        await site.pause("update")
        let saving = Task { try await library.save(id) }
        await until("asked") { await site.isPaused }
        await site.webEdits("pst_1") { $0.summary = "Theirs" }
        await site.resume()
        await #expect(throws: SiteError.self) { try await saving.value }
        #expect(library.records[id]?.standing == .conflict)
        #expect(await site.the("pst_1")?.content == "One.\n")
    }

    @Test func replacesTheSitesOnlyWhenToldTo() async throws {
        let library = try library()
        let id = await conflicted(library)
        try await library.replaceSites(id)
        #expect(await site.the("pst_1")?.content == "Mine.\n")
        #expect(library.records[id]?.standing == .saved)
        #expect(await site.history["pst_1"]!.map(\.post.content) == ["One.\n", "Theirs.\n", "Mine.\n"], "theirs is still a version")
    }

    @Test func usingTheSitesKeepsMineAsACopy() async throws {
        let library = try library()
        let id = await conflicted(library)
        #expect(try library.useSites(id))
        #expect(library.records[id]?.document.plainText == "Theirs." && library.records[id]?.standing == .saved)
        let copy = try #require(library.snapshots(id).first)
        #expect(copy.document.plainText == "Mine." && copy.reason == .replacing)
        try library.recover(copy, in: id)
        #expect(library.records[id]?.document.plainText == "Mine." && library.records[id]?.standing == .unsaved)
        #expect(await site.the("pst_1")?.content == "Theirs.\n")
    }

    @Test func leavesWhatItCannotHoldToTheWebAndKeepsMine() async throws {
        let library = try library()
        let id = await conflicted(library, theirs: "<div>html</div>\n")
        await library.refresh()
        #expect(try library.useSites(id) == false)
        // Read from the site from now on, with mine to go back to.
        #expect(library.record(of: "pst_1") == nil)
        guard case .reader = try await library.open(library.remote[0]) else { Issue.record("not read"); return }
        let again = try self.library()
        #expect(again.snapshots(id).map(\.document.plainText) == ["Mine."])
        let copy = try again.openCopy(again.snapshots(id)[0], of: id)
        #expect(again.records[copy]?.standing == .local && again.records[copy]?.document.plainText == "Mine.")
        #expect(await site.the("pst_1")?.content == "<div>html</div>\n")
        // Made simple again on the web, it is edited here again.
        await site.webEdits("pst_1") { $0.content = "Simple.\n" }
        #expect(try await again.open(again.remote[0]) == .editor(id))
        #expect(again.snapshots(id).count == 1)
        // And gone from the web, it is not forgotten here.
        await site.webEdits("pst_1") { $0.content = "<div>html</div>\n" }
        again.edit(id) { $0.document = Self.document("Shared", "Last words.") }
        await #expect(throws: SiteError.self) { try await again.save(id) }
        #expect(try again.useSites(id) == false)
        try await site.delete("pst_1")
        await again.refresh()
        #expect(again.records[id]?.conflict == .deleted)
    }

    @Test func aPostDeletedOnTheWebIsKeptHere() async throws {
        let library = try library()
        let id = await shared(library)
        try await site.delete("pst_1")
        library.edit(id) { $0.document = Self.document("Shared", "Still here.") }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(library.records[id]?.conflict == .deleted)
        #expect(library.records[id]?.document.plainText == "Still here.")
        library.keepBoth(id)
        try await library.save(id)
        #expect(await site.all.map(\.content) == ["Still here.\n"])
    }

    // MARK: Photos and videos

    @Test func uploadsPhotosThenShowsThem() async throws {
        let library = try library()
        let id = library.newPost()
        let asset = try library.add(try photo(), to: id)
        library.edit(id) { $0.document = PostDocument(title: "P", blocks: [.media(MediaBlock(kind: .image, asset: asset.id, caption: "A bench"))]) }
        try await library.save(id)
        #expect(await site.the("pst_1")?.content == "![A bench](/media/images/a/1.jpg)\n")
        #expect(library.progress.isEmpty)
    }

    @Test func aFailedUploadIsToldAndTriedAgain() async throws {
        let library = try library()
        await site.fail("image", .refused("photo.jpg could not be decoded"))
        let id = library.newPost()
        let asset = try library.add(try photo(), to: id)
        library.edit(id) { $0.document = PostDocument(title: "P", blocks: [.paragraph(Paragraph(.body, "Text")), .media(MediaBlock(kind: .image, asset: asset.id))]) }
        // The words are saved without it, which is not called saved.
        await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(library.failures[id]?.contains("could not be decoded") == true && library.saves[id] == nil)
        #expect(library.records[id]?.standing == .unsaved)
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
        try await library.save(id)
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
        library.close(id)
        await library.refresh()
        try await Task.sleep(for: .milliseconds(80))
        #expect(await site.the("pst_1")?.content == "One.\n")
        #expect(library.records[id]?.standing == .edited)
        try await library.showChanges(id)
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
        try await library.save(id)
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
        library.check(id)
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
