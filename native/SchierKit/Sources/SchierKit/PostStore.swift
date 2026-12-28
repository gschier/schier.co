import Foundation

/// The files on this device. Each post is a folder:
///
///     Posts/{id}/post.json            the record
///     Posts/{id}/post.previous.json   the one before it
///     Posts/{id}/media/...            its photos and videos
///
/// A record is written whole to a new file and moved into place, so a crash
/// or a full disk never leaves half of one, and one that cannot be read is
/// set aside and the one before it used.
public struct PostStore: Sendable {
    public let root: URL
    private var posts: URL { root.appending(path: "Posts", directoryHint: .isDirectory) }

    public init(root: URL) throws {
        self.root = root
        try FileManager.default.createDirectory(at: root.appending(path: "Posts"), withIntermediateDirectories: true)
    }

    public func folder(_ id: UUID) -> URL { posts.appending(path: id.uuidString, directoryHint: .isDirectory) }
    public func media(_ id: UUID) -> URL { folder(id).appending(path: "media", directoryHint: .isDirectory) }
    public func url(of asset: MediaAsset, in id: UUID) -> URL { media(id).appending(path: asset.file) }

    /// Every post, and the ones whose files could not be read at all.
    public func load() -> (records: [PostRecord], unreadable: [URL]) {
        var records: [PostRecord] = [], unreadable: [URL] = []
        for folder in (try? FileManager.default.contentsOfDirectory(at: posts, includingPropertiesForKeys: nil)) ?? [] where UUID(uuidString: folder.lastPathComponent) != nil {
            if let record = read(folder) { records.append(record) } else { unreadable.append(folder) }
        }
        return (records, unreadable)
    }

    private func read(_ folder: URL) -> PostRecord? {
        let current = folder.appending(path: "post.json"), previous = folder.appending(path: "post.previous.json")
        if let data = try? Data(contentsOf: current) {
            if let record = try? JSONDecoder().decode(PostRecord.self, from: data) { return record }
            // Not overwritten by the next save, in case it can be mended.
            try? FileManager.default.moveItem(at: current, to: folder.appending(path: "post.unreadable-\(Int(Date().timeIntervalSince1970)).json"))
        }
        return (try? Data(contentsOf: previous)).flatMap { try? JSONDecoder().decode(PostRecord.self, from: $0) }
    }

    public func save(_ record: PostRecord) throws {
        let files = FileManager.default
        let folder = folder(record.id)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = try encoder.encode(record)
        let current = folder.appending(path: "post.json"), next = folder.appending(path: "post.next.json"), previous = folder.appending(path: "post.previous.json")
        try data.write(to: next)
        if files.fileExists(atPath: current.path) {
            _ = try? files.removeItem(at: previous)
            try files.moveItem(at: current, to: previous)
        }
        try files.moveItem(at: next, to: current)
    }

    public func delete(_ id: UUID) throws {
        if FileManager.default.fileExists(atPath: folder(id).path) { try FileManager.default.removeItem(at: folder(id)) }
    }

    /// Copies [file] into the post's folder under a name of its own.
    public func keep(_ file: URL, named name: String, in id: UUID) throws {
        try FileManager.default.createDirectory(at: media(id), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: file, to: media(id).appending(path: name))
    }

    /// Deletes files of photos no longer anywhere in [record]. Done when a
    /// post is closed, once undo can no longer bring them back.
    public func tidy(_ record: PostRecord) {
        let used = Set(record.assets.values.map(\.file))
        for file in (try? FileManager.default.contentsOfDirectory(at: media(record.id), includingPropertiesForKeys: nil)) ?? [] where !used.contains(file.lastPathComponent) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    // MARK: What the site said, kept to be shown offline

    public func cached<T: Decodable>(_ type: T.Type, _ name: String) -> T? {
        (try? Data(contentsOf: root.appending(path: "Site/\(name).json"))).flatMap { try? JSONDecoder().decode(type, from: $0) }
    }

    public func cache(_ value: some Encodable, _ name: String) {
        let url = root.appending(path: "Site/\(name).json")
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(value).write(to: url, options: .atomic)
    }

    /// Forgets what the site said, at sign-out. Posts stay.
    public func forgetSite() {
        try? FileManager.default.removeItem(at: root.appending(path: "Site"))
    }
}
