import Foundation

/// What a project says that a post does not (BRIEF.md, Things I've made). A
/// project is written, kept and saved here as a post is; having these is what
/// makes it one. Its tags are its categories.
public struct ProjectFacts: Codable, Hashable, Sendable {
    /// When it was made, as exactly as is known: 2022, 2022-12 or 2022-12-24;
    /// empty when it is not.
    public var started: String
    /// When it was finished, where it took a while.
    public var ended: String
    public var ongoing: Bool
    public var status: String
    public var website: String
    /// Where its source code or plans are.
    public var sourceUrl: String
    public var revenue: String

    public init(started: String = "", ended: String = "", ongoing: Bool = false, status: String = "", website: String = "", sourceUrl: String = "", revenue: String = "") {
        self.started = started
        self.ended = ended
        self.ongoing = ongoing
        self.status = status
        self.website = website
        self.sourceUrl = sourceUrl
        self.revenue = revenue
    }

    /// As the site keeps them: nothing around them, and an address whole.
    var tidied: ProjectFacts {
        func trim(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
        func link(_ s: String) -> String {
            let s = trim(s)
            return s.isEmpty || s.contains(/^[A-Za-z][A-Za-z0-9+.\-]*:/) ? s : "https://\(s)"
        }
        return ProjectFacts(started: trim(started), ended: trim(ended), ongoing: ongoing, status: trim(status), website: link(website), sourceUrl: link(sourceUrl), revenue: trim(revenue))
    }

    // MARK: When it was made, by src/lib/made.ts's rules. Both are tested
    // against test/made.json.

    /// Why these cannot be when something was made, or nil.
    public var problem: String? {
        for text in [started, ended] where !text.isEmpty && !Self.isPartial(text) {
            return "“\(text)” is not a date. Give a year, a month or a day, as in 2022, 2022-12 or 2022-12-24, or nothing."
        }
        if !ended.isEmpty, ongoing { return "What is ongoing has not ended. Give one or the other." }
        if !ended.isEmpty, started.isEmpty { return "It has an end and no start. When only one is known, give it as the start." }
        let known = min(started.count, ended.count)
        if !ended.isEmpty, ended.prefix(known) < started.prefix(known) { return "It ends before it starts." }
        return nil
    }

    private static func isPartial(_ text: String) -> Bool {
        guard let match = text.wholeMatch(of: /([0-9]{4})(?:-([0-9]{2})(?:-([0-9]{2}))?)?/), let year = Int(match.1), (1900...2100).contains(year) else { return false }
        guard let month = match.2 else { return true }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let parts = DateComponents(calendar: calendar, year: year, month: Int(month), day: match.3.flatMap { Int($0) } ?? 1)
        return parts.isValidDate
    }

    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    private static func one(_ text: String) -> String {
        let parts = text.split(separator: "-")
        guard parts.count > 1, let month = Int(parts[1]), months.indices.contains(month - 1) else { return text }
        return "\(months[month - 1]) \(parts.count > 2 ? "\(Int(parts[2]) ?? 0), " : "")\(parts[0])"
    }

    /// When it was made, in words: 2022, Dec 2022, 2014–2019, 2023–now.
    /// Empty when nothing is known, or what is typed is no date.
    public var label: String {
        guard problem == nil else { return "" }
        guard !started.isEmpty else { return ongoing ? "Ongoing" : "" }
        let end = ongoing ? "now" : !ended.isEmpty && ended != started ? Self.one(ended) : ""
        guard !end.isEmpty else { return Self.one(started) }
        return Self.one(started) + (started.count == 4 && ended.count <= 4 ? "–" : " – ") + end
    }

    /// Whether it was made after [other], as far as is known.
    public func isNewer(than other: ProjectFacts) -> Bool { started > other.started }
}

/// The other side of a link: a project a post is about, or a post about a
/// project.
public struct LinkedEntry: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var slug: String
    public var title: String
    public var published: Bool
    public init(id: String, slug: String, title: String, published: Bool) {
        self.id = id
        self.slug = slug
        self.title = title
        self.published = published
    }
}

extension SitePost {
    /// Whether [id] is a project's, prj_..., rather than a post's.
    public static func isProject(_ id: String) -> Bool { id.hasPrefix("prj_") }

    /// Where its page is on the site.
    public var page: String { "\(project == nil ? "blog" : "projects")/\(slug)" }

    /// It, to be drawn by the site's preview, which knows of a post's content
    /// alone: a project's has over it when it was made and what it is, and
    /// its featured photo where its own page puts it (projectBody in
    /// src/server/projects.ts), once.
    public var asDrawn: SitePost {
        guard let project else { return self }
        func plain(_ s: String) -> String { s.replacing("&", with: "&amp;").replacing("<", with: "&lt;") }
        let facts = [project.label.isEmpty ? "Date unknown" : project.label, project.status, project.revenue] + tags
        var parts = ["<div class=\"meta\">\(facts.filter { !$0.isEmpty }.map { "<span>\(plain($0))</span>" }.joined(separator: " "))</div>"]
        if image.hasPrefix("/media/") || image.hasPrefix("\(PreviewFiles.scheme)://"), !content.contains("](\(image)") { parts.append("![](\(image))") }
        parts.append(content.isEmpty ? summary : content)
        var drawn = self
        drawn.content = parts.joined(separator: "\n\n")
        return drawn
    }
}

extension PostSummary {
    public var page: String { "\(project == nil ? "blog" : "projects")/\(slug)" }
}
