import Foundation
import Observation

/// Every post there is to see, and every project (Project.swift), which is
/// kept and saved as a post is, and the one place that changes them: kept on
/// this device first, then on the site.
///
/// What it promises:
/// - A change is on this device within half a second, signed in or not, and
///   stays through anything. Earlier copies are kept now and then, and
///   before something is lost or replaced (Snapshot).
/// - Nothing is saved to the site by itself: not on typing, leaving,
///   opening or coming back online. Save makes the post there or saves over
///   it. Publishing, changing a published post, unpublishing and emailing
///   are each asked for apart, happen once, and are never tried again by
///   themselves.
/// - Before saving over the site's copy it looks at it, and the save itself
///   is refused if the copy has changed since. When both sides have changed,
///   nothing is saved until the writer chooses.
@MainActor
@Observable
public final class Library {
    public private(set) var records: [UUID: PostRecord] = [:]
    /// The site's list, as last seen.
    public private(set) var remote: [PostSummary] = []
    public private(set) var catalogue: [CatalogueEntry] = []
    /// How much of each file has gone up, while it is going.
    public private(set) var progress: [UUID: Double] = [:]
    /// The posts being saved now, because their writer asked.
    public private(set) var saving: Set<UUID> = []
    /// Why a post's last save did not go through, until one does.
    public private(set) var failures: [UUID: String] = [:]
    /// Counts up when a post is saved.
    public private(set) var saves: [UUID: Int] = [:]
    public private(set) var isRefreshing = false
    /// Whether the site, when it was last looked at, could take a project.
    public private(set) var hasProjects = true
    /// What the last talk with the site came to, nil when it went well.
    public private(set) var trouble: SiteError?
    /// Counts up when a post is changed from outside its editor.
    public private(set) var reloads: [UUID: Int] = [:]
    /// Why a post could not be written to this device, which matters more
    /// than anything else here.
    public private(set) var diskProblem: String?
    public private(set) var access: Access?

    public let site: URL
    public let store: PostStore
    @ObservationIgnored public let api: SiteAPI
    @ObservationIgnored private let accessStore: AccessStore

    @ObservationIgnored private var unsaved: Set<UUID> = []
    @ObservationIgnored private var writing: Task<Void, Never>?
    @ObservationIgnored private var running: [UUID: Task<Void, Error>] = [:]

    /// How often a post being written is copied.
    @ObservationIgnored public var snapshotEvery: TimeInterval = 5 * 60
    /// Since when each post has been written in without a copy.
    @ObservationIgnored private var since: [UUID: Date] = [:]
    /// Each post at its fullest since something was last taken out of it.
    @ObservationIgnored private var fullest: [UUID: (weight: Int, record: PostRecord, isCopied: Bool)] = [:]

    public init(site: URL, store: PostStore, access accessStore: AccessStore, api: SiteAPI? = nil) {
        self.site = site
        self.store = store
        self.accessStore = accessStore
        self.api = api ?? MCPClient(site: site) { accessStore.read().flatMap { $0.isLive ? $0.token : nil } }
        access = accessStore.read()
        let loaded = store.load()
        records = Dictionary(uniqueKeysWithValues: loaded.records.map { ($0.id, $0) })
        if !loaded.unreadable.isEmpty { diskProblem = "\(loaded.unreadable.count) \(loaded.unreadable.count == 1 ? "post" : "posts") on this device could not be read. The files are kept." }
        remote = store.cached([PostSummary].self, "posts") ?? []
        catalogue = store.cached([CatalogueEntry].self, "widgets") ?? []
    }

    public var isSignedIn: Bool { access?.isLive == true }
    /// Signed in once, and it ran out or was taken away.
    public var needsSignIn: Bool { access != nil && (!isSignedIn || trouble == .signedOut) }

    // MARK: On this device

    /// A new post to write in, or a new project. It takes no room until
    /// something is in it.
    public func newPost(document: PostDocument = PostDocument(), isProject: Bool = false) -> UUID {
        let record = PostRecord(document: document, details: PostDetails(project: isProject ? ProjectFacts() : nil))
        records[record.id] = record
        if !record.isBlank { keep(record.id) }
        return record.id
    }

    /// Changes a post as its writer does.
    public func edit(_ id: UUID, _ change: (inout PostRecord) -> Void) {
        guard var record = records[id] else { return }
        change(&record)
        guard record != records[id] else { return }
        record.modified = Date()
        record.refusal = nil
        if remember(records[id]!, before: record) { record.snapped = record.modified }
        records[id] = record
        keep(id)
    }

    /// Changes what the app knows about a post, not what was written.
    private func note(_ id: UUID, _ change: (inout PostRecord) -> Void) {
        guard var record = records[id] else { return }
        change(&record)
        guard record != records[id] else { return }
        records[id] = record
        keep(id)
    }

    private func keep(_ id: UUID) {
        unsaved.insert(id)
        writeSoon(.milliseconds(400))
    }

