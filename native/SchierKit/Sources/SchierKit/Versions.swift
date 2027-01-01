import Foundation

// Two kinds of earlier version, never mixed up: the site's, one for every
// save from anywhere, and this device's own copies of what was being
// written, which nothing else has.

// MARK: On the site

/// A saved version of a post in the site's list (list_revisions).
public struct RevisionSummary: Codable, Hashable, Sendable, Identifiable {
    /// Its number: 1 is the post's first.
    public var revision: Int
    public var savedAt: Date
    public var action: String
    /// web, mcp, or empty when it is not known.
    public var source: String
    /// The app that saved it, by the name it gave itself.
    public var client: String
    /// The version a restore brought back.
    public var restored: Int?
    /// What it changed from the one before.
    public var changed: [String]
    public var title: String
    public var slug: String
    public var published: Bool
    public var unlisted: Bool

    public var id: Int { revision }

    public init(revision: Int, savedAt: Date, action: String, source: String = "", client: String = "", restored: Int? = nil, changed: [String] = [], title: String = "", slug: String = "", published: Bool = false, unlisted: Bool = false) {
        self.revision = revision
        self.savedAt = savedAt
        self.action = action
        self.source = source
        self.client = client
        self.restored = restored
        self.changed = changed
        self.title = title
        self.slug = slug
        self.published = published
        self.unlisted = unlisted
    }

    private static let names = ["title": "title", "content": "text", "slug": "address", "summary": "summary", "tags": "tags", "image": "featured image", "stage": "stage", "unlisted": "listing", "accent": "accent color", "date": "date", "projects": "projects", "categories": "categories", "started": "start", "ended": "end", "ongoing": "ongoing", "status": "status", "website": "website", "sourceUrl": "source", "revenue": "revenue", "posts": "linked posts"]

    /// What the save did, as src/lib/versions.ts says it.
    public var whatItDid: String {
        switch action {
        case "baseline": revision == 1 ? "As it was when versions began" : "As it was found, saved another way"
        case "create": "Created"
        case "publish": "Published"
        case "unpublish": "Unpublished"
        case "unlist": "Unlisted"
        case "list": "Listed again"
        case "restore": "Restored version \(restored ?? 0)"
        default: said
        }
    }

    private var said: String {
        let names = changed.compactMap { Self.names[$0] }
        // A field newer than this app is still a change.
        guard let last = names.last else { return changed.isEmpty ? "Saved with nothing changed" : "Changed something this app does not show" }
        return "Changed the \(names.count > 1 ? "\(names.dropLast().joined(separator: ", ")) and \(last)" : last)"
    }

    /// Where the save came from.
    public var whoDidIt: String { source == "web" ? "Web editor" : !client.isEmpty ? client : source == "mcp" ? "MCP" : "" }
}

public struct RevisionList: Codable, Hashable, Sendable {
    public var total: Int
    public var revisions: [RevisionSummary]
    public init(total: Int, revisions: [RevisionSummary]) {
        self.total = total
        self.revisions = revisions
    }
}

/// A saved version in full (get_revision).
public struct Revision: Codable, Hashable, Sendable {
    /// What restoring it would do to the post as the site has it now.
    public struct Restore: Codable, Hashable, Sendable {
        public struct Kept: Codable, Hashable, Sendable {
            public var field: String
            public var why: String
            public init(field: String, why: String) {
                self.field = field
                self.why = why
            }
        }
        /// The post's updatedAt this was worked out from, to be sent back.
        public var expectedUpdatedAt: String
        public var changes: [String]
        /// What stays as it is although the version differs.
        public var keeps: [Kept]
        /// Why the site would refuse.
        public var problem: String?
        public init(expectedUpdatedAt: String, changes: [String], keeps: [Kept] = [], problem: String? = nil) {
            self.expectedUpdatedAt = expectedUpdatedAt
            self.changes = changes
            self.keeps = keeps
            self.problem = problem
        }
    }

    public var revision: Int
    public var title: String
    public var slug: String
    public var content: String
    public var summary: String
    public var tags: [String]
    public var image: String
    public var unlisted: Bool
    /// Nil from a site that does not say.
    public var accent: String?
    public var restore: Restore
    /// What only a project's says.
    public var project: ProjectFacts?

    public init(revision: Int, title: String, slug: String, content: String, summary: String = "", tags: [String] = [], image: String = "", unlisted: Bool = false, accent: String? = nil, restore: Restore, project: ProjectFacts? = nil) {
        self.project = project
        self.revision = revision
        self.title = title
        self.slug = slug
        self.content = content
        self.summary = summary
        self.tags = tags
        self.image = image
        self.unlisted = unlisted
        self.accent = accent
        self.restore = restore
    }
}

// MARK: On this device

/// A copy of a post as it was being written, kept on this device alone, so
/// that what was taken out by mistake, or let go of for the site's version,
/// can be had back.
public struct Snapshot: Codable, Hashable, Sendable, Identifiable {
    public enum Reason: String, Codable, Sendable {
        /// Now and then, while writing.
        case writing
        /// Before a good part of it was taken out.
        case clearing
        /// Before another version took its place.
        case replacing
    }

    public var id: UUID
    public var taken: Date
    public var reason: Reason
    public var document: PostDocument
    public var details: PostDetails
    public var assets: [UUID: MediaAsset]

