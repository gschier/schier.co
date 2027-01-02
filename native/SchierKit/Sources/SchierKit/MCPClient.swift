import Foundation

/// The site over its admin MCP: JSON-RPC to /mcp, stateless and answered in
/// JSON, with an access token from OAuth.swift.
public struct MCPClient: SiteAPI {
    let site: URL
    let token: @Sendable () -> String?
    let session: URLSession

    /// [site] is the site's origin. [token] is asked for each time, so a
    /// sign-out takes effect at once.
    public init(site: URL, token: @escaping @Sendable () -> String?, configuration: URLSessionConfiguration = .site) {
        self.site = site
        self.token = token
        session = URLSession(configuration: configuration)
    }

    public func posts(offset: Int, limit: Int) async throws -> PostList {
        try await call("list_posts", ["offset": .number(Double(offset)), "limit": .number(Double(limit))])
    }

    public func projects() async throws -> [PostSummary]? {
        struct List: Decodable { var projects: [ProjectReply] }
        do {
            let list: List = try await call("list_projects", ["limit": .number(500)])
            return list.projects.map(\.listed)
        } catch SiteError.refused(Self.older) { return nil }
    }

    /// The argument that names what [id] is.
    private func naming(_ id: String) -> [String: Argument] { [noun(id): .string(id)] }
    private func noun(_ id: String) -> String { SitePost.isProject(id) ? "project" : "post" }

    /// Asks a tool that answers with a post or a project, as [isProject] says.
    private func entry(_ tool: String, _ arguments: [String: Argument], isProject: Bool) async throws -> SitePost {
        if isProject {
            let reply: ProjectReply = try await call(tool, arguments)
            return reply.post
        }
        let reply: PostReply = try await call(tool, arguments)
        return reply.post
    }

    public func post(_ slugOrID: String, isProject: Bool) async throws -> SitePost {
        let noun = isProject ? "project" : "post"
        return try await entry("get_\(noun)", [noun: .string(slugOrID)], isProject: isProject)
    }

    public func create(_ fields: PostFields) async throws -> SitePost {
        let isProject = fields.project != nil
        return try await entry(isProject ? "create_project" : "create_post", fields.arguments, isProject: isProject)
    }

    public func update(_ id: String, _ fields: PostFields, expectedUpdatedAt: String) async throws -> SitePost {
        try await entry("update_\(noun(id))", fields.arguments.merging(naming(id)) { $1 }.merging(["expectedUpdatedAt": .string(expectedUpdatedAt)]) { $1 }, isProject: SitePost.isProject(id))
    }

    public func revisions(_ id: String, before: Int?) async throws -> RevisionList {
        var arguments = naming(id)
        arguments["limit"] = .number(50)
        if let before { arguments["before"] = .number(Double(before)) }
        return try await call("list_revisions", arguments)
    }

    public func revision(_ id: String, _ number: Int) async throws -> Revision {
        let arguments = naming(id).merging(["revision": .number(Double(number))]) { $1 }
        guard SitePost.isProject(id) else { return try await call("get_revision", arguments) }
        let reply: ProjectRevisionReply = try await call("get_revision", arguments)
        return reply.revision
    }

    public func restore(_ id: String, _ number: Int, expectedUpdatedAt: String) async throws -> SitePost {
        try await entry("restore_revision", naming(id).merging(["revision": .number(Double(number)), "expectedUpdatedAt": .string(expectedUpdatedAt)]) { $1 }, isProject: SitePost.isProject(id))
    }

    public func publish(_ id: String) async throws -> SitePost {
        try await entry("publish_\(noun(id))", naming(id), isProject: SitePost.isProject(id))
    }

    public func unpublish(_ id: String) async throws -> SitePost {
        try await entry("unpublish_\(noun(id))", naming(id), isProject: SitePost.isProject(id))
    }

    public func setUnlisted(_ id: String, _ unlisted: Bool) async throws -> SitePost {
        try await entry("unlist_post", ["post": .string(id), "unlisted": .bool(unlisted)], isProject: false)
    }

