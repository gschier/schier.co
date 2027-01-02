import Foundation

/// A post as the site has it (get_post, and what every save returns). Its
/// times are kept as the text the site sent, to be sent back unchanged.
public struct SitePost: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var slug: String
    public var title: String
    public var content: String
    public var summary: String
    public var tags: [String]
    public var image: String
    public var published: Bool
    public var unlisted: Bool
    public var date: String
    public var editedAt: String
    public var updatedAt: String
    /// The color its page is drawn in (Accent). Nil when it is not known: one
    /// kept here before the app knew of colors.
    public var accent: String?
    /// What only a project says; nil for a post.
    public var project: ProjectFacts?
    /// The projects it is about, or the posts about it. Nil when it is not
    /// known: a site, or a copy kept here, from before there were any.
    public var links: [LinkedEntry]?

    public init(id: String, slug: String, title: String, content: String, summary: String = "", tags: [String] = [], image: String = "", published: Bool = false, unlisted: Bool = false, date: String = "", editedAt: String = "", updatedAt: String = "", accent: String? = nil, project: ProjectFacts? = nil, links: [LinkedEntry]? = nil) {
        self.id = id
        self.slug = slug
        self.title = title
        self.content = content
        self.summary = summary
        self.tags = tags
        self.image = image
        self.published = published
        self.unlisted = unlisted
        self.date = date
        self.editedAt = editedAt
        self.updatedAt = updatedAt
        self.accent = accent
        self.project = project
        self.links = links
    }

    /// Whether [other] says the same things, whatever its times and whether
    /// it is out. A color not known is no difference, nor are its links,
    /// which are saved as what changes in them.
    public func saysTheSame(as other: SitePost) -> Bool {
        title == other.title && slug == other.slug && content == other.content && summary == other.summary && tags == other.tags && image == other.image && project == other.project
            && (accent == nil || other.accent == nil || accent == other.accent)
    }
}

/// A post in a list (list_posts).
public struct PostSummary: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var slug: String
    public var title: String
    public var published: Bool
    public var unlisted: Bool
    public var date: Date
    public var editedAt: Date
    public var tags: [String]
    public var summary: String
    /// Nil from a site whose list does not say.
    public var accent: String?
    /// What only a project says; nil for a post.
    public var project: ProjectFacts?

    public init(id: String, slug: String, title: String, published: Bool, unlisted: Bool = false, date: Date, editedAt: Date, tags: [String] = [], summary: String = "", accent: String? = nil, project: ProjectFacts? = nil) {
        self.project = project
        self.id = id
        self.slug = slug
        self.title = title
        self.published = published
        self.unlisted = unlisted
        self.date = date
        self.editedAt = editedAt
        self.tags = tags
        self.summary = summary
        self.accent = accent
    }
}

public struct PostList: Codable, Sendable {
    public var total: Int
    public var posts: [PostSummary]
    public init(total: Int, posts: [PostSummary]) {
        self.total = total
        self.posts = posts
    }
}

/// What the app says about a post when it saves it.
public struct PostFields: Codable, Hashable, Sendable {
    public var title: String
    /// Nil leaves it as it is.
    public var slug: String?
    public var content: String
    public var summary: String
    public var tags: [String]
    public var image: String
    public var unlisted: Bool
    /// Nil leaves it as it is; empty goes back to the site's own.
    public var accent: String?
    /// Given for a project.
    public var project: ProjectFacts?
    /// What it is to be linked to, and no longer, by the site's ids; nil for
    /// nothing. The rest of its links stay.
    public var link: [String]?
    public var unlink: [String]?

    public init(title: String, slug: String? = nil, content: String, summary: String = "", tags: [String] = [], image: String = "", unlisted: Bool = false, accent: String? = nil, project: ProjectFacts? = nil, link: [String]? = nil, unlink: [String]? = nil) {
        self.project = project
        self.link = link
        self.unlink = unlink
        self.title = title
        self.slug = slug
        self.content = content
        self.summary = summary
        self.tags = tags
        self.image = image
        self.unlisted = unlisted
        self.accent = accent
    }