    public init(_ record: PostRecord, _ reason: Reason, now: Date = Date()) {
        id = UUID()
        taken = now
        self.reason = reason
        document = record.document
        details = record.details
        details.accent = record.accent
        let used = Set(record.document.media.compactMap(\.asset) + [record.details.image?.asset].compactMap { $0 })
        assets = record.assets.filter { used.contains($0.key) }
    }

    func saysTheSame(as record: PostRecord) -> Bool {
        var mine = details, theirs = record.details
        (mine.accent, theirs.accent) = (mine.accent ?? "", record.accent ?? "")
        return document == record.document && mine == theirs
    }

    /// Which of a post's copies to let go of. Kept are the newest five
    /// whatever their age, all from the last hour, then the last of each
    /// hour for a day and of each day for thirty; those taken before
    /// something was lost or replaced, for the thirty days. Never more than
    /// [most].
    static func surplus<ID: Hashable>(_ all: [(id: ID, taken: Date, reason: Reason)], now: Date, most: Int = 60) -> Set<ID> {
        let hour = 3600.0, day = 24 * hour
        var kept: [ID] = [], seen: Set<String> = []
        for (n, one) in all.sorted(by: { $0.taken > $1.taken }).enumerated() {
            let age = now.timeIntervalSince(one.taken), at = one.taken.timeIntervalSinceReferenceDate
            let isFirstOfIts = age < hour || seen.insert(age < day ? "h\(Int(at / hour))" : "d\(Int(at / day))").inserted
            if n < 5 || (age < 30 * day && (one.reason != .writing || isFirstOfIts)) { kept.append(one.id) }
        }
        return Set(all.map(\.id)).subtracting(kept.prefix(most))
    }
}

// MARK: Comparing

/// What a post says, from wherever it comes, to be compared.
public struct Said: Hashable, Sendable {
    public var title: String
    public var slug: String
    public var content: String
    public var summary: String
    public var tags: [String]
    public var image: String
    public var unlisted: Bool
    /// Nil when it is not known, which is told as no difference.
    public var accent: String?
    public var project: ProjectFacts?

    private init(_ title: String, _ slug: String, _ content: String, _ summary: String, _ tags: [String], _ image: String, _ unlisted: Bool, _ accent: String?, _ project: ProjectFacts?) {
        self.project = project
        self.title = title
        self.slug = slug
        self.content = content
        self.summary = summary
        self.tags = tags
        self.image = image
        self.unlisted = unlisted
        self.accent = accent
    }

    public init(_ post: SitePost) { self.init(post.title, post.slug, post.content, post.summary, post.tags, post.image, post.unlisted, post.accent, post.project) }
    public init(_ r: Revision) { self.init(r.title, r.slug, r.content, r.summary, r.tags, r.image, r.unlisted, r.accent, r.project) }

    /// As it is on this device. A photo not on the site yet has no address,
    /// and is said to be one.
    public init(_ record: PostRecord) {
        let fields = record.fields, content = MarkdownWriter { record.path($0) ?? "not-uploaded-yet" }.write(record.document)
        self.init(fields.title, fields.slug ?? record.link?.post.slug ?? record.wantedSlug, content, fields.summary, fields.tags, fields.image, fields.unlisted, record.accent, fields.project)
    }
}

public struct Comparison: Hashable, Sendable {
    public struct Field: Hashable, Sendable, Identifiable {
        public var name: String
        /// Empty when there is none.
        public var from: String
        public var to: String
        public var id: String { name }
        /// A color, so it can be shown as one; empty is the site's own.
        public var isAccent: Bool { name == Self.accent }
        static let accent = "Accent color"
    }
    public var fields: [Field]
    public var rows: [TextDiff.Row]

    public var isEmpty: Bool { fields.isEmpty && rows.isEmpty }

    public init(from: Said, to: Said) {
        // The site capitalises titles its own way, which is no difference.
        func words(_ s: String) -> [Substring] { s.lowercased().split(whereSeparator: \.isWhitespace) }
        func finding(_ unlisted: Bool) -> String { unlisted ? "Only with the link" : "Everyone" }
        let (was, now) = (from.project ?? ProjectFacts(), to.project ?? ProjectFacts())
        fields = [
            Field(name: "Title", from: from.title, to: words(from.title) == words(to.title) ? from.title : to.title),
            Field(name: "Address", from: from.slug, to: to.slug),
            Field(name: "Summary", from: from.summary, to: to.summary),
            Field(name: to.project == nil ? "Tags" : "Categories", from: from.tags.joined(separator: ", "), to: to.tags.joined(separator: ", ")),
            Field(name: "Made", from: was.label, to: now.label),
            Field(name: "Status", from: was.status, to: now.status),
            Field(name: "Revenue", from: was.revenue, to: now.revenue),
            Field(name: "Website", from: was.website, to: now.website),
            Field(name: "Source", from: was.sourceUrl, to: now.sourceUrl),
            Field(name: "Featured image", from: from.image, to: to.image),
            Field(name: "Who can find it", from: finding(from.unlisted), to: finding(to.unlisted)),
            Field(name: Field.accent, from: from.accent ?? to.accent ?? "", to: to.accent ?? from.accent ?? ""),
        ].filter { $0.from != $0.to }
        // The newlines after the last line mean nothing.
        let a = String(MarkdownReader.trimmedEnd(from.content)), b = String(MarkdownReader.trimmedEnd(to.content))
        rows = a == b ? [] : TextDiff.rows(from: a, to: b)
    }
}