    public func delete(_ id: String) async throws {
        struct Deleted: Decodable {
            struct One: Decodable { var id: String }
            var deleted: One
        }
        let _: Deleted = try await call("delete_\(noun(id))", naming(id))
    }

    public func preview(_ markdown: String) async throws -> RenderedPreview {
        try await call("render_preview", ["markdown": .string(markdown)])
    }

    public func widgets() async throws -> [CatalogueEntry] { try await call("list_widgets", [:]) }

    /// The file is sent by itself to an address the site signs for it, never
    /// inside a call: /mcp answers 413 to anything over 4 MB, which a phone's
    /// photo passes once it is written out in base64.
    public func uploadImage(_ file: URL, contentType: String, name: String, post: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String {
        let sent = try await put(file, with: "upload_image", to: "/api/upload/image", contentType: contentType, name: name, post: post, timeout: 300, progress: progress)
        switch sent.status {
        case 200: return try decode(Uploaded.self, sent.data).path
        case 400, 415, 422: throw SiteError.refused("\(sent.why ?? "The site did not take the photo"). Export it again as a JPEG, and put that in its place.")
        case 413: throw SiteError.tooLarge(Self.tooLarge)
        case 503 where sent.why != nil: throw SiteError.trouble("it is busy with other photos")
        default: throw SiteError.trouble("status \(sent.status)")
        }
    }

    public func uploadVideo(_ file: URL, contentType: String, name: String, post: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String {
        let sent = try await put(file, with: "upload_video", to: "/api/upload/video", contentType: contentType, name: name, post: post, timeout: 600, progress: progress)
        guard sent.status == 200 else {
            throw sent.status < 500 && sent.status != 404 ? SiteError.refused(sent.why ?? "The site did not take the video.") : SiteError.trouble(sent.why ?? "status \(sent.status)")
        }
        return try decode(Uploaded.self, sent.data).path
    }

    private struct Uploaded: Decodable { var path: String }
    private static let tooLarge = "It is larger than the site takes."

    /// Asks [tool] for an address to send [file] to, and sends it there.
    /// What the site answers, and why if it says.
    private func put(_ file: URL, with tool: String, to path: String, contentType: String, name: String, post: String?, timeout: TimeInterval, progress: @escaping @Sendable (Double) -> Void) async throws -> (data: Data, status: Int, why: String?) {
        struct Address: Decodable {
            var uploadUrl: String
            var maxBytes: Int?
        }
        struct Refusal: Decodable { var error: String }
        var arguments: [String: Argument] = ["fileName": .string(name)]
        if let post { arguments.merge(naming(post)) { $1 } }
        let address: Address = try await call(tool, arguments)
        guard let url = URL(string: address.uploadUrl), url.host() == site.host(), url.port == site.port, url.scheme == site.scheme, url.path() == path else {
            throw SiteError.trouble("it gave an upload address that is not its own")
        }
        // One too large is turned down before it is all sent, which can look
        // like a lost connection, so it is not begun.
        if let most = address.maxBytes, MediaIntake.bytes(file) > most { throw SiteError.tooLarge(Self.tooLarge) }
        // The address is signed, so it needs no token and is given none.
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        let (data, response) = try await send(request) { try await session.upload(for: $0, fromFile: file, delegate: Carrier(progress)) }
        return (data, response.statusCode, (try? JSONDecoder().decode(Refusal.self, from: data))?.error)
    }

    public func videoStatus(_ path: String) async throws -> VideoStatus { try await call("video_status", ["path": .string(path)]) }
    public func newsletterStatus(_ id: String) async throws -> NewsletterStatus { try await call("newsletter_status", ["post": .string(id)]) }

    public func newsletter(_ id: String, dryRun: Bool) async throws -> NewsletterResult {
        // Every email is sent before the answer comes.
        try await call("send_newsletter", ["post": .string(id), "dryRun": .bool(dryRun)], timeout: dryRun ? 30 : 600)
    }

    static let older = "The site is older than this app, and cannot do this yet."

    // MARK: Posts and projects, as their tools say them

    /// A post, with the projects it is about.
    private struct PostReply: Decodable {
        var post: SitePost
        private enum Keys: CodingKey { case projects }
        init(from decoder: Decoder) throws {
            post = try SitePost(from: decoder)
            post.links = try decoder.container(keyedBy: Keys.self).decodeIfPresent([LinkedEntry].self, forKey: .projects)
        }
    }

    /// A project, which is a post with facts here: its categories are its
    /// tags, and it is always listed.
    private struct ProjectReply: Decodable {
        var id: String, slug: String, title: String, published: Bool
        /// Not in a list.
        var content: String?
        var summary: String, image: String, accent: String, categories: [String]
        var updatedAt: String
        var posts: [LinkedEntry]
        var facts: ProjectFacts

        private enum Keys: CodingKey { case id, slug, title, published, content, summary, image, accent, categories, updatedAt, posts }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            (id, slug, title) = (try c.decode(String.self, forKey: .id), try c.decode(String.self, forKey: .slug), try c.decode(String.self, forKey: .title))
            published = try c.decode(Bool.self, forKey: .published)
            content = try c.decodeIfPresent(String.self, forKey: .content)
            (summary, image, accent) = (try c.decode(String.self, forKey: .summary), try c.decode(String.self, forKey: .image), try c.decode(String.self, forKey: .accent))
            categories = try c.decode([String].self, forKey: .categories)
            updatedAt = try c.decode(String.self, forKey: .updatedAt)
            posts = try c.decode([LinkedEntry].self, forKey: .posts)
            facts = try ProjectFacts(from: decoder)
        }

        var post: SitePost {
            SitePost(id: id, slug: slug, title: title, content: content ?? "", summary: summary, tags: categories, image: image, published: published, date: updatedAt, editedAt: updatedAt, updatedAt: updatedAt, accent: accent, project: facts, links: posts)
        }

        var summaryDate: Date { (try? JSONDecoder.site.decode([Date].self, from: Data("[\"\(updatedAt)\"]".utf8)))?.first ?? .distantPast }
        /// It in a list. What it is about there is its own summary alone.
        var listed: PostSummary { PostSummary(id: id, slug: slug, title: title, published: published, date: summaryDate, editedAt: summaryDate, tags: categories, summary: summary, accent: accent, project: facts) }
    }

    /// A version of a project.
    private struct ProjectRevisionReply: Decodable {
        var revision: Revision
        private enum Keys: CodingKey { case revision, title, slug, content, summary, image, accent, categories, restore }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            revision = Revision(
                revision: try c.decode(Int.self, forKey: .revision), title: try c.decode(String.self, forKey: .title), slug: try c.decode(String.self, forKey: .slug),
                content: try c.decode(String.self, forKey: .content), summary: try c.decode(String.self, forKey: .summary), tags: try c.decode([String].self, forKey: .categories),
                image: try c.decode(String.self, forKey: .image), accent: try c.decode(String.self, forKey: .accent), restore: try c.decode(Revision.Restore.self, forKey: .restore), project: try ProjectFacts(from: decoder)
            )
        }
    }

