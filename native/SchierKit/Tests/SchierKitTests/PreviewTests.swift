import AppKit
import AVFoundation
import CoreGraphics
import Foundation
import Testing
import WebKit
@testable import SchierKit

/// A draft's photos in its preview before they are on the site: what the site
/// is given, and the page itself in a web view, drawn as the site draws it
/// (test/gallery.test.ts) from an https address, as the real one is.
@MainActor @Suite(.serialized) final class PreviewTests {
    let root = URL.temporaryDirectory.appending(path: "preview-\(UUID().uuidString)")
    let store: PostStore

    init() throws { store = try PostStore(root: root) }
    deinit { try? FileManager.default.removeItem(at: root) }

    /// A photo of one color, kept with [record].
    private func photo(_ color: CGColor, _ width: Int, _ height: Int, in record: inout PostRecord) throws -> UUID {
        let asset = MediaAsset(kind: .image, file: "\(UUID().uuidString).png", contentType: "image/png", width: width, height: height)
        let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(color)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        try FileManager.default.createDirectory(at: store.media(record.id), withIntermediateDirectories: true)
        let out = CGImageDestinationCreateWithURL(store.url(of: asset, in: record.id) as CFURL, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(out, context.makeImage()!, nil)
        #expect(CGImageDestinationFinalize(out))
        record.assets[asset.id] = asset
        return asset.id
    }

    private let blue = CGColor(srgbRed: 0, green: 0, blue: 1, alpha: 1), red = CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1)
    private func addresses(_ text: String) -> [String] { text.matches(of: /schier-preview:\/\/[^)]+/).map { String($0.output) } }

    @Test func givesTheSiteAddressesThatSayNothing() throws {
        var record = PostRecord()
        let one = try photo(blue, 40, 20, in: &record), two = try photo(red, 20, 40, in: &record)
        record.document = PostDocument(title: "T", blocks: [
            .gallery([MediaBlock(kind: .image, asset: one, caption: "One"), MediaBlock(kind: .image, path: "/media/images/a/1.jpg", caption: "There"), MediaBlock(kind: .image, asset: two)]),
            .media(MediaBlock(kind: .image, asset: one, caption: "Again")),
        ])
        let before = record, files = PreviewFiles(store: store), post = files.post(record)
        let found = addresses(post.content)
        #expect(post.content == "```gallery\n![One](\(found[0]))\n![There](/media/images/a/1.jpg)\n![](\(found[1]))\n```\n\n![Again](\(found[0]))\n")
        #expect(files.files[found[0]] == .init(width: 40, height: 20, video: false, missing: false))
        for word in [root.path, one.uuidString, two.uuidString, record.id.uuidString, ".png"] { #expect(!post.content.localizedCaseInsensitiveContains(word)) }
        // The same while it is open, others the next time, and never the post's.
        #expect(files.post(record) == post)
        #expect(Set(addresses(PreviewFiles(store: store).post(record).content)).isDisjoint(with: found))
        #expect(record == before && addresses(record.markdown).isEmpty && addresses(record.fields.content).isEmpty)

        // On the site since, it is the site's.
        record.assets[one]?.path = "/media/images/a/2.jpg"
        #expect(files.post(record).content.hasPrefix("```gallery\n![One](/media/images/a/2.jpg)\n"))
        // One left, on its own.
        record.document.blocks = [record.document.blocks[0].with([MediaBlock(kind: .image, asset: two)])!]
        #expect(files.post(record).content == "![](\(found[1]))\n")
    }

    @Test(arguments: [("bytes=0-1", 0..<2), ("bytes=5-", 5..<10), ("bytes=-3", 7..<10), ("bytes=8-99", 8..<10), ("bytes=10-", nil), ("bytes=5-2", nil), ("lines=1-2", nil), (nil, nil)] as [(String?, Range<Int>?)])
    func readsWhatAPlayerAsksFor(_ header: String?, _ wanted: Range<Int>?) {
        #expect(PreviewFiles.range(header, of: 10) == wanted)
    }

    // MARK: The page

    /// What the site makes of a gallery, and of a photo, whose files it has
    /// never seen.
    private func gallery(_ items: [(String, String)]) -> String {
        #"<div class="gallery" style="--gallery-wide:1.3333"><div class="gallery__track" tabindex="0" role="group">"# + items.map { #"<figure class="gallery__item"><div class="gallery__frame"><img src="\#($0.0)" alt="\#($0.1)" /></div>"# + ($0.1.isEmpty ? "" : "<figcaption>\($0.1)</figcaption>") + "</figure>" }.joined() + "</div></div>"
    }

    private func page(_ body: String, _ files: PreviewFiles) async throws -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(files, forURLScheme: PreviewFiles.scheme)
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 400, height: 800), configuration: configuration)
        let css = try String(contentsOf: URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../src/styles.css"), encoding: .utf8)
        // The galleries' part of the site's stylesheet, which is plain CSS.
        let galleries = css[css.range(of: "/* GALLERIES */")!.lowerBound..<css.range(of: "/* LARGE VIEW */")!.lowerBound]
        let html = PreviewPage.html(title: "T", body: body, stylesheets: [], isDark: false, files: files.files).replacing("</head>", with: "<style>* { margin: 0; padding: 0; box-sizing: border-box; } .site-page { width: calc(100% - 2.5rem); margin-inline: auto; } \(galleries.dropFirst(15))</style></head>")
        web.loadHTMLString(html, baseURL: URL(string: "https://example.invalid"))
        try await until(web, "!!document.querySelector('article') && document.readyState === 'complete'")
        return web
    }

    private func ask<T>(_ web: WKWebView, _ script: String, _ location: SourceLocation = #_sourceLocation) async throws -> T {
        try #require(try await web.evaluateJavaScript(script) as? T, sourceLocation: location)
    }

    private func until(_ web: WKWebView, _ test: String, _ location: SourceLocation = #_sourceLocation) async throws {
        for _ in 0..<100 {
            if try await web.evaluateJavaScript(test) as? Bool == true { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        Issue.record("never: \(test)", sourceLocation: location)
    }

    @Test func drawsWhatIsOnlyHereAtItsSize() async throws {
        var record = PostRecord()
        let one = try photo(blue, 400, 200, in: &record), two = try photo(red, 300, 400, in: &record)
        record.document = PostDocument(title: "T", blocks: [.gallery([MediaBlock(kind: .image, asset: one, caption: "One"), MediaBlock(kind: .image, asset: two)]), .media(MediaBlock(kind: .image, asset: two, caption: "Alone"))])
        let files = PreviewFiles(store: store), found = addresses(files.post(record).content)
        let web = try await page(gallery([(found[0], "One"), (found[1], "")]) + #"<p><img src="\#(found[1])" alt="Alone" /></p>"#, files)
        try await until(web, "[...document.images].length === 3 && [...document.images].every((i) => i.complete && i.naturalWidth > 0)")
        #expect(try await ask(web, "[...document.images].map((i) => i.naturalWidth + 'x' + i.naturalHeight).join()") == "400x200,300x400,300x400")
        try await until(web, "!!document.querySelector('.gallery--live')")
        // Each its own shape, and both one height, from the wider.
        #expect(try await ask(web, "[...document.querySelectorAll('.gallery__item')].map((i) => i.style.getPropertyValue('--ar')).join()") == "2.0000,0.7500")
        #expect(try await ask(web, "document.querySelector('.gallery').style.getPropertyValue('--gallery-wide')") == "2.0000")
        #expect(try await ask(web, "(() => { const [a, b] = [...document.querySelectorAll('.gallery img')].map((i) => i.getBoundingClientRect()); return Math.abs(a.height - b.height) < 0.5 && Math.abs(a.top - b.top) < 0.5 && Math.abs(b.width / b.height - 0.75) < 0.02 })()") == true)
        #expect(try await ask(web, "(() => { const b = document.querySelector('.gallery img').getBoundingClientRect(); return b.width > 300 && Math.abs(b.width / b.height - 2) < 0.02 })()") == true)
        #expect(try await ask(web, "document.querySelector('p figure figcaption').textContent") == "Alone")

        // Opened from the strip, it is that strip's; closed, it is shown there.
        _ = try await web.evaluateJavaScript("document.querySelector('.gallery img').click()")
        try await until(web, "document.querySelector('.lightbox__count')?.textContent === '1 of 2'")
        #expect(try await ask(web, "document.querySelector('.lightbox img').src") == found[0])
        _ = try await web.evaluateJavaScript("document.querySelector('.lightbox__next').click()")
        try await until(web, "document.querySelector('.lightbox__count').textContent === '2 of 2'")
        _ = try await web.evaluateJavaScript("document.querySelector('.lightbox__close').click()")
        try await until(web, "!document.querySelector('.lightbox') && document.querySelector('.gallery__track').scrollLeft > 200")
        // And the one by itself is alone.
        _ = try await web.evaluateJavaScript("document.querySelector('p img').click()")
        try await until(web, "document.querySelector('.lightbox__count')?.hidden === true")
    }

    @Test func saysWhichFileIsGoneAndShowsTheRest() async throws {
        var record = PostRecord()
        let one = try photo(blue, 400, 200, in: &record), two = try photo(red, 300, 400, in: &record), broken = try photo(red, 200, 200, in: &record)
        try FileManager.default.removeItem(at: store.url(of: record.assets[one]!, in: record.id))
        try Data("not a photo".utf8).write(to: store.url(of: record.assets[broken]!, in: record.id))
        // One whose record went too.
        let unknown = UUID()
        record.document = PostDocument(title: "T", blocks: [.gallery([one, two, broken, unknown].map { MediaBlock(kind: .image, asset: $0, caption: "C") })])
        let files = PreviewFiles(store: store), found = addresses(files.post(record).content)
        #expect(found.map { files.files[$0]!.missing } == [true, false, true, true])
        let web = try await page(gallery(found.map { ($0, "C") }) + "<p>After.</p>", files)
        try await until(web, "document.images.length === 1 && document.images[0].naturalWidth === 300")
        #expect(try await ask(web, "[...document.querySelectorAll('.gallery__item')].map((i) => i.querySelector('.missing-file, img').className.split(' ')[0]).join()") == "missing-file,sized,missing-file,missing-file")
        #expect(try await ask(web, "document.querySelector('.missing-file').textContent") == "This photo is no longer on this device.")
        #expect(try await ask(web, "document.querySelectorAll('figcaption').length") == 4)
        #expect(try await ask(web, "document.querySelector('h1').getBoundingClientRect().bottom <= document.querySelector('.gallery').getBoundingClientRect().top") == true)
    }

    /// Only what this draft shows is given, whatever is asked for, and the
    /// page's own scripts cannot read even that.
    @Test func givesNothingElse() async throws {
        var mine = PostRecord(), other = PostRecord()
        let one = try photo(blue, 40, 20, in: &mine), two = try photo(red, 20, 40, in: &other)
        mine.document = PostDocument(title: "T", blocks: [.media(MediaBlock(kind: .image, asset: one))])
        other.document = PostDocument(title: "T", blocks: [.media(MediaBlock(kind: .image, asset: two))])
        let files = PreviewFiles(store: store), found = addresses(files.post(mine).content), others = addresses(PreviewFiles(store: store).post(other).content)
        let web = try await page(#"<p><img src="\#(found[0])" alt="" /></p>"#, files)
        func loads(_ address: String) async throws -> Bool {
            try #require(try await web.callAsyncJavaScript("return await new Promise((done) => { const i = new Image(); i.onload = () => done(true); i.onerror = () => done(false); i.src = address })", arguments: ["address": address], contentWorld: .page) as? Bool)
        }
        #expect(try await loads(found[0]))
        for address in [others[0], "\(PreviewFiles.scheme)://\(two.uuidString)/", "\(PreviewFiles.scheme)://\(other.id.uuidString)/media/\(other.assets[two]!.file)", found[0] + "../" + other.assets[two]!.file, store.url(of: other.assets[two]!, in: other.id).absoluteString] {
            #expect(try await !loads(address), "\(address)")
        }
        let read = try await web.callAsyncJavaScript("try { await fetch(address); return 'read' } catch { return 'refused' }", arguments: ["address": found[0]], contentWorld: .page) as? String
        #expect(read == "refused")
    }

    @Test func playsAVideoThatIsOnlyHere() async throws {
        var record = PostRecord()
        let asset = MediaAsset(kind: .video, file: "\(UUID().uuidString).mov", contentType: "video/quicktime", width: 320, height: 180)
        try FileManager.default.createDirectory(at: store.media(record.id), withIntermediateDirectories: true)
        try await clip(store.url(of: asset, in: record.id))
        record.assets[asset.id] = asset
        record.document = PostDocument(title: "T", blocks: [.media(MediaBlock(kind: .video, asset: asset.id, caption: "Sawing"))])
        let files = PreviewFiles(store: store), found = addresses(files.post(record).content)
        let web = try await page(#"<p><img src="\#(found[0])" alt="Sawing" /></p>"#, files)
        // A page that is nowhere does not load its videos.
        let window = NSWindow(contentRect: CGRect(x: -5000, y: 0, width: 400, height: 800), styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = web
        window.orderFrontRegardless()
        defer { window.close() }
        try await until(web, "(document.querySelector('figure video')?.readyState ?? 0) >= 1")
        #expect(try await ask(web, "(() => { const v = document.querySelector('video'); return [v.videoWidth, v.videoHeight, v.controls, v.nextSibling.textContent].join() })()") == "320,180,true,Sawing")
    }

    /// A second of black, as a phone would keep it.
    private func clip(_ file: URL) async throws {
        let writer = try AVAssetWriter(outputURL: file, fileType: .mov)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 320, AVVideoHeightKey: 180])
        let frames = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
        writer.add(input)
        writer.startWriting()
        writer.startSession(atSourceTime: .zero)
        for n in 0..<10 {
            while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(5)) }
            var buffer: CVPixelBuffer?
            CVPixelBufferCreate(nil, 320, 180, kCVPixelFormatType_32BGRA, nil, &buffer)
            frames.append(buffer!, withPresentationTime: CMTime(value: CMTimeValue(n), timescale: 10))
        }
        input.markAsFinished()
        await writer.finishWriting()
        #expect(writer.status == .completed)
    }
}