    private func writeSoon(_ delay: Duration) {
        guard writing == nil else { return }
        writing = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.flush()
        }
    }

    /// Writes everything not yet written, now.
    public func flush() {
        writing?.cancel()
        writing = nil
        for id in unsaved {
            guard let record = records[id] else { unsaved.remove(id); continue }
            do {
                if record.isBlank, record.assets.isEmpty { try store.delete(id) } else { try store.save(record) }
                unsaved.remove(id)
                diskProblem = nil
            } catch {
                diskProblem = "This post could not be saved on this device: \(error.localizedDescription)"
            }
        }
        // Room may be made, with no more typed to try it on.
        if !unsaved.isEmpty { writeSoon(.seconds(5)) }
    }

    /// The writer has left a post: it is written here, files it no longer
    /// uses go, and so does the post if there is nothing in it.
    public func close(_ id: UUID) {
        since[id] = nil
        fullest[id] = nil
        guard let record = records[id] else { return }
        if record.isBlank {
            records[id] = nil
            unsaved.remove(id)
            try? store.delete(id)
            return
        }
        let used = Set(record.document.media.compactMap(\.asset) + [record.details.image?.asset].compactMap { $0 })
        if running[id] == nil { note(id) { $0.assets = $0.assets.filter { used.contains($0.key) } } }
        flush()
        if let record = records[id] { store.tidy(record) }
    }

    /// Keeps a photo or video with a post, copied from [file].
    public func add(_ intake: MediaIntake, to id: UUID) throws -> MediaAsset {
        try store.keep(intake.file, named: intake.asset.file, in: id)
        note(id) { $0.assets[intake.asset.id] = intake.asset }
        return intake.asset
    }

    /// Forgets a post on this device only.
    public func discard(_ id: UUID) {
        running.removeValue(forKey: id)?.cancel()
        records[id] = nil
        unsaved.remove(id)
        failures[id] = nil
        since[id] = nil
        fullest[id] = nil
        try? store.delete(id)
    }

    // MARK: Earlier copies, on this device

    /// Copies [old], which is about to become [new], when it is time to:
    /// what an earlier sitting left, every few minutes after that, and what
    /// was there before a good part of it is taken out. Says whether it did.
    /// The page is written either way, so one that cannot be made is passed
    /// over.
    private func remember(_ old: PostRecord, before new: PostRecord) -> Bool {
        let id = old.id, now = Date(), was = old.document.weight, left = new.document.weight
        var copy: (PostRecord, Snapshot.Reason)?
        if since[id].map({ now.timeIntervalSince($0) >= snapshotEvery }) ?? (old.link != nil || !old.document.isEmpty) { copy = (old, .writing) }
        if since[id] == nil || copy != nil { since[id] = now }

        let full = fullest[id] ?? (was, old, false), gone = full.weight - left
        if left > was {
            if gone <= 0 { fullest[id] = (left, new, false) }
        } else if left < was {
            if full.isCopied {
                // Once is enough, until there is more again.
                fullest[id] = (left, new, true)
            } else if gone >= 200 || (gone >= 20 && left * 2 < full.weight) {
                copy = (full.record, .clearing)
                fullest[id] = (left, new, true)
            }
        }
        guard let (record, reason) = copy else { return false }
        return (try? snapshot(record, reason)) == true
    }

    /// Keeps a copy of [record] here, unless the site or the latest copy has
    /// the same. Says whether it did.
    @discardableResult
    private func snapshot(_ record: PostRecord, _ reason: Snapshot.Reason) throws -> Bool {
        guard !record.document.isEmpty, record.link == nil || record.isUnsaved, store.lastSnapshot(record.id)?.saysTheSame(as: record) != true else { return false }
        try store.keep(Snapshot(record, reason), in: record.id)
        return true
    }

    /// Keeps what is here now before something takes its place, or throws,
    /// and then nothing should.
    private func protect(_ id: UUID) throws {
        guard let record = records[id] else { return }
        do {
            if try snapshot(record, .replacing) { note(id) { $0.snapped = Date() } }
        } catch {
            throw SiteError.refused("What you have here could not be kept first, so nothing was changed. \(error.localizedDescription)")
        }
    }

    /// The post's earlier copies on this device, newest first.
    public func snapshots(_ id: UUID) -> [Snapshot] { store.snapshots(id) }

    /// Puts an earlier copy back in the post, on this device alone: Save is
    /// still the writer's to press. What was there is kept as a copy too.
    public func recover(_ snapshot: Snapshot, in id: UUID) throws {
        guard records[id] != nil else { return }
        try protect(id)
        note(id) {
            $0.document = snapshot.document
            // Who can find a published post is its readers' already.
            let unlisted = $0.isPublished ? $0.details.unlisted : snapshot.details.unlisted
            // A copy from before there were colors says nothing of this one.
            let accent = snapshot.details.accent ?? $0.details.accent
            // Its links are as they are now: they may have been changed from
            // the other side since.
            let links = $0.details.links
            $0.details = snapshot.details
            $0.details.unlisted = unlisted
            $0.details.accent = accent
            $0.details.links = links
            // A photo that has gone up since has its address.
            $0.assets.merge(snapshot.assets) { have, _ in have }
            $0.modified = Date()
            $0.refusal = nil
        }
        since[id] = nil
        fullest[id] = nil
        reloads[id, default: 0] += 1
        flush()
    }

    /// Makes an earlier copy a new post of its own here, with its photos,
    /// leaving the one it was of alone.
    public func openCopy(_ snapshot: Snapshot, of id: UUID) throws -> UUID {
        var record = PostRecord(document: snapshot.document, details: snapshot.details)
        record.details.slug = ""
        for asset in snapshot.assets.values {
            let file = store.url(of: asset, in: id)
            if FileManager.default.fileExists(atPath: file.path) { try store.keep(file, named: asset.file, in: record.id) }
        }
        record.assets = snapshot.assets
        records[record.id] = record
        keep(record.id)
        flush()
        return record.id
    }

    // MARK: Signing in and out

    public func signIn(_ access: Access) throws {
        try accessStore.write(access)
        self.access = access
        trouble = nil
    }

    public func signOut() async {
        if let access { await OAuthClient(site: site).revoke(access) }
        try? accessStore.write(nil)
        access = nil
        trouble = nil
        remote = []
        store.forgetSite()
        store.cache(catalogue, "widgets")
    }

    // MARK: Keeping up with the site

    /// Looks at the site's posts and widgets, and takes in what was saved
    /// there from somewhere else. Saves nothing.
    public func refresh() async {
        guard isSignedIn, !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        do {
            var posts: [PostSummary] = []
            while true {
                let page = try await api.posts(offset: posts.count, limit: 200)
                posts += page.posts
                if page.posts.isEmpty || posts.count >= page.total { break }
            }
            hasProjects = true
            if let projects = try await api.projects() { posts += projects } else {
                // A site from before there were any: what was seen of them
                // stays, and none is taken for gone.
                hasProjects = false
                posts += remote.filter { $0.project != nil }
            }
            remote = posts
            store.cache(posts, "posts")
            catalogue = try await api.widgets()
            store.cache(catalogue, "widgets")
            trouble = nil
        } catch {
            note(error)
            return
        }
        for record in records.values where record.shelved == true && !remote.contains(where: { $0.id == record.link?.post.id }) {
            // The site's is gone, so this is the only one there is.
            note(record.id) { $0.shelved = nil; $0.conflict = .deleted }
        }
        for record in records.values where record.shelved != true && (hasProjects || !record.isProject) {
            let summary = record.link.flatMap { link in remote.first { $0.id == link.post.id } }
            let isStale = record.link.map { link in summary == nil || summary!.published != link.post.published || summary!.unlisted != link.post.unlisted || summary!.title != link.post.title || summary!.slug != link.post.slug || summary!.tags != link.post.tags || !Self.same(summary!.editedAt, link.post.editedAt) || link.post.accent == nil || (summary!.accent != nil && summary!.accent != link.post.accent) } ?? false
            if isStale || record.attempt != nil { check(record.id) }
            if !record.unready.isEmpty { Task { await checkVideos(record.id) } }
        }
    }

    /// Looks whether a post was saved from somewhere else, or whether a save
    /// from here whose answer was lost went through. Saves nothing.
    public func check(_ id: UUID) {
        guard isSignedIn, let record = records[id], record.conflict == nil, record.link != nil || record.attempt != nil else { return }
        Task {
            do {
                try await alone(id) { try await self.look(id) }
                if records[id]?.standing == .saved { failures[id] = nil }
            } catch { note(error) }
        }
    }

    private static func same(_ date: Date, _ text: String) -> Bool {
        (try? JSONDecoder.site.decode([Date].self, from: Data("[\"\(text)\"]".utf8)))?.first.map { abs($0.timeIntervalSince(date)) < 0.0005 } ?? false
    }

    private func note(_ error: Error) {
        if let error = error as? SiteError { trouble = error.cause }
    }

    /// Asks how the videos still being converted are doing.
    public func checkVideos(_ id: UUID) async {
        for asset in records[id]?.unready ?? [] where asset.video?.status != .failed {
            guard let path = asset.path, let status = try? await api.videoStatus(path) else { continue }
            note(id) {
                $0.assets[asset.id]?.video = status
                if let w = status.width, let h = status.height { $0.assets[asset.id]?.width = w; $0.assets[asset.id]?.height = h }
            }
        }
    }

    // MARK: Saving

    /// Saves the post to the site as a draft, because its writer asked:
    /// makes it there the first time. What is typed meanwhile stays unsaved
    /// here. Throws unless all of it is there, and says why; asking again
    /// is always safe. A published post is refused, since readers would see
    /// it: that is publish(_:).
    public func save(_ id: UUID) async throws {
        guard isSignedIn else { throw fail(id, .signedOut) }
        guard let record = records[id], record.isWritten || record.link != nil else { return }
        guard !record.isPublished else { throw SiteError.refused("It is published, so readers would see this. Update it instead.") }
        flush()
        do {
            try await alone(id) {
                self.saving.insert(id)
                defer { self.saving.remove(id) }
                try await self.commit(id, publicly: false)
                guard let record = self.records[id] else { return }
                if let conflict = record.conflict { throw SiteError.refused(conflict == .deleted ? "It was deleted from the site. It is still here, to save as a new draft." : "It was saved somewhere else since you last had it here. Choose which version to keep.") }
                if record.isPublished, record.isUnsaved { throw SiteError.refused("It was published somewhere else, so nothing was saved. Save again to show readers your changes.") }
                if let why = Self.missing(record) { throw SiteError.refused(why) }
            }
            failures[id] = nil
            trouble = nil
            saves[id, default: 0] += 1
        } catch let error as SiteError { throw fail(id, error) }
    }

    /// Which photos and videos the site would not take, and why; nil for
    /// none.
    private static func missing(_ record: PostRecord) -> String? {
        let failed = record.waiting.filter { $0.failure != nil }
        guard let first = failed.first else { return nil }
        if failed.count == 1 { return "Your words were saved, but \(record.name(of: first.id)) was not. \(first.failure!)" }
        let shown = failed.prefix(3).map { let name = record.name(of: $0.id); return "\(name.prefix(1).uppercased() + name.dropFirst()): \($0.failure!)" }
        return "Your words were saved, but \(failed.count) \(failed.contains { $0.kind == .video } ? "photos and videos" : "photos") were not.\n\(shown.joined(separator: "\n"))\(failed.count > 3 ? "\nAnd \(failed.count - 3) more." : "")"
    }

    /// Keeps why a save did not go through, to be shown until one does.
    private func fail(_ id: UUID, _ error: SiteError) -> SiteError {
        failures[id] = error.localizedDescription
        note(error)
        return error
    }

    /// One thing at a time for each post.
    private func alone(_ id: UUID, _ work: @escaping @MainActor () async throws -> Void) async throws {
        while let task = running[id] { _ = try? await task.value }
        let task = Task {
            // Cleared by the work itself, so nobody waiting sees it done and
            // still here.
            defer { running[id] = nil }
            try await work()
        }
        running[id] = task
        try await task.value
    }

    private func commit(_ id: UUID, publicly: Bool) async throws {
        guard let record = records[id], record.conflict == nil else { return }
        let color = record.fields.accent
        if record.link == nil { try await create(id) } else { try await look(id) }
        guard let record = records[id], record.conflict == nil, publicly || !record.isPublished else { return }
        try await upload(id, isPublic: publicly)
        try await finish(id)
        try seeColor(id, color)
    }

    /// Saves the words once the photos are up, and says so if it is only
    /// that which fails.
    private func finish(_ id: UUID) async throws {
        do { try await update(id) } catch let error as SiteError {
            let isUp = records[id]?.document.media.contains { $0.asset.flatMap { records[id]?.assets[$0]?.path } != nil } == true
            if !isUp || error == .signedOut { throw error }
            throw SiteError.lastStep(error)
        }
    }

    /// Stops at a [color] that was asked for and passed over: a site from
    /// before its API took them saves the rest and says nothing of it, and
    /// its answer has the color it had.
    private func seeColor(_ id: UUID, _ color: String?) throws {
        guard let color, let record = records[id], record.conflict == nil, record.accent == color, record.fields.accent != nil else { return }
        throw SiteError.refused("The accent color was not saved. The site is older than this app, and cannot take one from it yet.")
    }

    /// Makes the post on the site, as a draft.
    private func create(_ id: UUID) async throws {
        guard let record = records[id] else { return }
        if try await isMade(id) { return }
        let wanted = record.wantedSlug
        for n in 1...20 {
            guard var fields = records[id]?.fields else { return }
            let slug = n == 1 ? wanted : "\(wanted)-\(n)"
            fields.slug = slug
            note(id) { $0.attempt = .init(fields: fields, creating: slug) }
            flush()
            do {
                return settle(id, try await api.create(fields), fields)
            } catch SiteError.refused(let why) {
                note(id) { $0.attempt = nil }
                // One the writer asked for is theirs to change.
                guard why.contains("already has the slug"), record.details.slug.isEmpty else { throw refuse(id, why) }
            }
        }
        throw refuse(id, "Others with this title already use every address tried. Give it one in its details.")
    }

    /// Whether the site did make the post when it was asked before and the
    /// answer never came.
    private func isMade(_ id: UUID) async throws -> Bool {
        guard let attempt = records[id]?.attempt, let slug = attempt.creating, let found = try await find(slug, isProject: attempt.fields.project != nil), !found.published, attempt.fields.isSaved(in: found) else { return false }
        settle(id, found, attempt.fields)
        return true
    }

    /// What has the id, or the address, which a post and a project may share.
    private func find(_ slugOrID: String, isProject: Bool? = nil) async throws -> SitePost? {
        do { return try await api.post(slugOrID, isProject: isProject ?? SitePost.isProject(slugOrID)) } catch SiteError.refused(let why) {
            if why == MCPClient.older { throw SiteError.refused(why) }
            return nil
        }
    }

    private func refuse(_ id: UUID, _ why: String) -> SiteError {
        note(id) { $0.refusal = why }
        return .refused(why)
    }

    /// The site has [post], as [fields] asked.
    private func settle(_ id: UUID, _ post: SitePost, _ fields: PostFields) {
        var sent = fields
        sent.slug = nil
        sent.accent = nil
        (sent.link, sent.unlink) = (nil, nil)
        note(id) {
            // What it is linked to is the site's again, unless it was changed
            // here meanwhile.
            if let links = $0.details.links, Set(links) == Set((post.links ?? []).map(\.id)) { $0.details.links = nil }
            // A color that was not changed here is the site's, whatever that
            // is by now.
            if fields.accent == nil, $0.details.accent == $0.link?.post.accent { $0.details.accent = post.accent }
            $0.link = SiteLink(post: post, sent: sent)
            $0.attempt = nil
            $0.refusal = nil
        }
        flush()
        list(post)
    }

    /// Shows [post] in the site's list as it is now.
    private func list(_ post: SitePost) {
        func date(_ s: String) -> Date { (try? JSONDecoder.site.decode([Date].self, from: Data("[\"\(s)\"]".utf8)))?.first ?? Date() }
        let summary = PostSummary(id: post.id, slug: post.slug, title: post.title, published: post.published, unlisted: post.unlisted, date: date(post.date), editedAt: date(post.editedAt), tags: post.tags, summary: post.summary.isEmpty ? opening(post.content) : post.summary, accent: post.accent, project: post.project)
        if let i = remote.firstIndex(where: { $0.id == post.id }) { remote[i] = summary } else { remote.insert(summary, at: 0) }
        store.cache(remote, "posts")
    }

    /// A post's first words, until the site says its own.
    private func opening(_ content: String) -> String {
        MarkdownReader.read(content).map { String($0.plainText.prefix(200)) } ?? ""
    }

    /// Looks at the site's copy, and takes in or stops at what changed there.
    private func look(_ id: UUID) async throws {
        guard let link = records[id]?.link else { _ = try await isMade(id); return }
        guard let now = try await find(link.post.id) else {
            note(id) { $0.conflict = .deleted }
            return
        }
        guard let record = records[id], let link = record.link else { return }
        if now.updatedAt == link.post.updatedAt {
            // Nothing is new but what this app did not know to keep, and its
            // links, which the other side may have changed.
            if link.post.accent == nil || link.post.links != now.links { note(id) { $0.take(now) } }
            return
        }
        if let attempt = record.attempt, attempt.creating == nil, attempt.fields.isSaved(in: now) {
            // This device's own save, whose answer never came.
            return settle(id, now, attempt.fields)
        }
        if record.waiting.isEmpty, record.fields.isSaved(in: now) { return settle(id, now, record.fields) }
        if now.saysTheSame(as: link.post) {
            note(id) {
                if $0.details.unlisted == $0.link!.sent.unlisted { $0.details.unlisted = now.unlisted }
                $0.link!.sent.unlisted = now.unlisted
                $0.take(now)
            }
            return list(now)
        }
        guard !record.isChanged, record.waiting.isEmpty, take(now, into: id) else {
            note(id) { $0.conflict = .changed(now) }
            return
        }
    }

    /// Makes the post on this device what the site has, if this app can hold
    /// it exactly.
    @discardableResult
    private func take(_ post: SitePost, into id: UUID) -> Bool {
        guard let record = records[id], let opened = opened(post, id: id, assets: record.assets) else { return false }
        note(id) {
            $0.document = opened.document
            $0.details = opened.details
            $0.link = opened.link
            $0.conflict = nil
            $0.attempt = nil
            $0.refusal = nil
            $0.shelved = nil
        }
        failures[id] = nil
        since[id] = nil
        fullest[id] = nil
        reloads[id, default: 0] += 1
        flush()
        list(post)
        return true
    }

    /// The site's [post] as a post here, or nil if this app would change it
    /// by saving it.
    private func opened(_ post: SitePost, id: UUID, assets: [UUID: MediaAsset] = [:]) -> PostRecord? {
        let definitions = catalogue.map(\.definition) + records.values.flatMap { $0.document.widgets.compactMap(\.definition) }
        guard var document = MarkdownReader.read(post.content, title: post.title, definitions: definitions) else { return nil }
        // Files already here are used again.
        let byPath = Dictionary(assets.values.compactMap { a in a.path.map { ($0, a.id) } }, uniquingKeysWith: { a, _ in a })
        document.blocks = document.blocks.map { block in
            block.with(block.items.map {
                var m = $0
                m.asset = m.path.flatMap { byPath[$0] }
                return m
            }) ?? block
        }
        var record = PostRecord(id: id, document: document, details: PostDetails(summary: post.summary, tags: post.tags, image: post.image.isEmpty ? nil : .init(asset: byPath[post.image], path: post.image), unlisted: post.unlisted, accent: post.accent, project: post.project))
        record.assets = assets
        record.link = SiteLink(post: post, sent: PostFields(title: "", content: ""))
        if record.fields.slug != nil { record.details.slug = post.slug }
        var sent = record.fields
        sent.slug = nil
        record.link!.sent = sent
        // The newline at its end may differ, which is nothing.
        return sent.isSaved(in: post) || MarkdownReader.trimmedEnd(sent.content) == MarkdownReader.trimmedEnd(post.content) ? record : nil
    }

    /// Sends what is not on the site yet, each written down as it gets there,
    /// so that none is sent again. With [isPublic], one too large stops it,
    /// before readers would see the post without.
    private func upload(_ id: UUID, isPublic: Bool) async throws {
        for asset in records[id]?.waiting ?? [] {
            guard let name = records[id]?.name(of: asset.id) else { return }
            let file = store.url(of: asset, in: id), post = records[id]?.link?.post.id
            let report: @Sendable (Double) -> Void = { [weak self] value in Task { @MainActor in self?.went(asset.id, value) } }
            progress[asset.id] = 0
            defer { progress[asset.id] = nil }
            do {
                guard FileManager.default.fileExists(atPath: file.path) else { throw SiteError.refused("Its file is no longer on this device. Add it again.") }
                let path: String
                switch asset.kind {
                case .image: path = try await send(asset, file, post: post, progress: report)
                case .video: path = try await api.uploadVideo(file, contentType: asset.contentType, name: asset.file, post: post, progress: report)
                }
                note(id) {
                    $0.assets[asset.id]?.path = path
                    $0.assets[asset.id]?.failure = nil
                    if asset.kind == .video { $0.assets[asset.id]?.video = VideoStatus(path: path, status: .processing) }
                }
                flush()
            } catch let error as SiteError {
                // The site knows it by the name of its file, or of a copy,
                // which says nothing to its writer.
                let file = NSRegularExpression.escapedPattern(for: (asset.file as NSString).deletingPathExtension) + "\\.\\w+"
                let why = error.localizedDescription.replacingOccurrences(of: file, with: "The \(asset.kind == .video ? "video" : "photo")", options: .regularExpression)
                note(id) { $0.assets[asset.id]?.failure = why }
                switch error {
                // One the site will not take does not hold up the rest.
                case .refused: continue
                case .tooLarge where !isPublic: continue
                case .signedOut: throw error
                default: throw SiteError.upload(name, error)
                }
            }
        }
    }

    /// Sends a photo as it is, or if that is more than the site takes, a
    /// smaller copy of it, and if that is too, a smaller one still: three
    /// tries at most, and then it says so.
    private func send(_ asset: MediaAsset, _ file: URL, post: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String {
        var limit = MediaIntake.maxImageBytes, left = 3
        while true {
            let copy = try await UploadCopy.of(asset, file, under: limit)
            defer { copy.discard() }
            try Task.checkCancellation()
            left -= 1
            do { return try await api.uploadImage(copy.file, contentType: copy.contentType, name: copy.name, post: post, progress: progress) } catch SiteError.tooLarge {
                guard left > 0 else { throw SiteError.tooLarge(UploadCopy.Trouble.stillTooLarge.words) }
                limit = min(copy.bytes / 2, left == 2 ? 8 * 1024 * 1024 : 2 * 1024 * 1024)
            }
        }
    }

    private func went(_ asset: UUID, _ share: Double) {
        if progress[asset] != nil { progress[asset] = share }
    }

    private func update(_ id: UUID) async throws {
        guard let record = records[id], let link = record.link, record.isChanged else { return }
        var fields = record.fields
        let wanted = fields.slug
        for n in 1...20 {
            if n > 1 { fields.slug = "\(wanted!)-\(n)" }
            note(id) { $0.attempt = .init(fields: fields) }
            flush()
            do {
                return settle(id, try await api.update(link.post.id, fields, expectedUpdatedAt: link.post.updatedAt), fields)
            } catch SiteError.refused(let why) {
                note(id) { $0.attempt = nil }
                if let now = try await find(link.post.id), now.updatedAt != link.post.updatedAt {
                    note(id) { $0.conflict = .changed(now) }
                    return
                }
                if wanted != nil, why.contains("already has the slug"), record.details.slug.isEmpty { continue }
                throw refuse(id, why)
            }
        }
    }

    // MARK: When both sides changed

    /// Keeps both: what is here becomes a draft of its own, for its writer
    /// to save, and the site's is left alone.
    public func keepBoth(_ id: UUID) {
        guard let record = records[id], record.conflict != nil else { return }
        // The post here goes on as the new draft, so its editor, files and
        // undo are as they were.
        note(id) {
            $0.details.links = record.links.isEmpty ? nil : record.links
            $0.link = nil
            $0.attempt = nil
            $0.conflict = nil
            $0.refusal = nil
            $0.newsletterAsked = nil
            if record.link != nil, !$0.details.slug.isEmpty { $0.details.slug = "" }
            $0.details.accent = record.accent
        }
        failures[id] = nil
        flush()
    }

    /// Takes the site's version in place of what is here, which is kept as
    /// an earlier copy first. True when it can be edited here; else it is
    /// the reader's to show.
    public func useSites(_ id: UUID) throws -> Bool {
        guard case .changed(let post)? = records[id]?.conflict else { return false }
        try protect(id)
        if take(post, into: id) { return true }
        if records[id]?.snapped == nil { discard(id) } else {
            note(id) {
                $0.shelved = true
                $0.take(post)
                $0.conflict = nil
                $0.attempt = nil
            }
            failures[id] = nil
            flush()
        }
        list(post)
        return false
    }

    /// Saves what is here over the site's version, as the writer has said
    /// to. For a published post, readers see it at once.
    public func replaceSites(_ id: UUID) async throws {
        guard case .changed(let post)? = records[id]?.conflict else { return }
        note(id) {
            $0.take(post)
            // Whatever it says now is a change from what the site has.
            $0.link!.sent = PostFields(title: "\u{0}", content: "")
            $0.conflict = nil
        }
        try await alone(id) {
            try await self.look(id)
            guard self.records[id]?.conflict == nil else { return }
            try await self.upload(id, isPublic: true)
            let color = self.records[id]?.fields.accent
            try await self.finish(id)
            try self.seeColor(id, color)
        }
        if records[id]?.conflict != nil { throw SiteError.refused("It changed on the site again just now.") }
        failures[id] = nil
        saves[id, default: 0] += 1
    }

    // MARK: The site's versions

    /// The post's saved versions on the site, newest first: those before the
    /// one numbered [before].
    public func revisions(_ post: String, before: Int? = nil) async throws -> RevisionList { try await api.revisions(post, before: before) }

    /// One of them in full, and what restoring it would do now.
    public func revision(_ post: String, _ number: Int) async throws -> Revision { try await api.revision(post, number) }

    /// The site's [post] as this device has it to edit, if it does.
    public func record(of post: String) -> PostRecord? { records.values.first { $0.link?.post.id == post && $0.shelved != true } }

    /// What is kept here of a post read from the site, for its earlier
    /// copies.
    public func shelved(_ post: String) -> UUID? { records.values.first { $0.link?.post.id == post && $0.shelved == true }?.id }

    /// Whether this app can edit the version exactly as it is.
    public func canEdit(_ version: Revision) -> Bool {
        opened(SitePost(id: "", slug: version.slug, title: version.title, content: version.content, summary: version.summary, tags: version.tags, image: version.image, unlisted: version.unlisted, accent: version.accent, project: version.project), id: UUID()) != nil
    }

    /// Brings a version of the post back, on the site and here, because its
    /// writer asked having seen what it changes. What is here unsaved is
    /// kept as an earlier copy first; what the site had is the version
    /// before. For a published post readers see it at once.
    @discardableResult
    public func restore(_ version: Revision, of post: String) async throws -> SitePost {
        guard isSignedIn else { throw SiteError.signedOut }
        guard let id = record(of: post)?.id else {
            let now = try await askToRestore(version, of: post)
            store.cache(now, "post-\(now.id)")
            list(now)
            return now
        }
        guard records[id]?.conflict == nil else { throw SiteError.refused("It was saved somewhere else. Choose which version to keep first.") }
        guard canEdit(version) else { throw SiteError.refused("This app can’t edit that version. Restore it on the web.") }
        try protect(id)
        var restored: SitePost?
        try await alone(id) {
            let now = try await self.askToRestore(version, of: post)
            restored = now
            // Anything written while it was asking is kept too, or else both
            // are, for the writer to choose.
            let isKept = (try? self.protect(id)) != nil
            if !isKept || !self.take(now, into: id) { self.note(id) { $0.conflict = .changed(now) } }
        }
        guard let restored else { throw SiteError.unanswered }
        saves[id, default: 0] += 1
        return restored
    }

    /// Asks again once when no answer comes: the site does it once however
    /// often it is asked.
    private func askToRestore(_ version: Revision, of post: String) async throws -> SitePost {
        let ask = { try await self.api.restore(post, version.revision, expectedUpdatedAt: version.restore.expectedUpdatedAt) }
        do {
            do { return try await ask() } catch SiteError.unanswered { return try await ask() }
        } catch SiteError.refused(let why) where why.contains("has changed since") {
            throw SiteError.refused("It was saved somewhere else just now, so nothing was restored. Look at what this changes again.")
        }
    }

    // MARK: What readers see

    /// Why a post cannot go out yet, or nil.
    public func obstacle(_ id: UUID) -> String? {
        guard let record = records[id] else { return "This is gone." }
        if !isSignedIn { return "Sign in to the site first." }
        if record.conflict != nil { return "It changed on the site. Choose which version to keep first." }
        if record.document.title.allSatisfy(\.isWhitespace) { return "Give it a title first." }
        if let project = record.details.project {
            if let why = project.tidied.problem { return why }
            // A photo or a sentence is a finished one.
            if record.markdown.isEmpty, record.waiting.isEmpty, record.details.image == nil, record.fields.summary.isEmpty { return "Give it a photo or a sentence first." }
        } else if record.markdown.isEmpty, record.waiting.isEmpty { return "Write something first." }
        if record.unready.contains(where: { $0.video?.status == .failed }) { return "The site could not convert one of its videos. Take it out or add it again." }
        return nil
    }

    /// Shows readers the changes to a published post. One unpublished
    /// somewhere else meanwhile is saved and stays a draft.
    public func showChanges(_ id: UUID) async throws {
        try await letOut(id, publishing: false)
    }

    /// Publishes a draft, with what is unsaved in it.
    public func publish(_ id: UUID) async throws {
        try await letOut(id, publishing: true)
    }

    private func letOut(_ id: UUID, publishing: Bool) async throws {
        if let why = obstacle(id) { throw SiteError.refused(why) }
        flush()
        try await alone(id) {
            self.saving.insert(id)
            defer { self.saving.remove(id) }
            try await self.commit(id, publicly: true)
            guard let record = self.records[id], let link = record.link else { return }
            if record.conflict != nil { throw SiteError.refused("It changed on the site. Choose which version to keep first.") }
            if let failed = record.waiting.first { throw SiteError.upload(record.name(of: failed.id), .refused(failed.failure ?? "")) }
            if record.isChanged { throw SiteError.refused("It changed while it was being saved. Try again.") }
            self.failures[id] = nil
            self.saves[id, default: 0] += 1
            guard !link.post.published else { return }
            guard publishing else { throw SiteError.refused("It was unpublished somewhere else, so your changes were saved to it as a draft. Readers do not see it.") }
            let post = try await self.once(link.post.id, { $0.published }) { try await self.api.publish(link.post.id) }
            self.note(id) { $0.take(post) }
            self.flush()
            self.list(post)
        }
    }

    public func unpublish(_ id: UUID) async throws {
        try await alone(id) {
            try await self.look(id)
            guard let link = self.records[id]?.link, self.records[id]?.conflict == nil else { throw SiteError.refused("It changed on the site. Choose which version to keep first.") }
            let post = try await self.once(link.post.id, { !$0.published }) { try await self.api.unpublish(link.post.id) }
            self.note(id) { $0.take(post) }
            self.flush()
            self.list(post)
        }
    }

    /// Lists or unlists a published post by itself, leaving any edits to it
    /// unsaved.
    public func setUnlisted(_ id: UUID, _ unlisted: Bool) async throws {
        guard isSignedIn else { throw SiteError.signedOut }
        try await alone(id) {
            guard let link = self.records[id]?.link else { return }
            let post = try await self.once(link.post.id, { $0.unlisted == unlisted }) { try await self.api.setUnlisted(link.post.id, unlisted) }
            self.note(id) {
                // Only what was asked is taken from the answer, so a change
                // made on the site meanwhile is still found.
                $0.details.unlisted = unlisted
                $0.link!.sent.unlisted = unlisted
                if post.saysTheSame(as: $0.link!.post) { $0.take(post) }
            }
            self.flush()
            self.list(post)
        }
    }

    /// Asks for something once. If the answer never comes, it looks whether
    /// it happened rather than asking again.
    private func once(_ post: String, _ happened: (SitePost) -> Bool, _ ask: () async throws -> SitePost) async throws -> SitePost {
        do { return try await ask() } catch SiteError.unanswered {
            if let now = try? await find(post), happened(now) { return now }
            throw SiteError.unanswered
        }
    }

    /// Deletes a post from the site and from here.
    public func deleteEverywhere(_ id: UUID) async throws {
        guard let link = records[id]?.link else { return discard(id) }
        try await alone(id) {
            do { try await self.api.delete(link.post.id) } catch SiteError.refused {
                // Already gone is what was wanted.
                if try await self.find(link.post.id) != nil { throw SiteError.refused("The site did not delete it.") }
            }
        }
        remote.removeAll { $0.id == link.post.id }
        store.cache(remote, "posts")
        discard(id)
    }

    // MARK: The newsletter

    public func newsletterStatus(_ id: UUID) async throws -> NewsletterStatus {
        guard let link = records[id]?.link else { throw SiteError.refused("Publish it first.") }
        let status = try await api.newsletterStatus(link.post.id)
        if status.sent != nil { note(id) { $0.newsletterAsked = nil } }
        return status
    }

    /// Who would get it and what they would read. Sends nothing.
    public func newsletterPreview(_ id: UUID) async throws -> NewsletterResult {
        guard let link = records[id]?.link else { throw SiteError.refused("Publish it first.") }
        return try await api.newsletter(link.post.id, dryRun: true)
    }

    /// Emails the post to everyone subscribed. Asked for once: whatever
    /// happens it is not tried again, and an answer that never comes is told
    /// as that.
    public func sendNewsletter(_ id: UUID) async throws -> NewsletterResult {
        guard let record = records[id], let link = record.link, link.post.published else { throw SiteError.refused("Publish it first.") }
        guard record.newsletterAsked == nil else { throw SiteError.refused("It was already asked for. See what the site says before asking again.") }
        note(id) { $0.newsletterAsked = Date() }
        flush()
        do {
            let result = try await api.newsletter(link.post.id, dryRun: false)
            note(id) { $0.newsletterAsked = nil }
            flush()
            return result
        } catch let error as SiteError {
            switch error {
            // It never left, or was turned down.
            case .offline, .refused, .signedOut, .tooLarge: note(id) { $0.newsletterAsked = nil }
            case .unanswered, .trouble, .upload, .lastStep: break
            }
            flush()
            throw error
        }
    }

    /// The site has been asked and has no send on record, so it can be asked
    /// for again.
    public func newsletterWasNotSent(_ id: UUID) {
        note(id) { $0.newsletterAsked = nil }
    }

    // MARK: Reading

    public enum Opened: Hashable, Sendable {
        case editor(UUID)
        /// To read, with editing left to the web.
        case reader(SitePost)
    }

    /// Opens one of the site's posts: a draft this app can hold exactly is
    /// edited here, anything else is read. A project is edited here published
    /// too, as what was made is added to over the years; saving that asks
    /// first, as any change readers see does.
    public func open(_ summary: PostSummary) async throws -> Opened {
        if let here = record(of: summary.id) { return .editor(here.id) }
        do {
            let post = try await api.post(summary.id)
            store.cache(post, "post-\(post.id)")
            // One put aside before, with its earlier copies, is used again.
            let shelved = shelved(summary.id).flatMap { records[$0] }
            if !post.published || post.project != nil, var record = opened(post, id: shelved?.id ?? UUID(), assets: shelved?.assets ?? [:]) {
                // Opened twice at once, it is still one post.
                if let here = self.record(of: summary.id) { return .editor(here.id) }
                record.snapped = shelved?.snapped
                records[record.id] = record
                keep(record.id)
                return .editor(record.id)
            }
            return .reader(post)
        } catch {
            if let kept = store.cached(SitePost.self, "post-\(summary.id)") { return .reader(kept) }
            throw error
        }
    }

    /// A post as the site renders it, the last one seen when it cannot be
    /// asked. One with files that are only here (PreviewFiles) is asked for
    /// each time and never kept, as their addresses are good for one look;
    /// and the last one seen would be without them.
    public func rendered(_ post: SitePost) async throws -> String {
        struct Page: Codable { var updatedAt: String; var html: String }
        if post.content.contains("](\(PreviewFiles.scheme)://") { return try await api.preview(post.content).html }
        let kept = store.cached(Page.self, "page-\(post.id)")
        // Nor is one with a gallery as it was drawn before 2026-12-31.
        if let kept, kept.updatedAt == post.updatedAt, !kept.html.contains("video-pending"), !kept.html.contains("gallery__bar") { return kept.html }
        do {
            let html = try await api.preview(post.content).html
            store.cache(Page(updatedAt: post.updatedAt, html: html), "page-\(post.id)")
            return html
        } catch {
            if let kept { return kept.html }
            throw error
        }
    }
}
