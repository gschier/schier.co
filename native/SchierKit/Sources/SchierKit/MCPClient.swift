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

    public func post(_ slugOrID: String) async throws -> SitePost {
        try await call("get_post", ["post": .string(slugOrID)])
    }

    public func create(_ fields: PostFields) async throws -> SitePost {
        try await call("create_post", fields.arguments)
    }

    public func update(_ id: String, _ fields: PostFields, expectedUpdatedAt: String) async throws -> SitePost {
        try await call("update_post", fields.arguments.merging(["post": .string(id), "expectedUpdatedAt": .string(expectedUpdatedAt)]) { $1 })
    }

    public func revisions(_ id: String, before: Int?) async throws -> RevisionList {
        var arguments: [String: Argument] = ["post": .string(id), "limit": .number(50)]
        if let before { arguments["before"] = .number(Double(before)) }
        return try await call("list_revisions", arguments)
    }

    public func revision(_ id: String, _ number: Int) async throws -> Revision {
        try await call("get_revision", ["post": .string(id), "revision": .number(Double(number))])
    }

    public func restore(_ id: String, _ number: Int, expectedUpdatedAt: String) async throws -> SitePost {
        try await call("restore_revision", ["post": .string(id), "revision": .number(Double(number)), "expectedUpdatedAt": .string(expectedUpdatedAt)])
    }

    public func publish(_ id: String) async throws -> SitePost { try await call("publish_post", ["post": .string(id)]) }
    public func unpublish(_ id: String) async throws -> SitePost { try await call("unpublish_post", ["post": .string(id)]) }

    public func setUnlisted(_ id: String, _ unlisted: Bool) async throws -> SitePost {
        try await call("unlist_post", ["post": .string(id), "unlisted": .bool(unlisted)])
    }

    public func delete(_ id: String) async throws {
        struct Deleted: Decodable { var deleted: SitePost }
        let _: Deleted = try await call("delete_post", ["post": .string(id)])
    }

    public func preview(_ markdown: String) async throws -> RenderedPreview {
        try await call("render_preview", ["markdown": .string(markdown)])
    }

    public func widgets() async throws -> [CatalogueEntry] { try await call("list_widgets", [:]) }

    public func uploadImage(_ file: URL, contentType: String, name: String, post: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String {
        struct Uploaded: Decodable { var path: String }
        let data = try Data(contentsOf: file, options: .mappedIfSafe).base64EncodedString()
        var arguments: [String: Argument] = ["data": .string(data), "contentType": .string(contentType), "fileName": .string(name)]
        if let post { arguments["post"] = .string(post) }
        let uploaded: Uploaded = try await call("upload_image", arguments, timeout: 180, progress: progress)
        return uploaded.path
    }

    public func uploadVideo(_ file: URL, contentType: String, name: String, post: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String {
        struct Address: Decodable { var uploadUrl: String }
        struct Uploaded: Decodable { var path: String }
        var arguments: [String: Argument] = ["fileName": .string(name)]
        if let post { arguments["post"] = .string(post) }
        let address: Address = try await call("upload_video", arguments)
        guard let url = URL(string: address.uploadUrl), url.host() == site.host(), url.port == site.port, url.scheme == site.scheme else {
            throw SiteError.trouble("it gave an upload address that is not its own")
        }
        // The address is signed, so it needs no token and is given none.
        var request = URLRequest(url: url, timeoutInterval: 600)
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        let (data, response) = try await send(request) { try await session.upload(for: $0, fromFile: file, delegate: Carrier(progress)) }
        guard response.statusCode == 200 else {
            struct Refusal: Decodable { var error: String }
            let why = (try? JSONDecoder().decode(Refusal.self, from: data))?.error
            throw response.statusCode < 500 && response.statusCode != 404 ? SiteError.refused(why ?? "The site did not take the video.") : SiteError.trouble(why ?? "status \(response.statusCode)")
        }
        return try decode(Uploaded.self, data).path
    }

    public func videoStatus(_ path: String) async throws -> VideoStatus { try await call("video_status", ["path": .string(path)]) }
    public func newsletterStatus(_ id: String) async throws -> NewsletterStatus { try await call("newsletter_status", ["post": .string(id)]) }

    public func newsletter(_ id: String, dryRun: Bool) async throws -> NewsletterResult {
        // Every email is sent before the answer comes.
        try await call("send_newsletter", ["post": .string(id), "dryRun": .bool(dryRun)], timeout: dryRun ? 30 : 600)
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
        case 503: throw SiteError.trouble("it is not taking requests from apps")
        default: throw SiteError.trouble("status \(response.statusCode)")
        }
        let reply = try decode(Reply.self, data)
        // A site from before a tool has none of that name.
        if (reply.error?.message ?? reply.result?.content.first?.text ?? "").contains("Tool \(tool) not found") { throw SiteError.refused("The site is older than this app, and cannot do this yet.") }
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
        var out: [String: Argument] = ["title": .string(title), "content": .string(content), "summary": .string(summary), "image": .string(image), "unlisted": .bool(unlisted), "tags": .strings(tags)]
        if let slug { out["slug"] = .string(slug) }
        if let accent { out["accent"] = .string(accent) }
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
