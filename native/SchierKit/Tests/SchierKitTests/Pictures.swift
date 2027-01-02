import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

/// Pictures for the upload tests, as heavy as a phone's.
enum Pictures {
    static let folder = URL.temporaryDirectory.appending(path: "schier-pictures/\(UUID().uuidString)", directoryHint: .isDirectory)

    /// A picture with grain on it: a smooth one is a tenth of a photo's size.
    /// Its left half is red and its right blue, with a white band along the
    /// top, so that one lying on its side, or flipped, can be told.
    static func drawn(_ width: Int, _ height: Int, grain: Int = 24, clear: Bool = false, seed: UInt64 = 1) -> CGImage {
        let space = CGColorSpace(name: CGColorSpace.sRGB)!, (w, h) = (CGFloat(width), CGFloat(height))
        let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: (clear ? CGImageAlphaInfo.premultipliedLast : .noneSkipLast).rawValue)!
        func fill(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ rect: CGRect) {
            context.setFillColor(CGColor(srgbRed: r, green: g, blue: b, alpha: 1))
            context.fill(rect)
        }
        fill(0.75, 0.2, 0.2, CGRect(x: 0, y: 0, width: w / 2, height: h))
        fill(0.2, 0.25, 0.75, CGRect(x: w / 2, y: 0, width: w / 2, height: h))
        fill(0.9, 0.9, 0.9, CGRect(x: 0, y: h * 7 / 8, width: w, height: h / 8))

        // Noise laid over it in bands, as wide as it is so that a PNG finds
        // nothing said twice in it.
        let band = 128
        var state = seed &* 0x9E37_79B9_7F4A_7C15 | 1, noise = [UInt64](repeating: 0, count: width * band / 2)
        for i in noise.indices { state ^= state << 13; state ^= state >> 7; state ^= state << 17; noise[i] = state }
        let tile = CGImage(width: width, height: band, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: space, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue), provider: CGDataProvider(data: noise.withUnsafeBytes { Data($0) } as CFData)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
        context.interpolationQuality = .none
        context.setAlpha(min(CGFloat(grain) / 128, 1))
        context.draw(tile, in: CGRect(x: 0, y: 0, width: width, height: band), byTiling: true)
        // A clear corner, at the bottom right.
        if clear { context.clear(CGRect(x: w * 3 / 4, y: 0, width: w / 4, height: h / 4)) }
        return context.makeImage()!
    }

    /// Writes [frames] to a file of [type], more than one being an animation.
    static func file(_ type: UTType, _ frames: [CGImage], quality: Double = 0.9, orientation: Int = 1) throws -> URL {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: "\(UUID().uuidString).\(type.preferredFilenameExtension!)")
        let out = try #require(CGImageDestinationCreateWithURL(file as CFURL, type.identifier as CFString, frames.count, nil))
        for frame in frames {
            CGImageDestinationAddImage(out, frame, [
                kCGImagePropertyOrientation: orientation, kCGImageDestinationLossyCompressionQuality: quality,
                kCGImagePropertyExifDictionary: [kCGImagePropertyExifDateTimeOriginal: "2026:07:04 18:20:00", kCGImagePropertyExifOffsetTimeOriginal: "-07:00"],
                kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 49.5, kCGImagePropertyGPSLatitudeRef: "N"],
            ] as CFDictionary)
        }
        #expect(CGImageDestinationFinalize(out))
        return file
    }

    static func bytes(_ file: URL) -> Int { (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int) ?? 0 }
}
