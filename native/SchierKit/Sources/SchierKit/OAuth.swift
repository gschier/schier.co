import CryptoKit
import Foundation
import Network

// Signing in, as src/server/oauth.ts has it: discovery from /mcp's
// metadata, registering the app, PKCE in the system's browser, and a code
// exchanged once for an access token that lasts thirty days, with no
// refresh.
//
// The site takes no app's own scheme for a redirect, only https or this
// device, on any port (RFC 8252, 7.3). So the app listens on 127.0.0.1
// while the browser sheet is open (Loopback, below) and the site sends the
// browser there. Nothing about the site had to change.

/// An access token and when it stops working.
public struct Access: Codable, Hashable, Sendable {
    public var token: String
    public var clientID: String
    public var expires: Date

    public init(token: String, clientID: String, expires: Date) {
        self.token = token
        self.clientID = clientID
        self.expires = expires
    }

    public var isLive: Bool { expires > Date() }
}

public enum SignInError: Error, Hashable, LocalizedError {
    case unavailable(String)
    case denied
    case cancelled
    case mismatch

    public var errorDescription: String? {
        switch self {
        case .unavailable(let why): why
        case .denied: "Access was not allowed."
        case .cancelled: "Sign-in was cancelled."
        case .mismatch: "The answer did not match the request, so it was not used. Try again."
        }
    }
}

public struct OAuthClient: Sendable {
    public static let scope = "admin:mcp"
    /// Where the browser comes back to, without the port listened on.
    static let redirect = "http://127.0.0.1/signed-in"

    let site: URL
    let session: URLSession

    public init(site: URL, configuration: URLSessionConfiguration = .site) {
        self.site = site
        session = URLSession(configuration: configuration)
    }

    /// Whether [url] is somewhere a token can be sent: https, or plain http
    /// on this computer for trying things out.
    public static func isTrusted(_ url: URL) -> Bool {
        url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1"].contains(url.host()))
    }

    struct Server: Decodable, Hashable {
        var issuer: String
        var authorizationEndpoint: URL
        var tokenEndpoint: URL
        var registrationEndpoint: URL
        var revocationEndpoint: URL?
        var codeChallengeMethodsSupported: [String]
        /// Whether its answers always say who is answering (RFC 9207).
        var authorizationResponseIssParameterSupported: Bool?
    }

    /// One attempt at signing in: what was asked, to check the answer by.
    public struct Attempt: Sendable {
        let server: Server
        let resource: String
        public let clientID: String
        let redirectURI: String
        let state: String
        let verifier: String
        /// Where to send the browser.
        public let url: URL
    }

    private func get<T: Decodable>(_ url: URL) async throws -> T {
        try await read(URLRequest(url: url, timeoutInterval: 20))
    }

    private struct Refusal: Decodable { var errorDescription: String? }