    /// Whether [post] is this, saved. The site capitalises titles its own
    /// way, and lower-cases tags.
    func isSaved(in post: SitePost) -> Bool {
        func words(_ s: String) -> [String] { s.lowercased().split(whereSeparator: \.isWhitespace).map(String.init) }
        func lowered(_ tags: [String]) -> Set<String> { Set(tags.map { $0.lowercased() }) }
        let linked = Set((post.links ?? []).map(\.id))
        guard project?.tidied == post.project, linked.isSuperset(of: link ?? []), linked.isDisjoint(with: unlink ?? []) else { return false }
        return words(title) == words(post.title) && content == post.content && summary == post.summary && lowered(tags) == lowered(post.tags) && image == post.image && unlisted == post.unlisted && (slug == nil || slug == post.slug) && (accent == nil || accent == post.accent)
    }
}

public struct RenderedPreview: Codable, Hashable, Sendable {
    public var html: String
    public var summary: String
    public init(html: String, summary: String) {
        self.html = html
        self.summary = summary
    }
}

public struct VideoStatus: Codable, Hashable, Sendable {
    public enum Status: String, Codable, Sendable { case processing, ready, failed, unreadable }
    public var path: String
    public var status: Status
    public var poster: String?
    public var width: Int?
    public var height: Int?
    public var duration: Double?
    public var error: String?
    public init(path: String, status: Status, poster: String? = nil, width: Int? = nil, height: Int? = nil, duration: Double? = nil, error: String? = nil) {
        self.path = path
        self.status = status
        self.poster = poster
        self.width = width
        self.height = height
        self.duration = duration
        self.error = error
    }
}

public struct NewsletterStatus: Codable, Hashable, Sendable {
    public struct Mail: Codable, Hashable, Sendable { public var configured: Bool }
    public struct Subscribers: Codable, Hashable, Sendable { public var confirmed: Int }
    public struct Send: Codable, Hashable, Sendable {
        public var key: String
        public var recipients: Int
        public var createdAt: Date
    }
    public var mail: Mail
    public var subscribers: Subscribers
    public var canSend: Bool
    public var reason: String?
    public var sends: [Send]

    public init(configured: Bool, confirmed: Int, canSend: Bool, reason: String? = nil, sends: [Send] = []) {
        mail = Mail(configured: configured)
        subscribers = Subscribers(confirmed: confirmed)
        self.canSend = canSend
        self.reason = reason
        self.sends = sends
    }

    /// The real send, not a test to one address.
    public var sent: Send? { sends.first { !$0.key.hasPrefix("TEST:") } }
}

public struct NewsletterResult: Codable, Hashable, Sendable {
    public struct Email: Codable, Hashable, Sendable {
        public var subject: String
        public var text: String
        public init(subject: String, text: String) {
            self.subject = subject
            self.text = text
        }
    }
    public var recipients: Int
    public var failed: Int
    public var dryRun: Bool
    public var email: Email?
    public init(recipients: Int, failed: Int = 0, dryRun: Bool, email: Email? = nil) {
        self.recipients = recipients
        self.failed = failed
        self.dryRun = dryRun
        self.email = email
    }
}

/// What went wrong talking to the site, in words for the writer.
public enum SiteError: Error, Hashable, Sendable, LocalizedError {
    /// Not signed in, or the sign-in ran out or was taken away.
    case signedOut
    /// The request never got there, so nothing happened.
    case offline
    /// It may have got there: the connection went before the answer came.
    case unanswered
    /// The site said no, and why.
    case refused(String)
    /// The site is in trouble, or answered something unexpected.
    case trouble(String)
    /// It is more than the site takes at once (a 413), so it took none of
    /// it; what, and what to do about it.
    case tooLarge(String)
    /// A photo or video did not get to the site, which stopped the save:
    /// which one (PostRecord.name(of:)), and why.
    indirect case upload(String, SiteError)
    /// Photos are on the site, and the save of the words after them did not
    /// go through.
    indirect case lastStep(SiteError)

