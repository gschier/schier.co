import Foundation

// The site's widgets, as widgets/README.md and src/lib/widgets.ts define
// them: a published module pinned by version, with settings read against
// that version's own schema.

public enum PropValue: Codable, Hashable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else { self = .string(try c.decode(String.self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        }
    }

    /// The value as its fence line writes it (formatValue on the site): text
    /// on one line, a whole number without a point.
    public var fenceText: String {
        switch self {
        case .string(let s):
            s.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: " ").trimmingCharacters(in: .whitespaces)
        case .number(let n): Self.format(n)
        case .bool(let b): b ? "true" : "false"
        }
    }

    static func format(_ n: Double) -> String {
        n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
    }
}

public struct PropOption: Codable, Hashable, Sendable {
    public var value: String
    public var label: String
    public init(value: String, label: String) {
        self.value = value
        self.label = label
    }
}

/// One setting a widget declares.
public struct PropSpec: Codable, Hashable, Sendable, Identifiable {
    public enum Kind: String, Codable, Sendable { case `enum`, number, boolean, string }

    public var key: String
    public var label: String
    public var help: String?
    public var type: Kind
    public var `default`: PropValue
    public var options: [PropOption]?
    public var min: Double?
    public var max: Double?
    public var step: Double?
    public var unit: String?

    public var id: String { key }

    public init(key: String, label: String, help: String? = nil, type: Kind, default: PropValue, options: [PropOption]? = nil, min: Double? = nil, max: Double? = nil, step: Double? = nil, unit: String? = nil) {
        self.key = key
        self.label = label
        self.help = help
        self.type = type
        self.default = `default`
        self.options = options
        self.min = min
        self.max = max
        self.step = step
        self.unit = unit
    }

    /// [raw] as this setting's type, or nil when it is not a good value
    /// (readValue on the site, which then uses the default).
    public func read(_ raw: String) -> PropValue? {
        switch type {
        case .enum: return options?.contains { $0.value == raw } == true ? .string(raw) : nil
        case .number:
            guard let n = Double(raw), n.isFinite else { return nil }
            return allows(.number(n)) ? .number(n) : nil
        case .boolean:
            switch raw.lowercased() {
            case "true": return .bool(true)
            case "false": return .bool(false)
            default: return nil
            }
        case .string: return .string(raw)
        }
    }

    public func allows(_ value: PropValue) -> Bool {
        switch (type, value) {
        case (.enum, .string(let s)): options?.contains { $0.value == s } == true
        case (.number, .number(let n)): n.isFinite && n >= (min ?? -.infinity) && n <= (max ?? .infinity)
        case (.boolean, .bool), (.string, .string): true
        default: false
        }
    }
}

/// One published version of a widget with everything needed to show and set
/// it. A post keeps the one it was made with, so its settings can be edited
/// offline and whatever the catalogue says later.
public struct WidgetDefinition: Codable, Hashable, Sendable {
    public var name: String
    public var version: Int
    public var title: String
    public var summary: String
    public var props: [PropSpec]

    public init(name: String, version: Int, title: String, summary: String, props: [PropSpec]) {
        self.name = name
        self.version = version
        self.title = title
        self.summary = summary
        self.props = props
    }

    public var defaults: [String: PropValue] {
        Dictionary(props.map { ($0.key, $0.default) }, uniquingKeysWith: { $1 })
    }
}

/// A widget in a post, pinned to a version.
public struct WidgetBlock: Codable, Hashable, Sendable {
    public var name: String
    public var version: Int
    /// The pinned version's settings; nil when they are not known here (a
    /// post opened from the site that pins an older version), in which case
    /// [body] is kept as it was written and cannot be edited.
    public var definition: WidgetDefinition?
    public var values: [String: PropValue]
    /// The fence's lines, for a widget with no definition.
    public var body: String
    /// How tall it last drew itself, so its place is held next time.
    public var height: Double?

