import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A photo as it is sent: the file itself whenever that is small enough,
/// else a smaller copy made for the one upload. The file kept with the post
/// is only ever read.
struct UploadCopy: Sendable {
    let file: URL
    let contentType: String
    let name: String
    let bytes: Int
    private let isMade: Bool

    /// [asset], whose file is [file], in no more than [limit] bytes. Throws
    /// SiteError.tooLarge when that would take more than making it smaller.
    static func of(_ asset: MediaAsset, _ file: URL, under limit: Int, scratch: URL = .temporaryDirectory) async throws -> UploadCopy {
        let bytes = MediaIntake.bytes(file)
        if bytes <= limit { return UploadCopy(file: file, contentType: asset.contentType, name: asset.file, bytes: bytes, isMade: false) }
        do {
            let small = try smaller(file, under: limit, scratch: scratch)
            // The name is where the site reads the type from.
            let name = (asset.file as NSString).deletingPathExtension + ".\(small.file.pathExtension)"
            return UploadCopy(file: small.file, contentType: small.type.preferredMIMEType!, name: name, bytes: MediaIntake.bytes(small.file), isMade: true)
        } catch let why as Trouble { throw SiteError.tooLarge(why.words) }
    }

    /// Done with, whether it went up or not.
    func discard() { if isMade { try? FileManager.default.removeItem(at: file) } }

    enum Trouble: Error {
        case unreadable, moves, stillTooLarge

        var words: String {
            switch self {
            case .unreadable: "It is larger than the site takes, and a smaller copy of it could not be made. Export it again at a smaller size, and put that in its place."
            case .moves: "It is an animation larger than the site takes, and a smaller copy of it would not move. Make it shorter or smaller, and put that in its place."
            case .stillTooLarge: "It is larger than the site takes, even as a smaller copy. Crop it or export it at a smaller size, and put that in its place."
            }
        }
    }

    /// The sizes and qualities tried, best first: the longest side the site
    /// keeps anyway, down to one still sharp across a screen.
    private static let steps: [(pixels: Int, quality: Double)] = [(MediaIntake.maxPixels, 0.9), (MediaIntake.maxPixels, 0.8), (3200, 0.8), (2560, 0.8), (2048, 0.75), (1600, 0.7)]

    /// A copy of the photo in [file] in no more than [limit] bytes, upright,
    /// with when it was taken and nothing else said of it. It is a JPEG, or
    /// a PNG if any of it can be seen through.
    static func smaller(_ file: URL, under limit: Int, scratch: URL = .temporaryDirectory) throws -> (file: URL, type: UTType, width: Int, height: Int) {
        // Read a piece at a time, and nothing decoded is kept.
        let uncached = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(file as CFURL, uncached), let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, uncached) as? [CFString: Any] else { throw Trouble.unreadable }
        // A TIFF's pages, or what a HEIC keeps beside its photo, do not move.
        let moving: [UTType] = [.gif, .webP, .png, UTType("public.heics"), UTType("public.avif")].compactMap { $0 }
        if CGImageSourceGetCount(source) > 1, let type = CGImageSourceGetType(source).flatMap({ UTType($0 as String) }), moving.contains(where: { type.conforms(to: $0) }) { throw Trouble.moves }

        let exif = properties[kCGImagePropertyExifDictionary] as? [CFString: Any]
        let taken = [kCGImagePropertyExifDateTimeOriginal, kCGImagePropertyExifOffsetTimeOriginal].reduce(into: [CFString: Any]()) { $0[$1] = exif?[$1] }
        let longest = max(properties[kCGImagePropertyPixelWidth] as? Int ?? 0, properties[kCGImagePropertyPixelHeight] as? Int ?? 0)
        var last: (pixels: Int, isLossless: Bool)?
        for step in steps {
            try Task.checkCancellation()
            let pixels = min(step.pixels, longest)
            // A PNG has no quality to lower.
            if let last, last.isLossless, last.pixels == pixels { continue }
            let made: (file: URL, type: UTType, width: Int, height: Int)? = try autoreleasepool {
                let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCache: false, kCGImageSourceThumbnailMaxPixelSize: pixels] as CFDictionary
                guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { throw Trouble.unreadable }
                let type: UTType = isClear(image) ? .png : .jpeg
                last = (pixels, type == .png)
                let copy = scratch.appending(path: "\(UUID().uuidString).\(type == .png ? "png" : "jpg")")
                guard let out = CGImageDestinationCreateWithURL(copy as CFURL, type.identifier as CFString, 1, nil) else { throw Trouble.unreadable }
                CGImageDestinationAddImage(out, image, [kCGImageDestinationLossyCompressionQuality: step.quality, kCGImagePropertyExifDictionary: taken] as CFDictionary)
                let isWritten = CGImageDestinationFinalize(out)
                guard isWritten, MediaIntake.bytes(copy) <= limit else {
                    try? FileManager.default.removeItem(at: copy)
                    if !isWritten { throw Trouble.unreadable }
                    return nil
                }
                return (copy, type, image.width, image.height)
            }
            if let made { return made }
        }
        throw Trouble.stillTooLarge
    }

    /// Whether any of [image] can be seen through. Many a PNG has room for
    /// that and uses none of it.
    private static func isClear(_ image: CGImage) -> Bool {
        if [.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo) { return false }
        let (width, height) = (image.width, image.height)
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue), let data = context.data else { return true }
        context.setBlendMode(.copy)
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return UnsafeRawBufferPointer(start: data, count: context.bytesPerRow * height).contains { $0 < 255 }
    }
}
