import Foundation

/// A post on this device: the document, what is said about it, its photos
/// and videos, and where it stands with the site.
public struct PostRecord: Codable, Hashable, Sendable, Identifiable {
    public var id: UUID
    public var document: PostDocument
    public var details: PostDetails
    /// The files of its photos and videos, by MediaBlock.asset.
    public var assets: [UUID: MediaAsset]
    public var created: Date
    /// When the writer last changed it.
    public var modified: Date
    /// The site's copy, once there is one.
    public var link: SiteLink?
    /// What was last sent without hearing back, to recognise it by.
    public var attempt: Attempt?
    /// The site's version, when it was changed there while this one was
    /// changed here. Nothing is saved until the writer chooses.
    public var conflict: Conflict?
    /// Why the site last refused to save it.
    public var refusal: String?
    /// When the newsletter was asked to be sent, kept before asking, so an
    /// answer that never came is never taken for a no.
    public var newsletterAsked: Date?
    /// When an earlier copy of it was last kept here (Snapshot).
    public var snapped: Date?
    /// The site's version was chosen and this app cannot edit it, so the
    /// site's is what is read; this stays for its earlier copies alone.
    public var shelved: Bool?

    public init(id: UUID = UUID(), document: PostDocument = PostDocument(), details: PostDetails = PostDetails(), now: Date = Date()) {
        self.id = id
        self.document = document
        self.details = details
        assets = [:]
        created = now
        modified = now
    }

    public struct Attempt: Codable, Hashable, Sendable {
        public var fields: PostFields
        /// The slug asked for, when it was to make the post.
        public var creating: String?
    }

    public enum Conflict: Codable, Hashable, Sendable {
        case changed(SitePost)
        case deleted
    }

    public var isPublished: Bool { link?.post.published == true }

    /// Nothing written, nothing on the site and nothing to go back to: not
    /// worth keeping.
    public var isBlank: Bool { !isWritten && link == nil && snapped == nil }

    public var isProject: Bool { details.project != nil }

    /// Whether there is anything in it. A project may be begun with when it
    /// was made, or its photo.
    var isWritten: Bool {
        if !document.isEmpty { return true }
        guard let project = details.project else { return false }
        return project != ProjectFacts() || details.image != nil || !details.tags.isEmpty || !details.summary.isEmpty
    }

    /// Where the site keeps [media], once it does.
    public func path(_ media: MediaBlock) -> String? {
        media.asset.flatMap { assets[$0]?.path } ?? media.path
    }

    public var markdown: String { MarkdownWriter(path: path).write(document) }

    /// What would be saved to the site now. The slug is only said when it
    /// should change.
    public var fields: PostFields {
        PostFields(
            title: document.title.trimmingCharacters(in: .whitespacesAndNewlines),
            slug: slugToSave,
            content: markdown,
            summary: details.summary.trimmingCharacters(in: .whitespacesAndNewlines),
            tags: details.tags,
            image: details.image.flatMap { path(MediaBlock(kind: .image, asset: $0.asset, path: $0.path)) } ?? "",
            unlisted: details.unlisted,
            accent: accentToSave,
            project: details.project?.tidied,
            link: changed(links, from: sitesLinks),
            unlink: changed(sitesLinks, from: links)
        )
    }

    /// The projects it is about, or the posts about it, by the site's ids: as
    /// chosen here, else as the site has them.
    public var links: [String] { details.links ?? sitesLinks }

    private var sitesLinks: [String] { (link?.post.links ?? []).map(\.id) }

    /// The site has it as [post] now. Links are made from the other side too,
    /// without a word of it here, so what was changed in them here is made to
    /// what they are now, and only that.
    mutating func take(_ post: SitePost) {
        if let mine = details.links, let now = post.links?.map(\.id) {
            let was = sitesLinks
            let new = now.filter { mine.contains($0) || !was.contains($0) } + mine.filter { !was.contains($0) && !now.contains($0) }
            details.links = new == now ? nil : new
        }
        link?.post = post
    }

    private func changed(_ these: [String], from those: [String]) -> [String]? {
        let new = these.filter { !those.contains($0) }
        return new.isEmpty ? nil : new
    }

