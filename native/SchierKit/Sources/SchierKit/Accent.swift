import Foundation

/// A post's accent color: #rrggbb in lower case, or empty for the site's own.
public enum Accent {
    /// The site's own, which a post with none has.
    public static let rust = "#993f22"

    /// [value] as the site keeps it, or nil when it would refuse it.
    public static func clean(_ value: String) -> String? {
        let hex = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return hex.isEmpty || hex.wholeMatch(of: /#[0-9a-f]{6}/) != nil ? hex : nil
    }

    /// The accent nearest a color a picker gave, each part from 0 to 1. One
    /// with more color than the web can say has parts past those.
    public static func hex(red: Double, green: Double, blue: Double) -> String {
        "#" + [red, green, blue].map { part in
            let byte = String(Int((min(1, max(0, part)) * 255).rounded()), radix: 16)
            return byte.count < 2 ? "0" + byte : byte
        }.joined()
    }
}

/// The colors a post's page is drawn in, light and dark, as the site makes
/// them from its accent (src/lib/palette.ts). The tests of both read
/// test/palettes.json.
public struct Palette: Hashable, Sendable {
    /// Each is #rrggbb.
    public struct Theme: Hashable, Sendable {
        public var paper, ink, quiet, line, rule, plate, link: String
    }
    public var light: Theme
    public var dark: Theme

    /// The site's own, from src/styles.css, for a post with no accent.
    public static let site = Palette(
        light: Theme(paper: "#fbf8f3", ink: "#30231e", quiet: "#6e5c50", line: "#ddd6cd", rule: "#b4745a", plate: "#f3eee7", link: "#993f22"),
        dark: Theme(paper: "#231f1d", ink: "#e8ded1", quiet: "#afa093", line: "#47403c", rule: "#a46a4f", plate: "#2d2926", link: "#e89571")
    )

    private init(light: Theme, dark: Theme) {
        self.light = light
        self.dark = dark
    }

    /// What the site makes of [accent]: its own palette when that is empty or
    /// not a color.
    public init(accent: String) {
        guard let chosen = Accent.clean(accent), !chosen.isEmpty else {
            self = .site
            return
        }
        let color = OKLCH(chosen)
        self.init(light: Self.theme(color, isDark: false), dark: Self.theme(color, isDark: true))
    }

    /// As the stylesheet's variables, to put on a page as the site does.
    public var css: String {
        let parts: [(String, KeyPath<Theme, String>)] = [("paper", \.paper), ("ink", \.ink), ("quiet", \.quiet), ("line", \.line), ("rule", \.rule), ("plate", \.plate), ("link", \.link)]
        return parts.map { "--\($0.0): light-dark(\(light[keyPath: $0.1]), \(dark[keyPath: $0.1]));" }.joined(separator: " ")
    }

    // Rust's colors but the accent: how light, and how much color.
    private static let lightShades = (paper: (0.98, 0.0068), ink: (0.27, 0.022), quiet: (0.489, 0.03), line: (0.879, 0.0145), plate: (0.951, 0.0105))
    private static let darkShades = (paper: (0.243, 0.0085), ink: (0.905, 0.018), quiet: (0.715, 0.0256), line: (0.377, 0.0135), plate: (0.284, 0.0095))

    private static func theme(_ accent: OKLCH, isDark: Bool) -> Theme {
        let strength = min(1, accent.c / 0.08)
        func shade(_ s: (Double, Double)) -> String { OKLCH(l: s.0, c: s.1 * strength, h: accent.h).hex }
        let shades = isDark ? darkShades : lightShades
        let plate = shade(shades.plate)
        var link = OKLCH(l: isDark ? min(max(accent.l, 0.72), 0.86) : max(accent.l, 0.36), c: isDark ? min(accent.c, 0.14) : accent.c, h: accent.h)
        while contrast(link.hex, plate) < 5 { link.l += isDark ? 0.005 : -0.005 }
        return Theme(paper: shade(shades.paper), ink: shade(shades.ink), quiet: shade(shades.quiet), line: shade(shades.line), rule: OKLCH(l: isDark ? 0.58 : 0.62, c: accent.c * 0.7, h: accent.h).hex, plate: plate, link: link.hex)
    }

    /// WCAG's, 1 to 21.
    static func contrast(_ a: String, _ b: String) -> Double {
        let lit = [a, b].map { color in
            let c = OKLCH.linear(color)
            return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
        }
        return (lit.max()! + 0.05) / (lit.min()! + 0.05)
    }
}

/// How light (0 to 1), how much color, and which (degrees).
private struct OKLCH {
    var l, c, h: Double

    init(l: Double, c: Double, h: Double) {
        self.l = l
        self.c = c
        self.h = h
    }

    init(_ hex: String) {
        let rgb = Self.linear(hex), r = rgb[0], g = rgb[1], b = rgb[2]
        let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
        let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
        let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
        let x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
        let y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
        self.init(l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, c: hypot(x, y), h: atan2(y, x) * 180 / .pi)
    }

    /// #rrggbb in linear sRGB.
    static func linear(_ hex: String) -> [Double] {
        let all = Int(hex.dropFirst(), radix: 16) ?? 0
        return [all >> 16, all >> 8 & 255, all & 255].map { part in
            let c = Double(part) / 255
            return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
    }

    /// In linear sRGB, past 0 or 1 where a screen cannot show it.
    private func linear(_ c: Double) -> [Double] {
        let x = c * cos(h * .pi / 180), y = c * sin(h * .pi / 180)
        let l = pow(self.l + 0.3963377774 * x + 0.2158037573 * y, 3)
        let m = pow(self.l - 0.1055613458 * x - 0.0638541728 * y, 3)
        let s = pow(self.l - 0.0894841775 * x - 1.291485548 * y, 3)
        return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    }

    private func shows(_ c: Double) -> Bool { linear(c).allSatisfy { $0 > -0.0005 && $0 < 1.0005 } }

    /// As #rrggbb, with only as much color as a screen can show.
    var hex: String {
        var most = c
        if !shows(c) {
            var least = 0.0
            for _ in 0..<20 {
                let c = (least + most) / 2
                if shows(c) { least = c } else { most = c }
            }
            most = least
        }
        let rgb = linear(most).map { part in
            let c = min(1, max(0, part))
            return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1 / 2.4) - 0.055
        }
        return Accent.hex(red: rgb[0], green: rgb[1], blue: rgb[2])
    }
}
