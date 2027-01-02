import CoreGraphics
import Foundation
import ImageIO
import Network
import Testing
import UniformTypeIdentifiers
@testable import SchierKit

/// A web server of a few lines, to see exactly what is sent to it and to
/// answer as a site would not.
final class StubSite: @unchecked Sendable {
    struct Asked: Sendable {
        var method: String
        var target: String
        var headers: [String: String]
        var body: Data
    }
    struct Answer: Sendable {
        var status: Int
        var headers: [String: String] = [:]
        var body = ""
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "stub")
    private let lock = NSLock()
    private var all: [Asked] = []
    private let answer: @Sendable (Asked, URL) -> Answer?
    var asked: [Asked] { lock.withLock { all } }
    /// What was sent to the address it gave.
    var puts: [Asked] { asked.filter { $0.method == "PUT" } }
    private(set) var url = URL(string: "http://localhost")!

    /// Answers with [answer]; nil never does.
    init(_ answer: @escaping @Sendable (Asked, URL) -> Answer?) async throws {
        self.answer = answer
        listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { [weak self] in
            guard let self else { return }
            $0.start(queue: self.queue)
            self.read($0, Data())
        }
        let port: UInt16 = await withCheckedContinuation { continuation in
            listener.stateUpdateHandler = { [listener] in if case .ready = $0 { continuation.resume(returning: listener.port!.rawValue) } }
            listener.start(queue: queue)
        }
        url = URL(string: "http://localhost:\(port)")!
    }

    deinit { listener.cancel() }