    public init(_ definition: WidgetDefinition, values: [String: PropValue]? = nil) {
        name = definition.name
        version = definition.version
        self.definition = definition
        self.values = values ?? definition.defaults
        body = ""
    }

    public init(name: String, version: Int, body: String) {
        self.name = name
        self.version = version
        definition = nil
        values = [:]
        self.body = body
    }

    public var title: String { definition?.title ?? name }
    public var pin: String { "\(name)@\(version)" }

    /// Every setting's value, the default where none is set.
    public var props: [String: PropValue] {
        guard let definition else { return [:] }
        return Dictionary(definition.props.map { spec in
            (spec.key, values[spec.key].flatMap { spec.allows($0) ? $0 : nil } ?? spec.default)
        }, uniquingKeysWith: { $1 })
    }

    /// The fence the site reads, with every setting on a line of its own in
    /// the schema's order, as fenceText in src/lib/widgets.ts writes it.
    public var fence: String {
        let lines: String
        if let definition {
            let props = props
            lines = definition.props.map { "\($0.key): \((props[$0.key] ?? $0.default).fenceText)" }.joined(separator: "\n")
        } else {
            lines = body
        }
        return "```widget \(pin)\n\(lines)\(lines.isEmpty ? "" : "\n")```"
    }

    /// This widget on [newer], keeping each setting the new version still
    /// takes. Only ever done when asked: nothing upgrades by itself.
    public func moved(to newer: WidgetDefinition) -> WidgetBlock {
        let old = props
        var moved = WidgetBlock(newer)
        for spec in newer.props {
            if let value = old[spec.key], spec.allows(value) { moved.values[spec.key] = value }
        }
        return moved
    }

    /// The settings [newer] would lose or reset, by label.
    public func lost(movingTo newer: WidgetDefinition) -> [String] {
        let old = props
        return (definition?.props ?? []).filter { spec in
            guard let value = old[spec.key], value != spec.default else { return false }
            return newer.props.first { $0.key == spec.key }?.allows(value) != true
        }.map(\.label)
    }
}

/// A widget as list_widgets gives it: its latest version's settings, and
/// every version there is.
public struct CatalogueEntry: Codable, Hashable, Sendable, Identifiable {
    public var name: String
    public var title: String
    public var description: String
    public var versions: [Int]
    public var latest: Int
    public var props: [PropSpec]

    public var id: String { name }

    public init(name: String, title: String, description: String, versions: [Int], latest: Int, props: [PropSpec]) {
        self.name = name
        self.title = title
        self.description = description
        self.versions = versions
        self.latest = latest
        self.props = props
    }

    public var definition: WidgetDefinition {
        WidgetDefinition(name: name, version: latest, title: title, summary: description, props: props)
    }
}

extension WidgetBlock {
    /// `hello@3`, or nil for anything that pins no published version.
    static func parsePin(_ text: String) -> (name: String, version: Int)? {
        guard let m = text.wholeMatch(of: /([a-z0-9][a-z0-9-]{0,63})@([1-9][0-9]{0,8})/), let version = Int(m.2) else { return nil }
        return (String(m.1), version)
    }

    /// A fence's lines read against [definition]; nil unless writing them
    /// again gives the same lines, so nothing is changed by being opened.
    static func read(body: String, definition: WidgetDefinition) -> WidgetBlock? {
        var values: [String: PropValue] = [:]
        for line in body.split(separator: "\n") {
            guard let m = line.wholeMatch(of: /([A-Za-z0-9_-]+): (.*)/), let spec = definition.props.first(where: { $0.key == m.1 }), let value = spec.read(String(m.2)) else { return nil }
            values[spec.key] = value
        }
        let block = WidgetBlock(definition, values: definition.defaults.merging(values) { $1 })
        let original = WidgetBlock(name: definition.name, version: definition.version, body: body)
        return block.fence == original.fence ? block : nil
    }
}
