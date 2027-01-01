import Foundation
import ImageIO
import UniformTypeIdentifiers
import WebKit

/// A draft's photos and videos that are only on this device, for one look at
/// its preview.
///
/// The site draws the preview, so it is given the post with an address where
/// each of these goes. An address is made up for this preview alone and says
/// nothing of the file. Only this answers it, in the preview's own web view
/// (App/ReaderView.swift), and only for these files. Nothing is uploaded, and
/// no address is ever in the post itself or kept.
@MainActor
public final class PreviewFiles: NSObject, WKURLSchemeHandler {
    public nonisolated static let scheme = "schier-preview"

    /// What the page is told of one (src/lib/appPage.ts).
    public struct File: Encodable, Hashable, Sendable {
        public var width: Int
        public var height: Int
        public var video: Bool
        public var missing: Bool
    }

    private let store: PostStore
    private var addresses: [UUID: String] = [:]
    private var places: [String: URL] = [:]
    /// What the post being shown uses, by address.
    public private(set) var files: [String: File] = [:]

    public init(store: PostStore) { self.store = store }

    /// The post as the site would be given it were every file there.
    public func post(_ record: PostRecord) -> SitePost {
        func place(_ media: MediaBlock) -> String? { record.path(media) ?? media.asset.map { self.address(of: $0, media.kind, in: record) } }
        let content = MarkdownWriter(path: place).write(record.document), fields = record.fields
        // A project's page has its featured photo too, which may be one of
        // the text's, and then it is at the same address.
        let image = record.details.image.flatMap { place(MediaBlock(kind: .image, asset: $0.asset, path: $0.path)) } ?? ""
        var post = SitePost(id: "preview-\(record.id)", slug: record.wantedSlug, title: fields.title, content: content, summary: fields.summary, tags: fields.tags, image: image, accent: record.accent, project: fields.project)
        post.updatedAt = "\(post.asDrawn.content.hashValue)"
        return post
    }

    private func address(of id: UUID, _ kind: MediaBlock.Kind, in record: PostRecord) -> String {
        if let known = addresses[id] { return known }
        let address = "\(Self.scheme)://\(UUID().uuidString.lowercased())/"
        addresses[id] = address
        let asset = record.assets[id]
        let file = asset.map { store.url(of: $0, in: record.id) }
        places[address] = file
        files[address] = File(width: asset?.width ?? 0, height: asset?.height ?? 0, video: kind == .video, missing: !(file.map { Self.canRead($0, kind) } ?? false))
        return address
    }

    private static func canRead(_ file: URL, _ kind: MediaBlock.Kind) -> Bool {
        switch kind {
        case .image: CGImageSourceCreateWithURL(file as CFURL, nil).map { CGImageSourceGetType($0) != nil } ?? false
        case .video: FileManager.default.isReadableFile(atPath: file.path)
        }
    }

    // MARK: Answering the web view

    private var going: [ObjectIdentifier: Task<Void, Never>] = [:]

    public func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let key = ObjectIdentifier(task)
        going[key] = Task {
            do {
                guard let url = task.request.url, case let address = url.absoluteString.prefix(while: { $0 != "#" }), let file = places[String(address)], let known = files[String(address)], !known.missing else { throw URLError(.fileDoesNotExist) }
                if known.video { try await send(file, at: url, to: task) } else {
                    let (data, type) = try await Self.photo(file)
                    try Task.checkCancellation()
                    task.didReceive(Self.answer(url, 200, ["Content-Type": type, "Content-Length": "\(data.count)"]))
                    task.didReceive(data)
                }
                task.didFinish()
            } catch {
                // One that was stopped must not be answered at all.
                if !Task.isCancelled { task.didFailWithError(error) }
            }
            going[key] = nil
        }
    }

    public func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        going.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    /// As much of a video as was asked for, a piece at a time, since it may be
    /// too large to hold.
    private func send(_ file: URL, at url: URL, to task: WKURLSchemeTask) async throws {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        let bytes = Int(try handle.seekToEnd()), part = Self.range(task.request.value(forHTTPHeaderField: "Range"), of: bytes)
        let wanted = part ?? 0..<bytes
        var headers = ["Content-Type": UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "video/mp4", "Content-Length": "\(wanted.count)", "Accept-Ranges": "bytes"]
        if part != nil { headers["Content-Range"] = "bytes \(wanted.lowerBound)-\(wanted.upperBound - 1)/\(bytes)" }
        task.didReceive(Self.answer(url, part == nil ? 200 : 206, headers))
        try handle.seek(toOffset: UInt64(wanted.lowerBound))
        var left = wanted.count
        while left > 0, let data = try handle.read(upToCount: min(left, 512 * 1024)), !data.isEmpty {
            task.didReceive(data)
            left -= data.count
            // The page may say it has enough.
            await Task.yield()
            try Task.checkCancellation()
        }
    }

    private static func answer(_ url: URL, _ status: Int, _ headers: [String: String]) -> HTTPURLResponse {
        HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers.merging(["Cache-Control": "no-store"]) { a, _ in a })!
    }

    /// The longest side a photo is given at, the most the site gives one
    /// (WIDTHS in src/lib/media.ts): a gallery of photos as large as a phone
    /// takes them is more than a page can hold.
    static let pixels = 2560

    /// A photo upright and no larger than that, or as it is if it moves.
    @concurrent private static func photo(_ file: URL) async throws -> (Data, type: String) {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil), let type = CGImageSourceGetType(source).flatMap({ UTType($0 as String) }) else { throw URLError(.cannotDecodeContentData) }
        if CGImageSourceGetCount(source) > 1, type.conforms(to: .gif) || type.conforms(to: .webP) || type.conforms(to: .png) { return (try Data(contentsOf: file), type.preferredMIMEType ?? "image/gif") }
        guard let picture = await MediaIntake.picture(of: file, kind: .image, pixels: pixels) else { throw URLError(.cannotDecodeContentData) }
        // What can be seen through stays so.
        let isOpaque = [.none, .noneSkipFirst, .noneSkipLast].contains(picture.alphaInfo)
        let out = NSMutableData(), format = isOpaque ? UTType.jpeg : .png
        guard let made = CGImageDestinationCreateWithData(out, format.identifier as CFString, 1, nil) else { throw URLError(.cannotDecodeContentData) }
        CGImageDestinationAddImage(made, picture, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        guard CGImageDestinationFinalize(made) else { throw URLError(.cannotDecodeContentData) }
        return (out as Data, format.preferredMIMEType!)
    }

    /// The part of a file [bytes] long a request's Range header asks for, or
    /// nil for all of it. Players ask for a video in parts.
    nonisolated static func range(_ header: String?, of bytes: Int) -> Range<Int>? {
        guard let match = header?.wholeMatch(of: /bytes=(\d*)-(\d*)/), bytes > 0 else { return nil }
        switch (Int(match.1), Int(match.2)) {
        case (let from?, let to): return from < bytes && from <= to ?? from ? from..<min(bytes, (to ?? bytes - 1) + 1) : nil
        case (nil, let last?) where last > 0: return max(0, bytes - last)..<bytes
        default: return nil
        }
    }
}