    // MARK: JSON-RPC

    private struct Request: Encodable {
        struct Params: Encodable {
            var name: String
            var arguments: [String: Argument]
        }
        var jsonrpc = "2.0"
        var id = 1
        var method = "tools/call"
        var params: Params
    }

    private struct Reply: Decodable {
        struct Result: Decodable {
            struct Content: Decodable { var text: String? }
            var content: [Content]
            var isError: Bool?
        }
        struct Failure: Decodable { var message: String }
        var result: Result?
        var error: Failure?
    }

    func call<T: Decodable>(_ tool: String, _ arguments: [String: Argument], timeout: TimeInterval = 30, progress: (@Sendable (Double) -> Void)? = nil) async throws -> T {
        guard let token = token() else { throw SiteError.signedOut }

        var request = URLRequest(url: site.appending(path: "mcp"), timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
        let body = try JSONEncoder().encode(Request(params: .init(name: tool, arguments: arguments)))

        let (data, response) = try await send(request) { try await session.upload(for: $0, from: body, delegate: Carrier(progress)) }
        switch response.statusCode {
        case 200: break
        case 401: throw SiteError.signedOut
        case 413: throw SiteError.tooLarge("The text is longer than the site takes at once. Shorten it, or split it in two.")
        case 503: throw SiteError.trouble("it is not taking requests from apps")
        default: throw SiteError.trouble("status \(response.statusCode)")
        }
        let reply = try decode(Reply.self, data)
        // A site from before a tool has none of that name.
        if (reply.error?.message ?? reply.result?.content.first?.text ?? "").contains("Tool \(tool) not found") { throw SiteError.refused(Self.older) }
        if let error = reply.error { throw SiteError.trouble(error.message) }
        guard let result = reply.result, let text = result.content.first?.text else { throw SiteError.trouble("it answered nothing") }
        if result.isError == true { throw SiteError.refused(text) }
        return try decode(T.self, Data(text.utf8))
    }

    private func send(_ request: URLRequest, _ load: (URLRequest) async throws -> (Data, URLResponse)) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, response) = try await load(request)
            guard let http = response as? HTTPURLResponse else { throw SiteError.trouble("it answered nothing") }
            return (data, http)
        } catch let error as URLError {
            switch error.code {
            case .notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .dataNotAllowed, .internationalRoamingOff, .secureConnectionFailed, .serverCertificateUntrusted, .appTransportSecurityRequiresSecureConnection:
                throw SiteError.offline
            case .cancelled: throw CancellationError()
            default: throw SiteError.unanswered
            }
        }
    }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try JSONDecoder.site.decode(type, from: data) }
        catch { throw SiteError.trouble("it answered something this app does not understand") }
    }

    /// Tells how much of a request has gone, and follows no redirect: a token
    /// or a photo goes where it was sent or nowhere.
    private final class Carrier: NSObject, URLSessionTaskDelegate {
        let report: (@Sendable (Double) -> Void)?
        init(_ report: (@Sendable (Double) -> Void)?) { self.report = report }

        func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
            if totalBytesExpectedToSend > 0 { report?(Double(totalBytesSent) / Double(totalBytesExpectedToSend)) }
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
    }
}

