import AVFoundation
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A photo or video on its way into a post: checked, measured, and made
/// something the site takes (src/server/uploads.ts and video.ts). The
/// original is kept as it is when it can be; the site takes out its
/// location and turns it upright.
public struct MediaIntake: Sendable {
    public let file: URL
    public let asset: MediaAsset

    /// A file already read, and where the site has it if it does.
    public init(file: URL, asset: MediaAsset, path: String? = nil, video: VideoStatus? = nil) {
        self.file = file
        var asset = asset
        asset.path = path ?? asset.path
        asset.video = video ?? asset.video
        self.asset = asset
    }

    public struct Refusal: LocalizedError, Hashable {
        public let errorDescription: String?
        public init(_ why: String) { errorDescription = why }
    }

    /// The most the site takes, with room for how it is sent.
    static let maxImageBytes = 24 * 1024 * 1024
    static let maxVideoBytes = 500 * 1024 * 1024
    /// The longest side the site keeps.
    static let maxPixels = 4000

    /// Reads [file], writing anything it has to make into [scratch].
    public static func read(_ file: URL, scratch: URL = .temporaryDirectory) async throws -> MediaIntake {
        let type = UTType(filenameExtension: file.pathExtension) ?? .data
        return type.conforms(to: .movie) || type.conforms(to: .video) ? try await video(file, type) : try image(file, scratch)
    }

    /// The same for bytes from the clipboard.
    public static func read(_ data: Data, type: UTType, scratch: URL = .temporaryDirectory) async throws -> MediaIntake {
        let file = scratch.appending(path: "\(UUID().uuidString).\(type.preferredFilenameExtension ?? "bin")")
        try data.write(to: file)
        return try await read(file, scratch: scratch)
    }

    private static func image(_ file: URL, _ scratch: URL) throws -> MediaIntake {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil), let name = CGImageSourceGetType(source), let type = UTType(name as String),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int, let height = properties[kCGImagePropertyPixelHeight] as? Int
        else { throw Refusal("That is not a photo this app can read.") }
        // Orientations 5 to 8 lie on their side.
        let turned = (properties[kCGImagePropertyOrientation] as? Int ?? 1) >= 5
        let size = turned ? (height, width) : (width, height)
        let bytes = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        let known: [UTType] = [.jpeg, .png, .gif, .webP, .heic, .heif, .tiff]

        if known.contains(where: { type.conforms(to: $0) }), bytes <= maxImageBytes {
            return made(file, .image, type, size)
        }
        guard !type.conforms(to: .gif) else { throw Refusal("That GIF is too large: the site takes up to 25 MB.") }
        // Too large, or raw: a JPEG as large as the site would keep, with
        // when it was taken.
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: min(maxPixels, max(width, height))]
        let small = scratch.appending(path: "\(UUID().uuidString).jpg")
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary), let out = CGImageDestinationCreateWithURL(small as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw Refusal("That photo could not be read.")
        }
        let exif = properties[kCGImagePropertyExifDictionary] as? [CFString: Any]
        let taken = [kCGImagePropertyExifDateTimeOriginal, kCGImagePropertyExifOffsetTimeOriginal].reduce(into: [CFString: Any]()) { $0[$1] = exif?[$1] }
        CGImageDestinationAddImage(out, image, [kCGImageDestinationLossyCompressionQuality: 0.9, kCGImagePropertyExifDictionary: taken] as CFDictionary)
        guard CGImageDestinationFinalize(out) else { throw Refusal("That photo could not be read.") }
        return made(small, .image, .jpeg, (image.width, image.height))
    }

    private static func video(_ file: URL, _ type: UTType) async throws -> MediaIntake {
        let bytes = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard bytes <= maxVideoBytes else { throw Refusal("That video is \(bytes / 1_048_576) MB, and the site takes up to 500 MB.") }
        guard ["mp4", "m4v", "mov", "webm"].contains(file.pathExtension.lowercased()) else { throw Refusal("The site takes MP4, MOV and WebM videos.") }
        let asset = AVURLAsset(url: file)
        guard let track = try await asset.loadTracks(withMediaType: .video).first else { throw Refusal("That is not a video this app can read.") }
        let (natural, transform) = try await track.load(.naturalSize, .preferredTransform)
        let size = natural.applying(transform)
        return made(file, .video, type, (Int(abs(size.width)), Int(abs(size.height))))
    }

    private static func made(_ file: URL, _ kind: MediaBlock.Kind, _ type: UTType, _ size: (Int, Int)) -> MediaIntake {
        let id = UUID()
        let suffix = type.preferredFilenameExtension ?? file.pathExtension
        return MediaIntake(file: file, asset: MediaAsset(id: id, kind: kind, file: "\(id.uuidString).\(suffix)", contentType: type.preferredMIMEType ?? "application/octet-stream", width: size.0, height: size.1))
    }

    /// A picture of [file] no larger than [pixels] on its long side, upright:
    /// a photo itself, or a video's first frame.
    public static func picture(of file: URL, kind: MediaBlock.Kind, pixels: Int) async -> CGImage? {
        switch kind {
        case .image:
            guard let source = CGImageSourceCreateWithURL(file as CFURL, nil) else { return nil }
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: pixels, kCGImageSourceShouldCacheImmediately: true]
            return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        case .video:
            let generator = AVAssetImageGenerator(asset: AVURLAsset(url: file))
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: pixels, height: pixels)
            return try? await generator.image(at: .zero).image
        }
    }
}
