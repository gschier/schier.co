import Foundation
import Observation

/// Every post there is to see, and the one place that changes them: kept on
/// this device first, then on the site.
///
/// What it promises:
/// - A change is on this device within half a second, signed in or not.
/// - Drafts are saved to the site by themselves. Nothing a reader can see
///   is: publishing, changing a published post, unpublishing and emailing
///   happen only when asked, once each, and are never tried again by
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
    public private(set) var syncing: Set<UUID> = []
    public private(set) var isRefreshing = false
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
    @ObservationIgnored private var saving: Task<Void, Never>?
    @ObservationIgnored private var scheduled: [UUID: Task<Void, Never>] = [:]
    @ObservationIgnored private var running: [UUID: Task<Void, Error>] = [:]
    @ObservationIgnored private var failures: [UUID: Int] = [:]

    /// How long after the last change a draft is saved to the site.
    @ObservationIgnored public var syncDelay: Duration = .seconds(3)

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

    /// A new post to write in. It takes no room until something is in it.
    public func newPost(document: PostDocument = PostDocument()) -> UUID {
        let record = PostRecord(document: document)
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
        records[id] = record
        keep(id)
        scheduleSync(id)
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
        guard saving == nil else { return }
        saving = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            self?.flush()
        }
    }

    /// Writes everything not yet written, now.
    public func flush() {
        saving?.cancel()
        saving = nil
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
    }

    /// The writer has left a post: it is written, files it no longer uses
    /// go, and so does the post if there is nothing in it.
    public func close(_ id: UUID) {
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
        sync(id)
    }

    /// Keeps a photo or video with a post, copied from [file].
    public func add(_ intake: MediaIntake, to id: UUID) throws -> MediaAsset {
        try store.keep(intake.file, named: intake.asset.file, in: id)
        note(id) { $0.assets[intake.asset.id] = intake.asset }
        return intake.asset
    }

    /// Forgets a post on this device only.
    public func discard(_ id: UUID) {
        scheduled.removeValue(forKey: id)?.cancel()
        running.removeValue(forKey: id)?.cancel()
        records[id] = nil
        unsaved.remove(id)
        try? store.delete(id)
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

    /// Looks at the site's posts and widgets, then saves what is waiting.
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
            remote = posts
            store.cache(posts, "posts")
            catalogue = try await api.widgets()
            store.cache(catalogue, "widgets")
            trouble = nil
        } catch {
            note(error)
            return
        }
        for record in records.values where record.link != nil || !record.document.isEmpty {
            let summary = record.link.flatMap { link in remote.first { $0.id == link.post.id } }
            let isStale = record.link.map { link in summary == nil || summary!.published != link.post.published || summary!.title != link.post.title || summary!.slug != link.post.slug || !Self.same(summary!.editedAt, link.post.editedAt) } ?? true
            if isStale || (!record.isPublished && (record.isChanged || !record.waiting.isEmpty)) { sync(record.id) }
            if !record.unready.isEmpty { Task { await checkVideos(record.id) } }
        }
    }

    private static func same(_ date: Date, _ text: String) -> Bool {
        (try? JSONDecoder.site.decode([Date].self, from: Data("[\"\(text)\"]".utf8)))?.first.map { abs($0.timeIntervalSince(date)) < 0.01 } ?? false
    }

    private func note(_ error: Error) {
        if let error = error as? SiteError { trouble = error }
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

    // MARK: Saving drafts

    private func scheduleSync(_ id: UUID, after delay: Duration? = nil) {
        guard isSignedIn, records[id]?.isPublished == false else { return }
        scheduled[id]?.cancel()
        let delay = delay ?? syncDelay
        scheduled[id] = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.sync(id)
        }
    }

    /// Saves a draft to the site, or looks whether a published post has
    /// changed there. Never changes what readers see.
    public func sync(_ id: UUID) {
        guard isSignedIn, let record = records[id], record.conflict == nil, record.link != nil || !record.document.isEmpty else { return }
        scheduled.removeValue(forKey: id)?.cancel()
        Task {
            do {
                try await alone(id) { try await self.save(id, publicly: false) }
                failures[id] = nil
                trouble = nil
                // Typed while it was being saved.
                if let record = records[id], !record.isPublished, record.conflict == nil, record.isChanged { scheduleSync(id) }
            } catch let error as SiteError {
                note(error)
                if error.passes {
                    let count = failures[id, default: 0] + 1
                    failures[id] = count
                    scheduleSync(id, after: .seconds(min(300, 5 * (1 << min(count, 6)))))
                }
            } catch {}
        }
    }

    /// One thing at a time for each post.
    private func alone(_ id: UUID, _ work: @escaping @MainActor () async throws -> Void) async throws {
        while let task = running[id] { _ = try? await task.value }
        syncing.insert(id)
        let task = Task {
            // Cleared by the work itself, so nobody waiting sees it done and
            // still here.
            defer {
                running[id] = nil
                syncing.remove(id)
            }
            try await work()
        }
        running[id] = task
        try await task.value
    }

    private func save(_ id: UUID, publicly: Bool) async throws {
        guard let record = records[id], record.conflict == nil else { return }
        if record.link == nil { try await create(id) } else { try await look(id) }
        guard let record = records[id], record.conflict == nil, publicly || !record.isPublished else { return }
        try await upload(id)
        try await update(id)
    }

    /// Makes the post on the site, as a draft.
    private func create(_ id: UUID) async throws {
        guard let record = records[id] else { return }
        // Asked for before, with no answer: it may be there.
        if let attempt = record.attempt, let slug = attempt.creating {
            if let found = try await find(slug), !found.published, attempt.fields.isSaved(in: found) {
                return settle(id, found, attempt.fields)
            }
        }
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
        throw refuse(id, "Posts with this title already use every address tried. Give it one in its details.")
    }

    private func find(_ slugOrID: String) async throws -> SitePost? {
        do { return try await api.post(slugOrID) } catch SiteError.refused { return nil }
    }

    private func refuse(_ id: UUID, _ why: String) -> SiteError {
        note(id) { $0.refusal = why }
        return .refused(why)
    }

    /// The site has [post], as [fields] asked.
    private func settle(_ id: UUID, _ post: SitePost, _ fields: PostFields) {
        var sent = fields
        sent.slug = nil
        note(id) {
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
        let summary = PostSummary(id: post.id, slug: post.slug, title: post.title, published: post.published, unlisted: post.unlisted, date: date(post.date), editedAt: date(post.editedAt), tags: post.tags, summary: post.summary.isEmpty ? opening(post.content) : post.summary)
        if let i = remote.firstIndex(where: { $0.id == post.id }) { remote[i] = summary } else { remote.insert(summary, at: 0) }
        store.cache(remote, "posts")
    }

    /// A post's first words, until the site says its own.
    private func opening(_ content: String) -> String {
        MarkdownReader.read(content).map { String($0.plainText.prefix(200)) } ?? ""
    }

    /// Looks at the site's copy, and takes in or stops at what changed there.
    private func look(_ id: UUID) async throws {
        guard let link = records[id]?.link else { return }
        guard let now = try await find(link.post.id) else {
            note(id) { $0.conflict = .deleted }
            return
        }
        guard let record = records[id], let link = record.link else { return }
        if now.updatedAt == link.post.updatedAt { return }
        if let attempt = record.attempt, attempt.creating == nil, attempt.fields.isSaved(in: now) {
            // This device's own save, whose answer never came.
            return settle(id, now, attempt.fields)
        }
        if now.saysTheSame(as: link.post) {
            note(id) {
                if $0.details.unlisted == $0.link!.sent.unlisted { $0.details.unlisted = now.unlisted }
                $0.link!.sent.unlisted = now.unlisted
                $0.link!.post = now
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
        }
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
        document.blocks = document.blocks.map {
            guard case .media(var m) = $0, let asset = m.path.flatMap({ byPath[$0] }) else { return $0 }
            m.asset = asset
            return .media(m)
        }
        var record = PostRecord(id: id, document: document, details: PostDetails(summary: post.summary, tags: post.tags, image: post.image.isEmpty ? nil : .init(asset: byPath[post.image], path: post.image), unlisted: post.unlisted))
        record.assets = assets
        record.link = SiteLink(post: post, sent: PostFields(title: "", content: ""))
        if record.fields.slug != nil { record.details.slug = post.slug }
        var sent = record.fields
        sent.slug = nil
        record.link!.sent = sent
        // The newline at its end may differ, which is nothing.
        return sent.isSaved(in: post) || MarkdownReader.trimmedEnd(sent.content) == MarkdownReader.trimmedEnd(post.content) ? record : nil
    }

    private func upload(_ id: UUID) async throws {
        for asset in records[id]?.waiting ?? [] {
            let file = store.url(of: asset, in: id), post = records[id]?.link?.post.id
            let report: @Sendable (Double) -> Void = { [weak self] value in Task { @MainActor in self?.went(asset.id, value) } }
            progress[asset.id] = 0
            defer { progress[asset.id] = nil }
            do {
                guard FileManager.default.fileExists(atPath: file.path) else { throw SiteError.refused("Its file is no longer on this device.") }
                let path: String
                switch asset.kind {
                case .image: path = try await api.uploadImage(file, contentType: asset.contentType, name: asset.file, post: post, progress: report)
                case .video: path = try await api.uploadVideo(file, contentType: asset.contentType, name: asset.file, post: post, progress: report)
                }
                note(id) {
                    $0.assets[asset.id]?.path = path
                    $0.assets[asset.id]?.failure = nil
                    if asset.kind == .video { $0.assets[asset.id]?.video = VideoStatus(path: path, status: .processing) }
                }
                flush()
            } catch let error as SiteError {
                note(id) { $0.assets[asset.id]?.failure = error.localizedDescription }
                // One the site will not take does not hold up the rest.
                if case .refused = error { continue }
                throw error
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

    /// Keeps both: what is here becomes a new draft of its own, and the
    /// site's is left alone. Gives the new draft.
    @discardableResult
    public func keepBoth(_ id: UUID) -> UUID? {
        guard let record = records[id], record.conflict != nil else { return nil }
        // The post here goes on as the new draft, so its editor, files and
        // undo are as they were.
        note(id) {
            $0.link = nil
            $0.attempt = nil
            $0.conflict = nil
            $0.refusal = nil
            $0.newsletterAsked = nil
            if record.link != nil, !$0.details.slug.isEmpty { $0.details.slug = "" }
        }
        flush()
        sync(id)
        return id
    }

    /// Lets go of what is here and takes the site's version. True when it
    /// can be edited here; else it is the reader's to show.
    public func useSites(_ id: UUID) -> Bool {
        guard case .changed(let post)? = records[id]?.conflict else { return false }
        if take(post, into: id) { return true }
        discard(id)
        list(post)
        return false
    }

    /// Saves what is here over the site's version, as the writer has said
    /// to. For a published post, readers see it at once.
    public func replaceSites(_ id: UUID) async throws {
        guard case .changed(let post)? = records[id]?.conflict else { return }
        note(id) {
            $0.link!.post = post
            // Whatever it says now is a change from what the site has.
            $0.link!.sent = PostFields(title: "\u{0}", content: "")
            $0.conflict = nil
        }
        try await alone(id) {
            try await self.look(id)
            guard self.records[id]?.conflict == nil else { return }
            try await self.upload(id)
            try await self.update(id)
        }
        if records[id]?.conflict != nil { throw SiteError.refused("It changed on the site again just now.") }
    }

    // MARK: What readers see

    /// Why a post cannot go out yet, or nil.
    public func obstacle(_ id: UUID) -> String? {
        guard let record = records[id] else { return "This post is gone." }
        if !isSignedIn { return "Sign in to the site first." }
        if record.conflict != nil { return "It changed on the site. Choose which version to keep first." }
        if record.document.title.allSatisfy(\.isWhitespace) { return "Give it a title first." }
        if record.markdown.isEmpty, record.waiting.isEmpty { return "Write something first." }
        if record.unready.contains(where: { $0.video?.status == .failed }) { return "The site could not convert one of its videos. Take it out or add it again." }
        return nil
    }

    /// Publishes a draft, or shows readers the changes to a published post.
    public func publish(_ id: UUID) async throws {
        if let why = obstacle(id) { throw SiteError.refused(why) }
        try await alone(id) {
            try await self.save(id, publicly: true)
            guard let record = self.records[id], let link = record.link else { return }
            if record.conflict != nil { throw SiteError.refused("It changed on the site. Choose which version to keep first.") }
            if let failed = record.waiting.first { throw SiteError.refused("A \(failed.kind == .video ? "video" : "photo") could not be uploaded. \(failed.failure ?? "")") }
            if record.isChanged { throw SiteError.refused("It changed while it was being saved. Try again.") }
            guard !link.post.published else { return }
            let post = try await self.once(link.post.id, { $0.published }) { try await self.api.publish(link.post.id) }
            self.note(id) { $0.link!.post = post }
            self.flush()
            self.list(post)
        }
    }

    public func unpublish(_ id: UUID) async throws {
        try await alone(id) {
            try await self.look(id)
            guard let link = self.records[id]?.link, self.records[id]?.conflict == nil else { throw SiteError.refused("It changed on the site. Choose which version to keep first.") }
            let post = try await self.once(link.post.id, { !$0.published }) { try await self.api.unpublish(link.post.id) }
            self.note(id) { $0.link!.post = post }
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
                if post.saysTheSame(as: $0.link!.post) { $0.link!.post = post }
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
            case .offline, .refused, .signedOut: note(id) { $0.newsletterAsked = nil }
            case .unanswered, .trouble: break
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
    /// edited here, anything else is read.
    public func open(_ summary: PostSummary) async throws -> Opened {
        if let here = records.values.first(where: { $0.link?.post.id == summary.id }) { return .editor(here.id) }
        do {
            let post = try await api.post(summary.id)
            store.cache(post, "post-\(post.id)")
            if !post.published, let record = opened(post, id: UUID()) {
                // Opened twice at once, it is still one post.
                if let here = records.values.first(where: { $0.link?.post.id == summary.id }) { return .editor(here.id) }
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
    /// asked.
    public func rendered(_ post: SitePost) async throws -> String {
        struct Page: Codable { var updatedAt: String; var html: String }
        let kept = store.cached(Page.self, "page-\(post.id)")
        if let kept, kept.updatedAt == post.updatedAt, !kept.html.contains("video-pending") { return kept.html }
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