/// One of a tool's arguments.
enum Argument: Encodable {
    case string(String), number(Double), bool(Bool), strings([String])

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        case .strings(let s): try c.encode(s)
        }
    }
}

extension PostFields {
    var arguments: [String: Argument] {
        var out: [String: Argument] = ["title": .string(title), "content": .string(content), "summary": .string(summary), "image": .string(image)]
        if let slug { out["slug"] = .string(slug) }
        if let accent { out["accent"] = .string(accent) }
        let noun = project == nil ? "Projects" : "Posts"
        if let link { out["link\(noun)"] = .strings(link) }
        if let unlink { out["unlink\(noun)"] = .strings(unlink) }
        if let project {
            out["categories"] = .strings(tags)
            out["ongoing"] = .bool(project.ongoing)
            for (name, text) in ["started": project.started, "ended": project.ended, "status": project.status, "website": project.website, "sourceUrl": project.sourceUrl, "revenue": project.revenue] { out[name] = .string(text) }
        } else {
            out["tags"] = .strings(tags)
            out["unlisted"] = .bool(unlisted)
        }
        return out
    }
}

extension URLSessionConfiguration {
    /// Nothing kept: no cookies, no cache, no stored passwords.
    public static var site: URLSessionConfiguration {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCache = nil
        c.urlCredentialStorage = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return c
    }
}

extension JSONDecoder {
    /// Reads the site's times: ISO 8601, with thousandths.
    static var site: JSONDecoder {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            if let date = try? Date(text, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)) { return date }
            return try Date(text, strategy: .iso8601)
        }
        return d
    }
}
