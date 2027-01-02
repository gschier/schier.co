import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import SchierKit

// The whole of it against the site itself, run by scripts/local-site.mjs on
// a database of its own with email stubbed:
//
//   node native/scripts/local-site.mjs --port 3217
//   SITE=http://localhost:3217 swift test --filter Live
//
// Only ever localhost: anything else is refused.

private let address = ProcessInfo.processInfo.environment["SITE"].flatMap(URL.init(string:))

@MainActor
@Suite(.serialized, .enabled(if: address?.host() == "localhost")) struct LiveTests {
    let site = address ?? URL(string: "http://localhost")!

    /// What the writer does in the browser sheet: sign in, look at what is
    /// asked, and allow it (or not). Follows the site's redirects by hand,
    /// with cookies, as a browser would.
    func browse(_ start: URL, _ decision: String) async throws {
        let configuration = URLSessionConfiguration.ephemeral
        let session = URLSession(configuration: configuration)
        func post(_ url: URL, _ fields: String) async throws -> (String, URL) {
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            request.setValue(site.absoluteString, forHTTPHeaderField: "Origin")
            request.httpBody = Data(fields.utf8)
            let (data, response) = try await session.data(for: request)
            return (String(decoding: data, as: UTF8.self), response.url!)
        }
        let (_, login) = try await session.data(from: start)
        #expect(login.url?.path() == "/login")
        let (consent, at) = try await post(login.url!, "email=owner%40example.invalid&password=local-only")
        #expect(at.path() == "/oauth/consent")
        #expect(consent.contains("schier.co for iPhone"))
        let csrf = try #require(consent.firstMatch(of: /name="csrf" value="([^"]+)"/)).1
        // The last step is this device's, which sends it on to a scheme only
        // the app takes; that is where a test's browser stops.
        _ = try? await post(at, "csrf=\(csrf)&decision=\(decision)")
    }

    func signIn(_ decision: String = "allow") async throws -> Access {
        let loopback = Loopback(done: "co.schier.test://done")
        let client = OAuthClient(site: site)
        let attempt = try await client.begin(port: try await loopback.start(), name: "schier.co for iPhone")
        async let answer = loopback.answer()
        try await browse(attempt.url, decision)
        let got = await answer
        loopback.stop()
        return try await client.finish(attempt, with: got)
    }

    func library() async throws -> Library {
        let access = try await signIn()
        #expect(access.isLive && access.expires.timeIntervalSinceNow > 29 * 86400)
        return Library(site: site, store: try PostStore(root: .temporaryDirectory.appending(path: "live/\(UUID().uuidString)")), access: MemoryAccessStore(access))
    }

    func until(_ what: String, seconds: Double = 20, _ test: () async throws -> Bool) async throws {
        for _ in 0..<Int(seconds * 10) {
            if try await test() { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        Issue.record("never happened: \(what)")
    }

    @Test func denyingAccessGivesNone() async throws {
        await #expect(throws: SignInError.denied) { try await signIn("deny") }
    }

    @Test func aCodeForAnotherRequestIsNotUsed() async throws {
        let client = OAuthClient(site: site)
        let attempt = try await client.begin(port: 4000, name: "x")
        await #expect(throws: SignInError.mismatch) { try await client.finish(attempt, with: ["code": "scc_x", "state": "other", "iss": site.absoluteString]) }
        await #expect(throws: SignInError.mismatch) { try await client.finish(attempt, with: ["code": "scc_x", "state": attempt.state, "iss": "https://elsewhere.example"]) }
        await #expect(throws: SignInError.mismatch) { try await client.finish(attempt, with: ["code": "scc_x", "state": attempt.state]) }
    }

    @Test func aPostFromFirstWordToInbox() async throws {
        let library = try await library()
        await library.refresh()
        #expect(library.trouble == nil)
        #expect(library.catalogue.map(\.name) == ["dial", "hello"])
        let hello = try #require(library.catalogue.last)
        #expect(hello.definition == WidgetDefinition(name: "hello", version: 1, title: "Hello shapes", summary: "A row of shapes to click, for trying widgets out.", props: hello.props))
        #expect(hello.props.map(\.type) == [.number, .enum, .boolean, .string])

        // A draft with everything in it.
        let photo = try await MediaIntake.read(MediaTests().image(.heic, 1200, 900))
        let id = library.newPost()
        let asset = try library.add(photo, to: id)
        var widget = WidgetBlock(hello.definition)
        widget.values["count"] = .number(3)
        widget.values["shape"] = .string("dots")
        library.edit(id) {
            $0.document = PostDocument(title: "written on a phone", blocks: [
                .paragraph(Paragraph(.body, [Span("It "), Span("works", .bold), Span(".")])), .summaryBreak, .media(MediaBlock(kind: .image, asset: asset.id, caption: "A test")), .widget(widget),
                .code(CodeBlock(language: "swift", text: "let a = 1\n\n\tlet b = 2")),
            ])
            $0.details.tags = ["testing"]
        }
        #expect(library.records[id]?.standing == .local)
        try await library.save(id)
        #expect(library.records[id]?.standing == .saved)
        let post = try #require(library.records[id]?.link?.post)
        #expect(post.title == "Written on a Phone" && post.slug == "written-on-a-phone" && !post.published)
        #expect(post.content.contains(/!\[A test\]\(\/media\/images\/a\/\d+(-\d+)?\.jpg\)/))
        #expect(post.content.contains("```widget hello@1\ncount: 3\nshape: dots\nanimate: true\n"))

        // The site's own rendering of it.
        let html = try await library.rendered(post)
        #expect(html.contains("<strong>works</strong>") && html.contains("data-widget-src=\"/media/widgets/hello/1/index.js\"") && html.contains("srcset="))

        // Readers do not see it until it is published.
        func page() async throws -> Int { ((try await URLSession.shared.data(from: site.appending(path: "blog/written-on-a-phone"))).1 as! HTTPURLResponse).statusCode }
        #expect(try await page() == 404)
        try await library.publish(id)
        #expect(try await page() == 200)

        // An edit to it stays here until asked for.
        library.edit(id) { $0.document.blocks[0] = .paragraph(Paragraph(.body, "It still works.")) }
        library.close(id)
        await library.refresh()
        try await Task.sleep(for: .milliseconds(500))
        #expect(try await library.api.post(post.id).content.contains("**works**"))
        try await library.publish(id)
        #expect(try await library.api.post(post.id).content.contains("still works"))

        // The newsletter: looked at, sent (to a file), and not again.
        let status = try await library.newsletterStatus(id)
        #expect(status.canSend && status.mail.configured && status.subscribers.confirmed == 2 && status.sent == nil)
        let dry = try await library.newsletterPreview(id)
        #expect(dry.dryRun && dry.recipients == 2 && dry.email?.subject.isEmpty == false)
        #expect(try await library.newsletterStatus(id).sent == nil)
        #expect(try await library.sendNewsletter(id).recipients == 2)
        #expect(try await library.newsletterStatus(id).sent?.recipients == 2)
        await #expect(throws: SiteError.self) { try await library.sendNewsletter(id) }

        try await library.setUnlisted(id, true)
        #expect(try await library.api.post(post.id).unlisted)
        try await library.unpublish(id)
        #expect(try await page() == 404)
        try await library.deleteEverywhere(id)
        await #expect(throws: SiteError.self) { try await library.api.post(post.id) }

        // Signed out, the token is no use to anyone.
        let access = try #require(library.access)
        await library.signOut()
        let stale = MCPClient(site: site) { access.token }
        await #expect(throws: SiteError.signedOut) { try await stale.widgets() }
    }

    @Test func theSiteItselfRefusesToOverwriteAnEditMadeSince() async throws {
        let library = try await library()
        let id = library.newPost()
        library.edit(id) { $0.document = LibraryTests.document("Two Hands", "One.") }
        try await library.save(id)
        let post = library.records[id]!.link!.post
        // Another device, or the web, with the same reading of it.
        var fields = library.records[id]!.fields
        fields.content = "Theirs.\n"
        _ = try await library.api.update(post.id, fields, expectedUpdatedAt: post.updatedAt)
        fields.content = "Mine.\n"
        await #expect(throws: SiteError.self) { try await library.api.update(post.id, fields, expectedUpdatedAt: post.updatedAt) }
        library.edit(id) { $0.document = LibraryTests.document("Two Hands", "Mine.") }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(library.records[id]?.standing == .conflict)
        #expect(try await library.api.post(post.id).content == "Theirs.\n")
        try await library.deleteEverywhere(id)
    }

    /// The site's versions as the app reads them, and one brought back over
    /// work it had not saved.
    @Test func versionsAreListedComparedAndRestored() async throws {
        let library = try await library()
        await library.refresh()
        let id = library.newPost()
        library.edit(id) { $0.document = LibraryTests.document("Many Lives", "The first words of it."); $0.details.tags = ["one"] }
        try await library.save(id)
        let post = library.records[id]!.link!.post.id
        library.edit(id) { $0.document = LibraryTests.document("Many Lives", "The second words of it."); $0.details.tags = [] }
        try await library.save(id)

        let list = try await library.revisions(post)
        #expect(list.total == 2 && list.revisions.map(\.revision) == [2, 1])
        #expect(list.revisions.map(\.whoDidIt) == ["schier.co for iPhone", "schier.co for iPhone"])
        #expect(list.revisions.map(\.whatItDid) == ["Changed the text and tags", "Created"])
        #expect(try await library.revisions(post, before: 2).revisions.map(\.revision) == [1])
        #expect(abs(list.revisions[0].savedAt.timeIntervalSinceNow) < 60)

        library.edit(id) { $0.document = LibraryTests.document("Many Lives", "Never saved.") }
        let first = try await library.revision(post, 1)
        #expect(first.content == "The first words of it.\n" && first.restore.changes == ["content", "tags"] && first.restore.problem == nil)
        try await library.restore(first, of: post)
        #expect(library.records[id]?.document.plainText == "The first words of it." && library.records[id]?.standing == .saved)
        #expect(library.records[id]?.details.tags == ["one"])
        #expect(library.snapshots(id).map(\.document.plainText) == ["Never saved."])
        #expect(try await library.api.post(post).content == "The first words of it.\n")
        #expect(try await library.revisions(post).revisions.first?.whatItDid == "Restored version 1")
        // Looked at before someone else saved, it is refused.
        let second = try await library.revision(post, 2)
        _ = try await library.api.update(post, library.records[id]!.fields, expectedUpdatedAt: library.records[id]!.link!.post.updatedAt)
        await #expect(throws: SiteError.self) { try await library.restore(second, of: post) }
        await #expect(throws: SiteError.self) { try await library.revision(post, 99) }
        try await library.deleteEverywhere(id)

        // One the app only reads is brought back all the same.
        let legacy = try #require(library.remote.first { $0.slug == "older-than-markdown" })
        guard case .reader(let read) = try await library.open(legacy) else { Issue.record("not read"); return }
        #expect(try await library.revisions(legacy.id).revisions.last?.action == "baseline")
        _ = try await library.api.update(legacy.id, PostFields(title: read.title, content: "Replaced.\n", tags: read.tags), expectedUpdatedAt: read.updatedAt)
        let back = try await library.restore(try await library.revision(legacy.id, 1), of: legacy.id)
        #expect(back.content == read.content && back.published && back.date == read.date && back.slug == read.slug)
    }

    /// A project through the real API: made, its photo featured from one
    /// file, linked, listed, published, changed, and its version brought back.
    @Test func aProjectIsMadeLinkedPublishedAndRestored() async throws {
        let library = try await library()
        await library.refresh()
        #expect(library.hasProjects && library.remote.first { $0.slug == "yaak" }?.project == ProjectFacts(started: "2023", ongoing: true, website: "https://yaak.app", revenue: "$5k/month"))
        let about = try #require(library.remote.first { $0.slug == "counting-things-in-sql" })
        let id = library.newPost(isProject: true)
        let asset = try library.add(try await MediaIntake.read(MediaTests().image(.jpeg, 900, 700)), to: id)
        library.edit(id) {
            $0.document = PostDocument(title: "A lamp of ash", blocks: [.paragraph(Paragraph(.body, "For the hall.")), .media(MediaBlock(kind: .image, asset: asset.id, caption: "Lit"))])
            $0.details.project = ProjectFacts(started: "2021-06", ended: "2022", status: "Finished", website: "example.com/lamp")
            $0.details.tags = ["Lighting"]
            $0.details.image = .init(asset: asset.id)
            $0.details.links = [about.id]
        }
        try await library.save(id)
        let made = try #require(library.records[id]?.link?.post)
        #expect(made.id.hasPrefix("prj_") && made.title == "A lamp of ash" && made.slug == "a-lamp-of-ash" && made.tags == ["Lighting"] && !made.published)
        #expect(made.project == ProjectFacts(started: "2021-06", ended: "2022", status: "Finished", website: "https://example.com/lamp"))
        #expect(made.content == "For the hall.\n\n![Lit](\(made.image))\n" && made.links?.map(\.slug) == [about.slug])
        #expect(library.records[id]?.standing == .saved && library.records[id]?.details.links == nil)
        #expect(try await library.api.post(about.id).links?.map(\.slug) == ["a-lamp-of-ash"])
        #expect(try await library.rendered(made.asDrawn).contains("<div class=\"meta\"><span>Jun 2021 – 2022</span> <span>Finished</span> <span>Lighting</span></div>"))

        func page() async throws -> Int { ((try await URLSession.shared.data(from: site.appending(path: made.page))).1 as! HTTPURLResponse).statusCode }
        #expect(try await page() == 404)
        try await library.publish(id)
        #expect(try await page() == 200)
        library.edit(id) { $0.details.project?.status = ""; $0.details.links = [] }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        try await library.showChanges(id)
        // Made, and then its photo once that was up.
        let list = try await library.revisions(made.id)
        #expect(list.revisions.map(\.whatItDid) == ["Changed the status and linked posts", "Published", "Changed the text and featured image", "Created"])
        try await library.restore(try await library.revision(made.id, 2), of: made.id)
        #expect(library.records[id]?.details.project?.status == "Finished" && library.records[id]?.links == [] && library.records[id]?.standing == .published)
        // Found again after a refresh, as it is, and then gone.
        await library.refresh()
        #expect(library.remote.first { $0.id == made.id }?.project?.ended == "2022")
        try await library.unpublish(id)
        #expect(try await page() == 404)
        try await library.deleteEverywhere(id)
        #expect(try await library.api.post(about.id).links == [])
    }

    /// Photos as heavy as a phone's, each past what /mcp takes in one call or
    /// past what the site takes at all, in a project saved and looked at.
    @Test func aProjectOfSevenHeavyPhotosIsSaved() async throws {
        let library = try await library()
        let id = library.newPost(isProject: true)
        let noisy = Pictures.drawn(4400, 3300, grain: 128), plain = Pictures.drawn(4032, 3024, grain: 24)
        let files = [
            try Pictures.file(.heic, [Pictures.drawn(1200, 900)]), try Pictures.file(.jpeg, [plain]), try Pictures.file(.jpeg, [plain], orientation: 6), try Pictures.file(.jpeg, [noisy], quality: 1),
            try Pictures.file(.heic, [plain], quality: 0.9), try Pictures.file(.png, [Pictures.drawn(1500, 1500, clear: true)]), try Pictures.file(.jpeg, [Pictures.drawn(800, 600)]),
        ]
        #expect(files.filter { MediaIntake.bytes($0) > 3_145_728 }.count >= 5 && MediaIntake.bytes(files[3]) > 25 * 1024 * 1024)
        let assets = try files.map { file in
            // As they are, as in a draft kept by an app that had no limit.
            let type = UTType(filenameExtension: file.pathExtension)!, asset = UUID()
            return try library.add(MediaIntake(file: file, asset: MediaAsset(id: asset, kind: .image, file: "\(asset.uuidString).\(file.pathExtension)", contentType: type.preferredMIMEType!, width: 4, height: 3)), to: id)
        }
        library.edit(id) {
            $0.document = PostDocument(title: "Seven photos", blocks: [.gallery(assets.prefix(4).map { MediaBlock(kind: .image, asset: $0.id) })] + assets.dropFirst(4).map { .media(MediaBlock(kind: .image, asset: $0.id)) })
            $0.details.project = ProjectFacts(started: "2026")
            $0.details.image = .init(asset: assets[3].id)
        }
        try await library.save(id)
        let record = try #require(library.records[id]), paths = assets.compactMap { record.assets[$0.id]?.path }
        #expect(record.standing == .saved && Set(paths).count == 7)
        #expect(record.link?.post.image == paths[3] && record.link?.post.content == record.markdown)
        #expect(paths.map { ($0 as NSString).pathExtension } == ["jpg", "jpeg", "jpeg", "jpg", "jpg", "png", "jpeg"])
        for (n, path) in paths.enumerated() {
            let (data, _) = try await URLSession.shared.data(from: site.appending(path: path))
            let source = try #require(CGImageSourceCreateWithData(data as CFData, nil)), size = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
            let (w, h) = (size[kCGImagePropertyPixelWidth] as! Int, size[kCGImagePropertyPixelHeight] as! Int)
            #expect(n == 2 ? h > w : w >= h, "photo \(n + 1) is the right way up")
            #expect(n == 6 ? w == 800 : max(w, h) >= 1200)
        }
        try await library.deleteEverywhere(id)
    }

    /// A color by itself, through the real API: chosen, taken off, left out,
    /// told in the versions and brought back.
    @Test func aColorIsSavedByItselfAndRestored() async throws {
        let library = try await library()
        let id = library.newPost()
        library.edit(id) { $0.document = LibraryTests.document("In Color", "Words."); $0.details.accent = LibraryTests.blue }
        try await library.save(id)
        let post = library.records[id]!.link!.post.id
        #expect(try await library.api.post(post).accent == LibraryTests.blue)
        library.edit(id) { $0.details.accent = "" }
        try await library.save(id)
        #expect(try await library.api.post(post).accent == "")
        library.edit(id) { $0.document = LibraryTests.document("In Color", "More words.") }
        try await library.save(id)
        #expect(try await library.revisions(post).revisions.map(\.whatItDid) == ["Changed the text", "Changed the accent color", "Created"])

        let first = try await library.revision(post, 1)
        #expect(first.accent == LibraryTests.blue && first.restore.changes == ["content", "accent"])
        try await library.restore(first, of: post)
        #expect(library.records[id]?.accent == LibraryTests.blue && library.records[id]?.standing == .saved)
        // Chosen somewhere else, the list alone is enough to notice.
        let now = library.records[id]!
        var fields = now.fields
        fields.accent = LibraryTests.amber
        _ = try await library.api.update(post, fields, expectedUpdatedAt: now.link!.post.updatedAt)
        await library.refresh()
        try await until("taken in") { library.records[id]?.accent == LibraryTests.amber }
        #expect(library.records[id]?.standing == .saved)
        fields.accent = "red"
        await #expect(throws: SiteError.self) { try await library.api.update(post, fields, expectedUpdatedAt: library.records[id]!.link!.post.updatedAt) }
        try await library.deleteEverywhere(id)
    }

    @Test func anOlderSiteIsToldApart() async throws {
        struct Nothing: Decodable {}
        let access = try await signIn()
        await #expect(throws: SiteError.refused("The site is older than this app, and cannot do this yet.")) { let _: Nothing = try await MCPClient(site: site) { access.token }.call("no_such_tool", [:]) }
    }

    @Test func aVideoIsUploadedAndConverted() async throws {
        let file = try #require(ProcessInfo.processInfo.environment["VIDEO"].map { URL(filePath: $0) }, "VIDEO names a short video")
        let library = try await library()
        let id = library.newPost()
        let asset = try library.add(try await MediaIntake.read(file), to: id)
        library.edit(id) { $0.document = PostDocument(title: "Moving pictures", blocks: [.media(MediaBlock(kind: .video, asset: asset.id))]) }
        try await library.save(id)
        #expect(library.records[id]?.standing == .saved)
        #expect(library.records[id]?.unready.count == 1)
        try await until("converted", seconds: 90) {
            await library.checkVideos(id)
            return library.records[id]?.unready.isEmpty == true
        }
        #expect(library.records[id]?.assets[asset.id]?.video?.poster != nil)
        try await library.deleteEverywhere(id)
    }

    @Test func opensTheSitesPosts() async throws {
        let library = try await library()
        await library.refresh()
        func open(_ slug: String) async throws -> Library.Opened { try await library.open(try #require(library.remote.first { $0.slug == slug })) }
        guard case .editor(let id) = try await open("a-draft-written-on-the-web") else { Issue.record("a simple draft is edited here"); return }
        #expect(library.records[id]?.isChanged == false)
        for slug in ["a-draft-with-html", "older-than-markdown", "a-workbench-in-a-weekend"] {
            guard case .reader(let post) = try await open(slug) else { Issue.record("\(slug) is read"); return }
            #expect(try await library.rendered(post).isEmpty == false)
        }
    }

    @Test func servesAWidgetFromItsPublicFilesAndKeepsThem() async throws {
        let folder = URL.temporaryDirectory.appending(path: "widgets-\(UUID().uuidString)")
        let host = WidgetHost(site: site, folder: folder)
        let page = WidgetHost.page(name: "hello", version: 1)
        #expect(try await host.file(at: page).type.hasPrefix("text/html"))
        let module = try await host.file(at: page.appending(path: "index.js"))
        #expect(module.type.hasPrefix("text/javascript") && String(decoding: module.data, as: UTF8.self).contains("hello-widget"))
        // Offline from here on.
        let offline = WidgetHost(site: URL(string: "http://localhost:9")!, folder: folder)
        #expect(try await offline.file(at: page.appending(path: "index.js")).data == module.data)
        await #expect(throws: (any Error).self) { try await offline.file(at: URL(string: "schier-widget://hello/1/%2e%2e/%2e%2e/secret")!) }
        await #expect(throws: (any Error).self) { try await offline.file(at: URL(string: "schier-widget://hello/2/index.js")!) }
    }
}

@Suite struct OAuthTests {
    @Test func pkce() {
        // RFC 7636, appendix B.
        #expect(OAuthClient.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        #expect(OAuthClient.random().wholeMatch(of: /[A-Za-z0-9_-]{43}/) != nil)
        #expect(OAuthClient.random() != OAuthClient.random())
    }

    @Test func onlyTakesTheAnswerItWaitsFor() {
        #expect(Loopback.answer(in: "GET /signed-in?code=a&state=b%2Bc HTTP/1.1\r\nHost: x\r\n\r\n") == ["code": "a", "state": "b+c"])
        #expect(Loopback.answer(in: "GET /favicon.ico HTTP/1.1\r\n\r\n") == nil)
        #expect(Loopback.answer(in: "POST /signed-in?code=a&state=b HTTP/1.1\r\n\r\n") == nil)
        #expect(Loopback.answer(in: "GET /signed-in?code=a HTTP/1.1\r\n\r\n") == nil)
        #expect(Loopback.answer(in: "") == nil)
    }

    @Test func listensOnlyOnThisDeviceAndSendsTheBrowserOn() async throws {
        let loopback = Loopback(done: "co.schier.test://done")
        let port = try await loopback.start()
        // Taken away and brought back, as when the app has been behind
        // another, it is on the same port.
        for _ in 0..<5 { loopback.resume() }
        try await Task.sleep(for: .milliseconds(600))
        final class Stop: NSObject, URLSessionTaskDelegate {
            func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
        }
        async let answer = loopback.answer()
        let (_, response) = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:\(port)/signed-in?code=c&state=s")!, delegate: Stop())
        let http = response as! HTTPURLResponse
        #expect(http.statusCode == 302 && http.value(forHTTPHeaderField: "Location") == "co.schier.test://done", "the address it goes on to carries nothing")
        #expect(await answer == ["code": "c", "state": "s"])
        loopback.stop()
    }

    @Test func onlySignsInToATrustedAddress() async {
        #expect(OAuthClient.isTrusted(URL(string: "https://schier.co")!))
        #expect(OAuthClient.isTrusted(URL(string: "http://localhost:3217")!))
        #expect(!OAuthClient.isTrusted(URL(string: "http://schier.co")!))
        await #expect(throws: SignInError.self) { try await OAuthClient(site: URL(string: "http://schier.co")!).begin(port: 1, name: "x") }
    }
}

@Suite struct SiteStyleTests {
    /// The colours widgets are given are still the site's.
    @Test func matchesTheSitesStylesheet() throws {
        let css = try String(contentsOf: URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../src/styles.css"), encoding: .utf8)
        let palette = try #require(css.firstMatch(of: /(?s)\n:root \{(\n  --paper.*?)\n\}/)).1
        let rest = try #require(css.firstMatch(of: /(?s)\n:root,\n\[data-palette\] \{(.*?)\n\}/)).1
        let declared = SiteStyle.variables.matches(of: /(--[a-z0-9-]+): ([^;]+);/)
        #expect(declared.count > 30)
        for m in declared { #expect((palette + rest).contains("\n  \(m.1): \(m.2);"), "\(m.1)") }
        // All seven, the site's own.
        #expect(palette.matches(of: /--[a-z]+: [^;]+;/).map { String($0.0) }.joined(separator: " ") == Palette.site.css)
    }

    /// A post's page is in the boxes the site puts it in, which are what the
    /// stylesheet gives margins and a width.
    @Test func framesAPostAsTheSiteDoes() throws {
        let src = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../src")
        func read(_ path: String) throws -> String { try String(contentsOf: src.appending(path: path), encoding: .utf8) }
        let frame = try #require(read("components/site.tsx").firstMatch(of: /<div className="([^"]+)">\s*<Header \/>\s*<main>\{children\}<\/main>/)).1
        let post = try #require(read("routes/blog/$slug.tsx").firstMatch(of: /<Site>\s*<div className="([^"]+)">\s*<Article\b/)).1
        #expect(try read("styles.css").contains("\n.\(frame) {\n  width: min("))
        let page = PreviewPage.html(title: "T", body: "<p>x</p>", stylesheets: [], isDark: false)
        #expect(page.contains(#"<body>\#n<div class="\#(frame)"><main><div class="\#(post)"><article class="content blog-post">"#))
    }

    @Test func findsTheSitesStylesheets() {
        let page = #"<head><link rel="stylesheet" href="/assets/a-1.css" data-x/><link rel="icon" href="/i.png"><link href="/b.css" rel="stylesheet"><link rel="stylesheet" href="https://elsewhere.example/x.css">"#
        #expect(PreviewPage.stylesheets(in: page) == ["/assets/a-1.css", "/b.css"])
    }
}
