import Foundation

/// What changed from one text to another, for a person to read: line by
/// line, and within a line that was only edited, word by word. The site has
/// the same in src/lib/diff.ts, and test/diff.json is checked by both.
public enum TextDiff {
    public enum Kind: Hashable, Sendable { case same, removed, added }

    public struct Part: Hashable, Sendable {
        public var kind: Kind
        public var text: String
        public init(kind: Kind, text: String) {
            self.kind = kind
            self.text = text
        }
    }

    public enum Row: Hashable, Sendable {
        case line(Part)
        /// One line, edited.
        case edited([Part])
        /// Lines that are the same in both, left out.
        case skipped(Int)
    }

    /// The most comparisons made before a stretch is called replaced whole.
    private static let most = 4_000_000
    /// Lines kept around a change.
    private static let around = 2

    /// What changed from [from] to [to], with long runs of the same left out.
    public static func rows(from: String, to: String) -> [Row] {
        var rows: [Row] = [], removed: [String] = [], added: [String] = []
        func settle() {
            // Lines taken out and put in at one place are paired in order.
            for i in 0..<max(removed.count, added.count) {
                let was = i < removed.count ? removed[i] : nil, new = i < added.count ? added[i] : nil
                if let was, let new, let parts = edited(was, new) { rows.append(.edited(parts)); continue }
                if let was { rows.append(.line(Part(kind: .removed, text: was))) }
                if let new { rows.append(.line(Part(kind: .added, text: new))) }
            }
            removed = []
            added = []
        }
        for step in steps(lines(from), lines(to)) {
            switch step.kind {
            case .removed: removed.append(step.text)
            case .added: added.append(step.text)
            case .same:
                settle()
                rows.append(.line(step))
            }
        }
        settle()

        var near = Array(repeating: false, count: rows.count)
        for (i, row) in rows.enumerated() {
            if case .line(let part) = row, part.kind == .same { continue }
            for k in max(0, i - around)...min(rows.count - 1, i + around) { near[k] = true }
        }
        var out: [Row] = []
        for (i, row) in rows.enumerated() {
            if near[i] { out.append(row) } else if case .skipped(let n)? = out.last { out[out.count - 1] = .skipped(n + 1) } else { out.append(.skipped(1)) }
        }
        return out
    }

    private static func lines(_ text: String) -> [String] { text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init) }

    /// The longest run of steps from [a] to [b] that keeps what they share,
    /// in order.
    private static func steps(_ a: [String], _ b: [String]) -> [Part] {
        var start = 0
        while start < a.count, start < b.count, a[start] == b[start] { start += 1 }
        var end = 0
        while end < a.count - start, end < b.count - start, a[a.count - 1 - end] == b[b.count - 1 - end] { end += 1 }
        let from = Array(a[start..<(a.count - end)]), to = Array(b[start..<(b.count - end)])
        var out = a[..<start].map { Part(kind: .same, text: $0) }

        let n = from.count, m = to.count
        if n == 0 || m == 0 || n * m > most {
            out += from.map { Part(kind: .removed, text: $0) } + to.map { Part(kind: .added, text: $0) }
        } else {
            // Each different text a number, which is quick to compare.
            var numbers: [String: Int] = [:]
            func number(_ s: String) -> Int { numbers[s] ?? { numbers[s] = numbers.count; return numbers.count - 1 }() }
            let x = from.map(number), y = to.map(number)
            // How much the rest of each shares, from every pair of places.
            let width = m + 1
            var shared = [UInt32](repeating: 0, count: (n + 1) * width)
            shared.withUnsafeMutableBufferPointer { shared in
                for i in stride(from: n - 1, through: 0, by: -1) {
                    for j in stride(from: m - 1, through: 0, by: -1) {
                        shared[i * width + j] = x[i] == y[j] ? shared[(i + 1) * width + j + 1] + 1 : max(shared[(i + 1) * width + j], shared[i * width + j + 1])
                    }
                }
            }
            var i = 0, j = 0
            while i < n || j < m {
                if i < n, j < m, x[i] == y[j] {
                    out.append(Part(kind: .same, text: from[i]))
                    i += 1
                    j += 1
                } else if i < n, j == m || shared[(i + 1) * width + j] >= shared[i * width + j + 1] {
                    out.append(Part(kind: .removed, text: from[i]))
                    i += 1
                } else {
                    out.append(Part(kind: .added, text: to[j]))
                    j += 1
                }
            }
        }
        return out + a[(a.count - end)...].map { Part(kind: .same, text: $0) }
    }

    /// Words, the space between them, and marks, each on its own.
    private static func words(_ line: String) -> [String] {
        enum Sort { case space, word, mark }
        var out: [String] = [], last: Sort?
        for scalar in line.unicodeScalars {
            let p = scalar.properties
            let sort: Sort = p.isWhitespace ? .space : p.generalCategory.isInWord || scalar == "_" ? .word : .mark
            if sort == last, sort != .mark { out[out.count - 1].unicodeScalars.append(scalar) } else { out.append(String(scalar)) }
            last = sort
        }
        return out
    }

    /// [from] edited into [to], or nil when they share too little to be the
    /// same line.
    private static func edited(_ from: String, _ to: String) -> [Part]? {
        let parts = steps(words(from), words(to))
        let kept = parts.reduce(0) { $1.kind == .same && !$1.text.allSatisfy(\.isWhitespace) ? $0 + $1.text.utf16.count : $0 }
        guard kept * 5 >= max(from.utf16.count, to.utf16.count) * 2 else { return nil }
        // Neighbours of a kind are one.
        return parts.reduce(into: []) { out, part in
            if out.last?.kind == part.kind { out[out.count - 1].text.unicodeScalars.append(contentsOf: part.text.unicodeScalars) } else { out.append(part) }
        }
    }
}

private extension Unicode.GeneralCategory {
    /// A letter or a number.
    var isInWord: Bool {
        switch self {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber, .letterNumber, .otherNumber: true
        default: false
        }
    }
}