    /// The color its page is drawn in: the one chosen here, else the site's
    /// copy's. Nil when it is not known, for a post kept here before the app
    /// knew of colors and not looked at since.
    public var accent: String? { details.accent ?? sitesAccent }

    /// The site's copy's: none when there is no copy.
    private var sitesAccent: String? { if let link { link.post.accent } else { "" } }

    /// Like the address, only said when it should change, so that one chosen
    /// on the web is never cleared by a save that knows nothing of it.
    private var accentToSave: String? {
        guard let chosen = details.accent, chosen != sitesAccent else { return nil }
        return chosen
    }

    private var slugToSave: String? {
        // Links point at a published post, so its address stays.
        guard let link, !link.post.published else { return nil }
        let wanted = wantedSlug
        // One made from the title may have a number after it, being taken.
        let isNumbered = details.slug.isEmpty && link.post.slug.hasPrefix(wanted + "-") && Int(link.post.slug.dropFirst(wanted.count + 1)) != nil
        return link.post.slug == wanted || isNumbered ? nil : wanted
    }

    /// The address asked for, or made from the title, or for an untitled
    /// draft from its own name here.
    public var wantedSlug: String {
        let asked = Slug.make(details.slug)
        if !asked.isEmpty { return asked }
        let made = Slug.make(document.title)
        return made.isEmpty ? "untitled-\(id.uuidString.prefix(6).lowercased())" : String(made.prefix(190))
    }

    /// Whether there is something here the site does not have.
    public var isChanged: Bool {
        guard let link else { return isWritten }
        return fields != link.sent
    }

    /// Whether Save has anything to do.
    public var isUnsaved: Bool { isChanged || !waiting.isEmpty }

    /// Photos and videos in the post that are not on the site yet, each
    /// once, however many places it is in.
    public var waiting: [MediaAsset] {
        var used = document.media.compactMap(\.asset)
        if let cover = details.image?.asset { used.append(cover) }
        var seen: Set<UUID> = []
        return used.filter { seen.insert($0).inserted }.compactMap { assets[$0] }.filter { $0.path == nil }
    }

    /// What to call one of its photos or videos in a sentence, so that its
    /// writer can find it: "photo 3 of 7 (“The roof”)", counted from the top.
    public func name(of asset: UUID) -> String {
        let noun = assets[asset]?.kind == .video ? "video" : "photo"
        let all = document.media.filter { ($0.kind == .video) == (noun == "video") }
        guard let n = all.firstIndex(where: { $0.asset == asset }) else { return details.image?.asset == asset ? "the featured photo" : "a \(noun) since taken out" }
        let caption = all[n].caption.trimmingCharacters(in: .whitespacesAndNewlines)
        return (all.count > 1 ? "\(noun) \(n + 1) of \(all.count)" : "the \(noun)") + (caption.isEmpty ? "" : " (“\(caption.count > 40 ? caption.prefix(40) + "…" : caption)”)")
    }

    /// Videos the site has and is still converting, or could not convert.
    public var unready: [MediaAsset] {
        document.media.compactMap { $0.asset.flatMap { assets[$0] } }.filter { $0.kind == .video && $0.path != nil && $0.video?.status != .ready }
    }

    /// Where the post stands, for a word beside its name.
    public enum Standing: Hashable, Sendable {
        /// Only here.
        case local
        /// A draft with changes the site does not have.
        case unsaved
        case saved
        case published
        /// Published, with changes readers do not see.
        case edited
        case conflict
        case refused(String)
    }

    public var standing: Standing {
        if conflict != nil { return .conflict }
        if let refusal { return .refused(refusal) }
        guard let link else { return .local }
        if link.post.published { return isUnsaved ? .edited : .published }
        return isUnsaved ? .unsaved : .saved
    }
}

/// What is said about a post, apart from the post.
public struct PostDetails: Codable, Hashable, Sendable {
    /// Its address, /blog/{slug} or /projects/{slug}; empty to make one from
    /// the title.
    public var slug: String
    public var summary: String
    /// A project's categories.
    public var tags: [String]
    /// The featured picture: small beside it in lists, and on its social
    /// card. Often one of the text's, and the same file then.
    public var image: Cover?
    /// Out, but only for whoever has the link.
    public var unlisted: Bool
    /// The color chosen for its page (Accent), empty for the site's own. Nil
    /// says nothing of it, as what was kept before there were colors does.
    public var accent: String?
    /// What only a project says. Nil for a post, as all that was kept before
    /// there were projects is.
    public var project: ProjectFacts?
    /// What it is linked to, by the site's ids, once that is changed here.
    /// Nil says nothing of it, and then it is as the site has it.
    public var links: [String]?