    public var errorDescription: String? {
        switch self {
        case .signedOut: "Sign in to the site first."
        case .offline: "The site cannot be reached right now."
        case .unanswered: "The connection was lost before the site answered."
        case .refused(let why), .tooLarge(let why): why
        case .trouble(let why): "The site had a problem: \(why)\(why.hasSuffix(".") ? "" : ".")"
        case .upload(let name, let why): "\(name.prefix(1).uppercased() + name.dropFirst()) was not uploaded. \(why.localizedDescription)\(why.passes ? " Try again to go on from there: what is already uploaded is not sent again." : "")"
        case .lastStep(let why): "The photos already uploaded are on the site, but the words were not saved with them. \(why.localizedDescription)\(why.passes ? " Try again to finish: those photos are not sent again." : "")"
        }
    }

    /// Whether asking again, with nothing changed, may be all it takes.
    private var passes: Bool {
        switch self {
        case .offline, .unanswered, .trouble: true
        case .signedOut, .refused, .tooLarge, .upload, .lastStep: false
        }
    }

    /// What went wrong, without where in a save it did.
    var cause: SiteError {
        switch self {
        case .upload(_, let why), .lastStep(let why): why.cause
        default: self
        }
    }
}

/// Everything the app asks of the site: the admin MCP's tools
/// (src/server/mcp/server.ts), one method each. A project is asked for with
/// the same ones, as an id or the fields say which it is; only by an
/// address, which a post and a project may share, does it have to be said.
public protocol SiteAPI: Sendable {
    func posts(offset: Int, limit: Int) async throws -> PostList
    /// Every project, or nil from a site that has none of them yet.
    func projects() async throws -> [PostSummary]?
    func post(_ slugOrID: String, isProject: Bool) async throws -> SitePost
    func create(_ fields: PostFields) async throws -> SitePost
    /// Saves [fields], refused if the post is no longer as it was at
    /// [expectedUpdatedAt].
    func update(_ id: String, _ fields: PostFields, expectedUpdatedAt: String) async throws -> SitePost
    /// The post's saved versions, newest first, a page at a time: those
    /// before the one numbered [before].
    func revisions(_ id: String, before: Int?) async throws -> RevisionList
    func revision(_ id: String, _ number: Int) async throws -> Revision
    /// Makes the post say what a version of it said, as a save of its own.
    /// Refused if it was saved since [expectedUpdatedAt]. Asked twice, it
    /// happens once.
    func restore(_ id: String, _ number: Int, expectedUpdatedAt: String) async throws -> SitePost
    func publish(_ id: String) async throws -> SitePost
    func unpublish(_ id: String) async throws -> SitePost
    func setUnlisted(_ id: String, _ unlisted: Bool) async throws -> SitePost
    func delete(_ id: String) async throws
    func preview(_ markdown: String) async throws -> RenderedPreview
    func widgets() async throws -> [CatalogueEntry]
    /// Uploads an image and gives its path, telling [progress] how much has
    /// gone, from 0 to 1. Throws SiteError.tooLarge for one a smaller copy
    /// of may be taken.
    func uploadImage(_ file: URL, contentType: String, name: String, post: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String
    func uploadVideo(_ file: URL, contentType: String, name: String, post: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String
    func videoStatus(_ path: String) async throws -> VideoStatus
    func newsletterStatus(_ id: String) async throws -> NewsletterStatus
    /// Who the newsletter would go to and what they would get, sending
    /// nothing; or, with [dryRun] false, sends it to all of them.
    func newsletter(_ id: String, dryRun: Bool) async throws -> NewsletterResult
}

extension SiteAPI {
    public func post(_ id: String) async throws -> SitePost { try await post(id, isProject: SitePost.isProject(id)) }
}