    private func read<T: Decodable>(_ request: URLRequest) async throws -> T {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request) }
        catch is CancellationError { throw SignInError.cancelled }
        catch { throw SignInError.unavailable("The site cannot be reached right now.") }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let why = (try? decoder.decode(Refusal.self, from: data))?.errorDescription
            throw SignInError.unavailable(why ?? (status == 404 ? "The site is not letting apps sign in." : "The site answered \(status)."))
        }
        guard let value = try? decoder.decode(T.self, from: data) else { throw SignInError.unavailable("The site answered something this app does not understand.") }
        return value
    }

    /// Finds how to sign in, registers this app, and makes the address to
    /// open. It registers each time, once a month or so: the site forgets an
    /// app nobody allowed, and an old name for one is refused in the browser.
    public func begin(port: UInt16, name: String) async throws -> Attempt {
        guard Self.isTrusted(site) else { throw SignInError.unavailable("Signing in needs an https address.") }
        struct Resource: Decodable { var resource: String; var authorizationServers: [URL] }
        let resource: Resource = try await get(site.appending(path: ".well-known/oauth-protected-resource/mcp"))
        // The site is its own authorization server, and nothing else is asked
        // to be.
        guard let issuer = resource.authorizationServers.first, isSite(issuer), let mcp = URL(string: resource.resource), isSite(mcp) else {
            throw SignInError.unavailable("The site names somewhere else to sign in, which this app does not use.")
        }
        let server: Server = try await get(site.appending(path: ".well-known/oauth-authorization-server"))
        guard [server.authorizationEndpoint, server.tokenEndpoint, server.registrationEndpoint].allSatisfy(isSite), server.codeChallengeMethodsSupported.contains("S256") else {
            throw SignInError.unavailable("The site does not offer a sign-in this app can use.")
        }

        struct Registered: Decodable { var clientId: String }
        var request = URLRequest(url: server.registrationEndpoint, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["client_name": name, "redirect_uris": [Self.redirect], "token_endpoint_auth_method": "none", "grant_types": ["authorization_code"], "response_types": ["code"]])
        let registered: Registered = try await read(request)
        let client = registered.clientId

        let verifier = Self.random(), state = Self.random()
        let redirect = "http://127.0.0.1:\(port)/signed-in"
        var parts = URLComponents(url: server.authorizationEndpoint, resolvingAgainstBaseURL: false)!
        parts.queryItems = [
            .init(name: "response_type", value: "code"), .init(name: "client_id", value: client), .init(name: "redirect_uri", value: redirect), .init(name: "scope", value: Self.scope),
            .init(name: "state", value: state), .init(name: "code_challenge", value: Self.challenge(for: verifier)), .init(name: "code_challenge_method", value: "S256"), .init(name: "resource", value: resource.resource),
        ]
        return Attempt(server: server, resource: resource.resource, clientID: client, redirectURI: redirect, state: state, verifier: verifier, url: parts.url!)
    }

    /// Exchanges what the browser came back with for access, once.
    public func finish(_ attempt: Attempt, with answer: [String: String]) async throws -> Access {
        guard answer["state"] == attempt.state, answer["iss"] == attempt.server.issuer || (answer["iss"] == nil && attempt.server.authorizationResponseIssParameterSupported != true) else { throw SignInError.mismatch }
        if answer["error"] == "access_denied" { throw SignInError.denied }
        guard let code = answer["code"], answer["error"] == nil else { throw SignInError.unavailable("The site did not allow it: \(answer["error"] ?? "no reason given").") }
        struct Token: Decodable { var accessToken: String; var tokenType: String; var expiresIn: Double }
        let token: Token = try await read(form(attempt.server.tokenEndpoint, [
            "grant_type": "authorization_code", "client_id": attempt.clientID, "code": code, "redirect_uri": attempt.redirectURI, "code_verifier": attempt.verifier, "resource": attempt.resource,
        ]))
        guard token.tokenType.lowercased() == "bearer" else { throw SignInError.unavailable("The site gave a kind of access this app does not use.") }
        return Access(token: token.accessToken, clientID: attempt.clientID, expires: Date(timeIntervalSinceNow: token.expiresIn))
    }

    /// Gives [access] up, so it works for nobody. Signing out goes ahead
    /// whether or not the site can be told.
    public func revoke(_ access: Access) async {
        _ = try? await session.data(for: form(site.appending(path: "oauth/revoke"), ["token": access.token, "client_id": access.clientID]))
    }

    private func form(_ url: URL, _ fields: [String: String]) -> URLRequest {
        var unreserved = CharacterSet.alphanumerics
        unreserved.insert(charactersIn: "-._~")
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(fields.map { "\($0)=\($1.addingPercentEncoding(withAllowedCharacters: unreserved)!)" }.joined(separator: "&").utf8)
        return request
    }

    private func isSite(_ url: URL) -> Bool {
        url.scheme == site.scheme && url.host() == site.host() && url.port == site.port
    }

    static func random() -> String {
        Data((0..<32).map { _ in UInt8.random(in: .min ... .max) }).base64URL
    }

    static func challenge(for verifier: String) -> String {
        Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
    }
}

extension Data {
    var base64URL: String {
        base64EncodedString().replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "")
    }
}

/// The far end of the browser's trip: a listener on 127.0.0.1, only while a
/// sign-in is going, that takes one answer. It sends the browser on to
/// [done], an address of the app's own that closes the sheet and carries
/// nothing.
public final class Loopback: @unchecked Sendable {
    private let queue = DispatchQueue(label: "co.schier.loopback")
    private let done: String
    private var listener: NWListener?
    private var port: UInt16?
    private var starting: CheckedContinuation<UInt16, Error>?
    private var answered: (([String: String]) -> Void)?
    private var answer: [String: String]?

    public init(done: String) { self.done = done }