    public struct Cover: Codable, Hashable, Sendable {
        public var asset: UUID?
        public var path: String?
        public init(asset: UUID? = nil, path: String? = nil) {
            self.asset = asset
            self.path = path
        }
    }

    public init(slug: String = "", summary: String = "", tags: [String] = [], image: Cover? = nil, unlisted: Bool = false, accent: String? = nil, project: ProjectFacts? = nil) {
        self.project = project
        self.slug = slug
        self.summary = summary
        self.tags = tags
        self.image = image
        self.unlisted = unlisted
        self.accent = accent
    }

    /// Tags typed with commas between them, as the site saves them: in lower
    /// case, or a project's categories each with a capital.
    public static func tags(from text: String, areCategories: Bool = false) -> [String] {
        text.split(whereSeparator: { $0 == "," || $0.isNewline }).map { $0.trimmingCharacters(in: .whitespaces) }
            .map { areCategories ? $0.prefix(1).uppercased() + $0.dropFirst() : $0.lowercased() }
            .reduce(into: []) { all, tag in if !tag.isEmpty, !all.contains(where: { $0.lowercased() == tag.lowercased() }) { all.append(tag) } }
    }
}

/// A photo or video kept with a post on this device.
public struct MediaAsset: Codable, Hashable, Sendable, Identifiable {
    public var id: UUID
    public var kind: MediaBlock.Kind
    /// Its file, in the post's folder.
    public var file: String
    public var contentType: String
    public var width: Int
    public var height: Int
    /// Where the site keeps it, once it is there.
    public var path: String?
    /// Why it last failed to go up; nil while it has not.
    public var failure: String?
    /// How the site's conversion of a video is going.
    public var video: VideoStatus?

    public init(id: UUID = UUID(), kind: MediaBlock.Kind, file: String, contentType: String, width: Int, height: Int) {
        self.id = id
        self.kind = kind
        self.file = file
        self.contentType = contentType
        self.width = width
        self.height = height
    }

    public var aspectRatio: Double { width > 0 && height > 0 ? Double(width) / Double(height) : 4 / 3 }
}

/// How this device's copy and the site's go together.
public struct SiteLink: Codable, Hashable, Sendable {
    /// The post as the site last had it, as far as this device knows.
    public var post: SitePost
    /// What this device had said when that was so. What it says now being
    /// different is a change to save.
    public var sent: PostFields

    public init(post: SitePost, sent: PostFields) {
        self.post = post
        self.sent = sent
    }
}

/// A post's address as the site makes it from a title (slugify in
/// src/server/postActions.ts). Fixtures/slugs.json is checked by both.
public enum Slug {
    private static let spelled: [Character: String] = [
        "\"": "", "'": "", "’": "", "‒": "-", "–": "-", "—": "-", "―": "-", "&": "and", "@": "at",
        "ß": "ss", "æ": "ae", "Æ": "AE", "œ": "oe", "Œ": "OE", "ø": "o", "Ø": "O", "đ": "d", "Đ": "D", "ł": "l", "Ł": "L", "þ": "th", "Þ": "TH", "ð": "d", "Ð": "D",
    ]

    public static func make(_ title: String) -> String {
        let text = title.trimmingCharacters(in: .whitespacesAndNewlines).map { spelled[$0] ?? String($0) }.joined()
        var slug = ""
        for scalar in text.decomposedStringWithCompatibilityMapping.unicodeScalars {
            if scalar.properties.generalCategory == .nonspacingMark || scalar.properties.generalCategory == .spacingMark || scalar.properties.generalCategory == .enclosingMark { continue }
            let ch = Character(scalar)
            if scalar.isASCII, ch.isLetter || ch.isNumber || ch == "_" { slug += ch.lowercased() }
            else if slug.last != "-" { slug += "-" }
        }
        return slug.trimmingCharacters(in: CharacterSet(charactersIn: "-_"))
    }
}