    private func read(_ connection: NWConnection, _ sofar: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, isDone, error in
            guard let self else { return connection.cancel() }
            let sofar = sofar + (data ?? Data())
            if let end = sofar.range(of: Data("\r\n\r\n".utf8)) {
                let lines = String(decoding: sofar[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n"), first = lines[0].split(separator: " ")
                let headers = Dictionary(lines.dropFirst().map { line in let i = line.firstIndex(of: ":")!; return (line[..<i].lowercased(), line[line.index(after: i)...].trimmingCharacters(in: .whitespaces)) }, uniquingKeysWith: { a, _ in a })
                let body = sofar[end.upperBound...]
                if body.count >= Int(headers["content-length"] ?? "0")! {
                    let asked = Asked(method: String(first[0]), target: String(first[1]), headers: headers, body: Data(body))
                    self.lock.withLock { self.all.append(asked) }
                    guard let answer = self.answer(asked, self.url) else { return }
                    let head = answer.headers.merging(["Content-Length": "\(answer.body.utf8.count)", "Connection": "close"]) { $1 }.map { "\($0): \($1)\r\n" }.joined()
                    return connection.send(content: Data("HTTP/1.1 \(answer.status) X\r\n\(head)\r\n\(answer.body)".utf8), completion: .contentProcessed { _ in connection.cancel() })
                }
            }
            if isDone || error != nil { connection.cancel() } else { self.read(connection, sofar) }
        }
    }

    /// What a tool answers when it says [text].
    static func says(_ text: [String: Any]) -> Answer {
        let inner = String(decoding: try! JSONSerialization.data(withJSONObject: text), as: UTF8.self)
        return Answer(status: 200, body: String(decoding: try! JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": 1, "result": ["content": [["type": "text", "text": inner]]]]), as: UTF8.self))
    }

    /// A site that signs addresses as it should, and answers a PUT to one
    /// with [put].
    static func signing(maxBytes: Int = 25 * 1024 * 1024, _ put: @escaping @Sendable (Asked) -> Answer?) async throws -> StubSite {
        try await StubSite { asked, url in
            asked.method == "PUT" ? put(asked) : says(["uploadUrl": "\(url)/api/upload/image?name=a.jpg&sig=secret", "maxBytes": maxBytes])
        }
    }
}

@Suite struct ImageUploadTests {
    private func file(_ bytes: Int = 300_000) throws -> (url: URL, data: Data) {
        let url = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).jpg"), data = Data((0..<bytes).map { UInt8(truncatingIfNeeded: $0 &* 31) })
        try data.write(to: url)
        return (url, data)
    }

    private func upload(_ file: URL, to site: StubSite, _ progress: @escaping @Sendable (Double) -> Void = { _ in }) async throws -> String {
        try await MCPClient(site: site.url) { "token" }.uploadImage(file, contentType: "image/jpeg", name: "a.jpg", post: "prj_1", progress: progress)
    }

    private final class Told: @unchecked Sendable {
        private let lock = NSLock()
        private var shares: [Double] = []
        func tell(_ share: Double) { lock.withLock { shares.append(share) } }
        var all: [Double] { lock.withLock { shares } }
    }

    @Test func sendsTheFileItselfToTheAddressItIsGiven() async throws {
        let site = try await StubSite.signing { _ in .init(status: 200, body: #"{"path":"/media/images/a/1.jpg","bytes":1}"#) }
        // More than /mcp would take as base64.
        let (file, data) = try file(4_500_000), told = Told()
        #expect(try await upload(file, to: site) { told.tell($0) } == "/media/images/a/1.jpg")
        #expect(site.asked.count == 2)
        let call = try #require(site.asked.first), put = try #require(site.puts.first)
        #expect(call.target == "/mcp" && call.body.count < 1000 && call.headers["authorization"] == "Bearer token")
        let arguments = try #require(((JSONSerialization.jsonObject(with: call.body) as? [String: Any])?["params"] as? [String: Any])?["arguments"] as? [String: String])
        #expect(arguments == ["fileName": "a.jpg", "project": "prj_1"], "asked for an address, for this project's photo")
        #expect(put.target == "/api/upload/image?name=a.jpg&sig=secret" && put.body == data && put.headers["content-type"] == "image/jpeg")
        #expect(put.headers["authorization"] == nil && put.headers["cookie"] == nil, "the address is all it needs")
        // The last word of it may come just after the answer.
        for _ in 0..<100 where told.all.last != 1 { try await Task.sleep(for: .milliseconds(10)) }
        #expect(told.all.last == 1 && told.all == told.all.sorted())
    }

    @Test(arguments: ["http://localhost:1/api/upload/image?sig=secret", "http://127.0.0.1:PORT/api/upload/image?sig=secret", "https://localhost:PORT/api/upload/image?sig=secret", "http://localhost:PORT/elsewhere?sig=secret", "http://localhost:PORT@evil.example/api/upload/image", "not an address"])
    func sendsNothingToAnAddressThatIsNotTheSites(_ address: String) async throws {
        let site = try await StubSite { _, url in StubSite.says(["uploadUrl": address.replacing("PORT", with: "\(url.port!)"), "maxBytes": 99_999_999]) }
        let error = await #expect(throws: SiteError.self) { try await upload(file().url, to: site) }
        #expect(error == .trouble("it gave an upload address that is not its own") && site.puts.isEmpty)
    }

    @Test func followsNoRedirect() async throws {
        let elsewhere = try await StubSite { _, _ in .init(status: 200, body: #"{"path":"/media/stolen.jpg"}"#) }, there = elsewhere.url
        let site = try await StubSite.signing { _ in .init(status: 307, headers: ["Location": "\(there)/api/upload/image"]) }
        let error = await #expect(throws: SiteError.self) { try await upload(file().url, to: site) }
        #expect(error == .trouble("status 307") && elsewhere.asked.isEmpty)
    }

    @Test func tellsARefusalFromOneThatIsTooLargeAndFromTrouble() async throws {
        let expected: [(Int, String, SiteError)] = [
            (413, #"{"error":"a.jpg is 9 bytes; at most 8 are taken"}"#, .tooLarge("It is larger than the site takes.")),
            (413, "<html>413 Request Entity Too Large</html>", .tooLarge("It is larger than the site takes.")),
            (422, #"{"error":"a.jpg could not be read"}"#, .refused("a.jpg could not be read. Export it again as a JPEG, and put that in its place.")),
            (503, #"{"error":"The server is busy"}"#, .trouble("it is busy with other photos")),
            (404, #"{"error":"Not Found"}"#, .trouble("status 404")), (500, "", .trouble("status 500")),
        ]
        for (status, body, want) in expected {
            let site = try await StubSite.signing { _ in .init(status: status, body: body) }
            let error = await #expect(throws: SiteError.self) { try await upload(file().url, to: site) }
            #expect(error == want && site.puts.count == 1)
            #expect(error?.localizedDescription.contains("secret") == false)
        }
    }

    @Test func doesNotBeginOneTheSiteSaysIsTooLarge() async throws {
        let site = try await StubSite.signing(maxBytes: 1000) { _ in .init(status: 200) }
        await #expect(throws: SiteError.tooLarge("It is larger than the site takes.")) { try await upload(file(1001).url, to: site) }
        #expect(site.puts.isEmpty)
    }

    @Test func stopsWhenItIsCancelled() async throws {
        let site = try await StubSite.signing { _ in nil }, (file, _) = try file()
        let going = Task { try await upload(file, to: site) }
        for _ in 0..<400 where site.puts.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        going.cancel()
        await #expect(throws: CancellationError.self) { try await going.value }
        #expect(site.puts.count == 1)
    }

    @Test func aTextTooLongIsSaidToBeThat() async throws {
        let site = try await StubSite { _, _ in .init(status: 413) }
        let error = await #expect(throws: SiteError.self) { try await MCPClient(site: site.url) { "token" }.update("pst_1", PostFields(title: "T", content: "c"), expectedUpdatedAt: "x") }
        #expect(error?.localizedDescription == "The text is longer than the site takes at once. Shorten it, or split it in two.")
    }
}

@Suite struct UploadCopyTests {
    private func asset(_ file: URL, _ type: UTType) -> MediaAsset { MediaAsset(kind: .image, file: "\(UUID().uuidString).\(type.preferredFilenameExtension!)", contentType: type.preferredMIMEType!, width: 1, height: 1) }

    /// The color at a place in [image], each from 0 to 1 across and down.
    private func color(_ image: CGImage, _ x: Double, _ y: Double) -> (r: Int, g: Int, b: Int, a: Int) {
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        let (w, h) = (Double(image.width), Double(image.height))
        context.draw(image, in: CGRect(x: -(x * w).rounded(), y: -((1 - y) * h).rounded(), width: w, height: h))
        return (Int(pixel[0]), Int(pixel[1]), Int(pixel[2]), Int(pixel[3]))
    }

    private func read(_ file: URL) throws -> (image: CGImage, type: String, properties: [CFString: Any]) {
        let source = try #require(CGImageSourceCreateWithURL(file as CFURL, nil))
        return (try #require(CGImageSourceCreateImageAtIndex(source, 0, nil)), CGImageSourceGetType(source)! as String, CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as! [CFString: Any])
    }

    @Test(arguments: [UTType.jpeg, .heic, .png]) func sendsAnOrdinaryPhotoAsItIs(_ type: UTType) async throws {
        let file = try Pictures.file(type, [Pictures.drawn(800, 600)]), before = try Data(contentsOf: file), asset = asset(file, type)
        let copy = try await UploadCopy.of(asset, file, under: MediaIntake.maxImageBytes)
        #expect(copy.file == file && copy.name == asset.file && copy.contentType == asset.contentType && copy.bytes == before.count)
        copy.discard()
        #expect(try Data(contentsOf: file) == before, "being done with it does not take the photo away")
    }

    @Test(arguments: [UTType.jpeg, .heic]) func makesALargePhotoSmallerUprightAndKeepsTheOriginal(_ type: UTType) async throws {
        // On its side, as a phone held upright writes it: what is drawn
        // along the top is down the right once it is turned.
        let file = try Pictures.file(type, [Pictures.drawn(4400, 3300, grain: 40)], quality: 1, orientation: 6), before = try Data(contentsOf: file)
        let copy = try await UploadCopy.of(asset(file, type), file, under: 3_000_000)
        #expect(before.count > 3_000_000 && copy.bytes <= 3_000_000 && copy.bytes == MediaIntake.bytes(copy.file))
        #expect(copy.contentType == "image/jpeg" && copy.name.hasSuffix(".jpg"))
        let (image, kind, properties) = try read(copy.file)
        #expect(kind == UTType.jpeg.identifier && image.height > image.width && image.height >= 1600)
        #expect(abs(Double(image.height) / Double(image.width) - 4 / 3) < 0.01)
        #expect((properties[kCGImagePropertyOrientation] as? Int ?? 1) == 1, "turned already, so not to be turned again")
        let band = color(image, 0.97, 0.5), top = color(image, 0.4, 0.2), bottom = color(image, 0.4, 0.8)
        #expect(band.r > 180 && band.b > 180 && top.r > top.b + 60 && bottom.b > bottom.r + 60)
        let exif = try #require(properties[kCGImagePropertyExifDictionary] as? [CFString: Any])
        #expect(exif[kCGImagePropertyExifDateTimeOriginal] as? String == "2026:07:04 18:20:00", "it stays in the order it was taken")
        #expect(properties[kCGImagePropertyGPSDictionary] == nil)
        #expect(try Data(contentsOf: file) == before)
        copy.discard()
        #expect(!FileManager.default.fileExists(atPath: copy.file.path) && FileManager.default.fileExists(atPath: file.path))
    }

    @Test func whatCanBeSeenThroughStillCan() async throws {
        let clear = try Pictures.file(.png, [Pictures.drawn(1800, 1800, clear: true)])
        let copy = try await UploadCopy.of(asset(clear, .png), clear, under: MediaIntake.bytes(clear) - 1_000)
        defer { copy.discard() }
        #expect(copy.contentType == "image/png" && copy.name.hasSuffix(".png"))
        let image = try read(copy.file).image
        #expect(color(image, 0.95, 0.95).a == 0 && color(image, 0.1, 0.5).a == 255)

        // One that could be and is not is a photo like any other.
        let pixels = Pictures.drawn(1800, 1800)
        let context = CGContext(data: nil, width: 1800, height: 1800, bitsPerComponent: 8, bytesPerRow: 0, space: pixels.colorSpace!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.draw(pixels, in: CGRect(x: 0, y: 0, width: 1800, height: 1800))
        let solid = try Pictures.file(.png, [context.makeImage()!])
        #expect(try read(solid).image.alphaInfo != .none)
        let small = try await UploadCopy.of(asset(solid, .png), solid, under: 2_000_000)
        defer { small.discard() }
        #expect(small.contentType == "image/jpeg")
        #expect(try read(small.file).image.width == 1800)
    }

    @Test(arguments: [UTType.gif, .png, UTType("public.heics")!]) func willNotStopAnAnimation(_ type: UTType) async throws {
        let file = try Pictures.file(type, [Pictures.drawn(300, 300), Pictures.drawn(300, 300, seed: 2)])
        #expect(try await UploadCopy.of(asset(file, type), file, under: .max).file == file, "small enough, it goes as it is")
        let error = await #expect(throws: SiteError.self) { try await UploadCopy.of(asset(file, type), file, under: 1000) }
        #expect(error == .tooLarge(UploadCopy.Trouble.moves.words))
    }

    @Test func saysSoWhenNothingIsSmallEnoughAndLeavesNothingBehind() async throws {
        let file = try Pictures.file(.jpeg, [Pictures.drawn(2000, 1500)]), scratch = Pictures.folder.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        await #expect(throws: SiteError.tooLarge(UploadCopy.Trouble.stillTooLarge.words)) { try await UploadCopy.of(asset(file, .jpeg), file, under: 5000, scratch: scratch) }
        #expect(try FileManager.default.contentsOfDirectory(atPath: scratch.path).isEmpty)
    }

    @Test func aHugePictureComesInWithWhatCanBeSeenThroughInIt() async throws {
        let file = try Pictures.file(.png, [Pictures.drawn(4200, 4200, grain: 120, clear: true)])
        #expect(MediaIntake.bytes(file) > MediaIntake.maxImageBytes)
        let intake = try await MediaIntake.read(file)
        #expect(intake.asset.contentType == "image/png" && intake.asset.file.hasSuffix(".png") && MediaIntake.bytes(intake.file) <= MediaIntake.maxImageBytes)
        #expect(color(try read(intake.file).image, 0.95, 0.95).a == 0)
    }
}

// A project of seven photos, as it was left on a phone by the app that sent
// them all inside /mcp, saved by this one.
extension LibraryTests {
    private func photos(_ library: Library, _ id: UUID) -> [MediaAsset] { library.records[id]!.document.media.compactMap { $0.asset }.compactMap { library.records[id]!.assets[$0] } }
    private func isHere(_ library: Library, _ id: UUID) -> Bool { photos(library, id).allSatisfy { FileManager.default.fileExists(atPath: library.store.url(of: $0, in: id).path) } }

    /// Seven photos, the fourth [large], some in a gallery, the first
    /// featured. The draft is on the site, and the first save stopped at the
    /// second photo.
    private func camper(large: URL) async throws -> UUID {
        let library = try library()
        let id = library.newPost(isProject: true)
        let assets = try (0..<7).map { n in
            let file = try n == 3 ? large : Pictures.file(.jpeg, [n == 5 ? Pictures.drawn(2400, 1800) : Pictures.drawn(120, 90, seed: UInt64(n + 1))]), asset = UUID()
            return try library.add(MediaIntake(file: file, asset: MediaAsset(id: asset, kind: .image, file: "\(asset.uuidString).jpeg", contentType: "image/jpeg", width: 4, height: 3)), to: id)
        }
        func photo(_ n: Int, _ caption: String = "") -> MediaBlock { MediaBlock(kind: .image, asset: assets[n].id, caption: caption) }
        library.edit(id) {
            $0.document = PostDocument(title: "PMF Truck Camper", blocks: [
                .paragraph(Paragraph(.body, "I made this camper.")), .media(photo(0)), .paragraph(Paragraph(.body, "I love it.")), .media(photo(1, "Ceiling")),
                .gallery([photo(2, "Framing"), photo(3, "Roof"), photo(4, "Skin")]), .media(photo(5)), .media(photo(6, "Done")),
            ])
            $0.details.project = ProjectFacts(started: "2025", ended: "2026")
            $0.details.image = .init(asset: assets[0].id)
        }
        // As that app stopped: a 413 it took for trouble.
        await site.judge { n, _ in n == 2 ? .trouble("status 413") : nil }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        await site.judge { _, _ in nil }
        library.close(id)
        return id
    }

    @Test func aDraftLeftByA413IsFinishedByTheNextSave() async throws {
        let large = try Pictures.file(.jpeg, [Pictures.drawn(4400, 3300, grain: 120)], quality: 1)
        #expect(MediaIntake.bytes(large) > MediaIntake.maxImageBytes)
        let original = try Data(contentsOf: large), id = try await camper(large: large)

        // Opened again, by an app that knows better.
        let library = try library()
        let before = try #require(library.records[id]), first = photos(library, id)[0].path
        #expect(first != nil && before.waiting.count == 6 && before.link != nil && isHere(library, id))
        let sentBefore = await site.images.count
        // The sixth is turned down part way for no reason known here.
        await site.take { n, sent in n != sentBefore + 5 && sent.bytes.count <= 25 * 1024 * 1024 }
        try await library.save(id)

        let sent = await site.images.dropFirst(sentBefore)
        #expect(sent.count == 7, "six photos, and one of them again smaller")
        let files = photos(library, id)
        #expect(sent.map { String($0.name.prefix(36)) } == [1, 2, 3, 4, 5, 5, 6].map { files[$0].id.uuidString })
        // The large one went as a copy, and its own file is as it was.
        let copy = sent[sent.startIndex + 2]
        #expect(copy.contentType == "image/jpeg" && copy.name.hasSuffix(".jpg") && copy.bytes.count <= MediaIntake.maxImageBytes)
        #expect(try Data(contentsOf: library.store.url(of: files[3], in: id)) == original)
        #expect(sent[sent.startIndex + 5].bytes.count <= sent[sent.startIndex + 4].bytes.count / 2)
        for n in [1, 2, 4, 6] { #expect(try sent.contains { $0.bytes == (try Data(contentsOf: library.store.url(of: files[n], in: id))) }, "photo \(n + 1) went as it is") }

        let record = library.records[id]!
        #expect(record.standing == .saved && library.failures[id] == nil && library.trouble == nil && library.progress.isEmpty)
        #expect(record.document == before.document && record.details == before.details && isHere(library, id))
        #expect(Set(files.compactMap(\.path)).count == 7 && files[0].path == first && files.allSatisfy { $0.failure == nil })
        let post = try #require(await site.the("prj_1"))
        #expect(post.content == record.markdown && post.content.matches(of: /\/media\/images\/a\/\d+\.jpg/).count == 7 && post.image == first)
        #expect(await site.all.count == 1)
        // And nothing more to send.
        try await library.save(id)
        #expect(await site.images.count == sentBefore + 7)
    }

    @Test func oneTheSiteNeverTakesIsNamedAndTheRestAreSaved() async throws {
        let id = try await camper(large: Pictures.file(.jpeg, [Pictures.drawn(3600, 2700, grain: 40)]))
        let library = try library(), before = library.records[id]!, roof = photos(library, id)[3].id.uuidString
        await site.take { _, sent in !sent.name.hasPrefix(roof) }
        let error = await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(error?.localizedDescription == "Your words were saved, but photo 4 of 7 (“Roof”) was not. It is larger than the site takes, even as a smaller copy. Crop it or export it at a smaller size, and put that in its place.")
        let tries = await site.images.filter { $0.name.hasPrefix(roof) }
        #expect(tries.count == 3 && zip(tries, tries.dropFirst()).allSatisfy { $1.bytes.count <= $0.bytes.count / 2 }, "a few tries, each smaller, and no more")
        #expect(await site.the("prj_1")?.content.contains("```gallery\n![Framing](/media/images/a/") == true)
        #expect(await site.the("prj_1")?.content.contains("Roof") == false)
        #expect(library.records[id]?.document == before.document && library.records[id]?.waiting.map(\.id.uuidString) == [roof] && isHere(library, id))

        // Through a quit, and then only that one goes.
        library.close(id)
        let again = try self.library(), sent = await site.images.count
        #expect(again.records[id]?.document == before.document && isHere(again, id))
        await site.take { _, _ in true }
        try await again.save(id)
        #expect(await site.images.count == sent + 1)
        #expect(await site.the("prj_1")?.content == again.records[id]?.markdown && again.records[id]?.standing == .saved)
    }

    /// What the site calls a file is never what its writer is told, and that
    /// more than one failed is.
    @Test func severalThatFailAreEachNamed() async throws {
        let id = try await camper(large: Pictures.file(.jpeg, [Pictures.drawn(3600, 2700, grain: 40)]))
        let library = try library(), names = photos(library, id).map(\.file), roof = photos(library, id)[3].id.uuidString
        await site.judge { _, sent in
            if sent.name == names[1] { return .refused("\(sent.name) could not be read.") }
            // Refused only as the smaller copy.
            return sent.name.hasPrefix(roof) ? sent.name.hasSuffix(".jpeg") ? .tooLarge("") : .refused("\(sent.name) could not be read.") : nil
        }
        let error = await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(error?.localizedDescription == "Your words were saved, but 2 photos were not.\nPhoto 2 of 7 (“Ceiling”): The photo could not be read.\nPhoto 4 of 7 (“Roof”): The photo could not be read.")
        #expect(library.records[id]?.waiting.count == 2)
    }

    @Test func troublePartWayNamesThePhotoAndGoesOnFromThere() async throws {
        let id = try await camper(large: Pictures.file(.jpeg, [Pictures.drawn(120, 90)]))
        let library = try library()
        await site.fail("image", .unanswered)
        let error = await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(error?.localizedDescription == "Photo 2 of 7 (“Ceiling”) was not uploaded. The connection was lost before the site answered. Try again to go on from there: what is already uploaded is not sent again.")
        #expect(library.trouble == .unanswered && library.records[id]?.waiting.count == 6)
        let sent = await site.images.count
        try await library.save(id)
        #expect(await site.images.count == sent + 6 && library.records[id]?.standing == .saved)
    }

    @Test func aLastSaveThatFailsIsNotTakenForAPhoto() async throws {
        let id = try await camper(large: Pictures.file(.jpeg, [Pictures.drawn(120, 90)]))
        let library = try library()
        await site.fail("update", .trouble("status 502"))
        let error = await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(error?.localizedDescription == "The photos already uploaded are on the site, but the words were not saved with them. The site had a problem: status 502. Try again to finish: those photos are not sent again.")
        #expect(library.records[id]?.waiting.isEmpty == true && photos(library, id).allSatisfy { $0.failure == nil })
        library.close(id)
        // The next app to open it has only the words to save.
        let again = try self.library(), sent = await site.images.count
        try await again.save(id)
        #expect(await site.images.count == sent && again.records[id]?.standing == .saved)
        #expect(await site.the("prj_1")?.content == again.records[id]?.markdown)
    }

    /// Readers never get a change with a photo missing because it was too
    /// large.
    @Test func whatReadersSeeWaitsForAPhotoThatIsTooLarge() async throws {
        let library = try library(), id = await shared(library)
        try await library.publish(id)
        let asset = try library.add(MediaIntake(file: Pictures.file(.jpeg, [Pictures.drawn(400, 300)]), asset: MediaAsset(kind: .image, file: "\(UUID().uuidString).jpeg", contentType: "image/jpeg", width: 4, height: 3)), to: id)
        library.edit(id) { $0.document.blocks.append(.media(MediaBlock(kind: .image, asset: asset.id))) }
        await site.take { _, _ in false }
        let error = await #expect(throws: SiteError.self) { try await library.showChanges(id) }
        #expect(error?.localizedDescription.hasPrefix("The photo was not uploaded. It is larger than the site takes") == true)
        #expect(await site.the("pst_1")?.content == "One.\n")
        await site.take { _, _ in true }
        try await library.showChanges(id)
        #expect(await site.the("pst_1")?.content.hasPrefix("One.\n\n![](/media/images/a/") == true)
    }

    @Test func leavingWhileAPhotoGoesUpKeepsItsFile() async throws {
        let id = try await camper(large: Pictures.file(.jpeg, [Pictures.drawn(120, 90)]))
        let library = try library()
        await site.pause("image")
        let saving = Task { try await library.save(id) }
        await until("going") { await site.isPaused }
        library.close(id)
        #expect(isHere(library, id))
        await site.resume()
        try await saving.value
        #expect(library.records[id]?.standing == .saved && isHere(library, id))
    }

    @Test func namesAPhotoByItsPlaceAndCaption() {
        let (one, two, video, cover) = (UUID(), UUID(), UUID(), UUID())
        var record = PostRecord(document: PostDocument(title: "T", blocks: [.media(MediaBlock(kind: .image, asset: one)), .media(MediaBlock(kind: .video, asset: video, caption: "Sawing")), .gallery([MediaBlock(kind: .image, path: "/media/images/a/1.jpg"), MediaBlock(kind: .image, asset: two, caption: String(repeating: "long ", count: 20))])]))
        for id in [one, two, video, cover] { record.assets[id] = MediaAsset(id: id, kind: id == video ? .video : .image, file: "x", contentType: "", width: 1, height: 1) }
        record.details.image = .init(asset: cover)
        #expect(record.name(of: one) == "photo 1 of 3" && record.name(of: video) == "the video (“Sawing”)" && record.name(of: cover) == "the featured photo")
        #expect(record.name(of: two) == "photo 3 of 3 (“\(String(repeating: "long ", count: 8))…”)")
    }
}