    /// Starts listening and gives the port.
    public func start() async throws -> UInt16 {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                self.starting = continuation
                self.listen()
            }
        }
    }

    /// Listens again on the same port. The system takes a listener away from
    /// an app it suspends, as when the writer goes to another for a password.
    public func resume() {
        queue.async {
            guard self.port != nil, self.answer == nil, let old = self.listener else { return }
            // Only once the old one has let go of the port.
            self.listener = nil
            old.stateUpdateHandler = { [weak self] state in
                if case .cancelled = state { self?.listen() }
            }
            old.cancel()
        }
    }

    private func listen() {
        guard answer == nil else { return }
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: port.flatMap(NWEndpoint.Port.init) ?? .any)
        parameters.requiredInterfaceType = .loopback
        parameters.allowLocalEndpointReuse = true
        do {
            let listener = try NWListener(using: parameters)
            listener.newConnectionHandler = { [weak self] in self?.receive($0) }
            listener.stateUpdateHandler = { [weak self] in self?.heard($0) }
            self.listener = listener
            listener.start(queue: queue)
        } catch { heard(.failed(.posix(.EADDRNOTAVAIL))) }
    }

    private func heard(_ state: NWListener.State) {
        switch state {
        case .ready:
            port = listener?.port?.rawValue
            if let port { starting?.resume(returning: port) }
            starting = nil
        case .failed(let error), .waiting(let error):
            if let starting {
                starting.resume(throwing: error)
                self.starting = nil
            } else {
                // The port was given out already, so it has to be this one.
                listener?.stateUpdateHandler = nil
                listener?.cancel()
                queue.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.listen() }
            }
        case .cancelled:
            starting?.resume(throwing: SignInError.cancelled)
            starting = nil
        default: break
        }
    }

    /// The answer, once the browser brings it.
    public func answer() async -> [String: String] {
        await withCheckedContinuation { continuation in
            queue.async {
                if let answer = self.answer { return continuation.resume(returning: answer) }
                self.answered = { continuation.resume(returning: $0) }
            }
        }
    }

    /// Stops listening; an answer still waited for is an empty one.
    public func stop() {
        queue.async {
            self.listener?.cancel()
            self.listener = nil
            self.deliver([:])
        }
    }

    private func deliver(_ answer: [String: String]) {
        guard self.answer == nil else { return }
        self.answer = answer
        answered?(answer)
        answered = nil
    }

    private func receive(_ connection: NWConnection, _ so_far: Data = Data()) {
        if so_far.isEmpty { connection.start(queue: queue) }
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, isComplete, error in
            guard let self else { return connection.cancel() }
            let all = so_far + (data ?? Data())
            guard all.range(of: Data("\r\n\r\n".utf8)) != nil else {
                if isComplete || error != nil || all.count > 32 * 1024 { connection.cancel() } else { self.receive(connection, all) }
                return
            }
            let answer = Self.answer(in: String(decoding: all, as: UTF8.self))
            let reply = answer == nil
                ? "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                : Self.page(goingTo: self.done)
            connection.send(content: Data(reply.utf8), completion: .contentProcessed { _ in
                connection.cancel()
                if let answer { self.deliver(answer) }
            })
        }
    }

    /// The parameters of the one request that counts, `GET /signed-in?...`
    /// with a state; nil for any other, such as the browser's for an icon.
    static func answer(in request: String) -> [String: String]? {
        let line = request.prefix { $0 != "\r\n" && $0 != "\n" }.split(separator: " ")
        guard line.count == 3, line[0] == "GET", line[1].hasPrefix("/signed-in?"), let items = URLComponents(string: String(line[1]))?.queryItems else { return nil }
        let answer = Dictionary(items.compactMap { item in item.value.map { (item.name, $0) } }, uniquingKeysWith: { a, _ in a })
        return answer["state"] == nil ? nil : answer
    }

    private static func page(goingTo url: String) -> String {
        let body = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Signed in</title><body style='font:17px -apple-system;text-align:center;padding:30vh 24px'>You can go back to the app.</body>"
        return "HTTP/1.1 302 Found\r\nLocation: \(url)\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
    }
}

/// Where the access token is kept.
public protocol AccessStore: Sendable {
    func read() -> Access?
    /// Keeps [access], or forgets what is kept when it is nil.
    func write(_ access: Access?) throws
}

/// In the keychain, for this device alone, readable once it has been
/// unlocked since starting so a sync can finish in the background. One for
/// each site, so a token never goes to another.
public struct KeychainAccessStore: AccessStore {
    let account: String
    public init(site: URL) { account = site.absoluteString }

    private var query: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "co.schier.access", kSecAttrAccount: account, kSecUseDataProtectionKeychain: true]
    }

    public func read() -> Access? {
        var item: CFTypeRef?
        guard SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Access.self, from: data)
    }

    public func write(_ access: Access?) throws {
        SecItemDelete(query as CFDictionary)
        guard let access else { return }
        let data = try JSONEncoder().encode(access)
        let status = SecItemAdd(query.merging([kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw SignInError.unavailable("The sign-in could not be kept in the keychain (\(SecCopyErrorMessageString(status, nil) as String? ?? "\(status)")).")
        }
    }
}

/// Kept only while the app runs, for tests.
public final class MemoryAccessStore: AccessStore, @unchecked Sendable {
    private let lock = NSLock()
    private var access: Access?
    public init(_ access: Access? = nil) { self.access = access }
    public func read() -> Access? { lock.withLock { access } }
    public func write(_ access: Access?) { lock.withLock { self.access = access } }
}
