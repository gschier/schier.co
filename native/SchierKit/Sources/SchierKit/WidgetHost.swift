import Foundation

/// The files widgets are made of, fetched once from the site's public
/// address and kept: a published version never changes, so one seen before
/// runs offline.
///
/// A widget's code is not the app's, so it runs in a web view of its own
/// (App/WidgetView.swift) that can reach nothing but this: its page and its
/// module are served from here under [scheme], with no cookies, no token
/// and a policy that lets it ask for nothing else.
public actor WidgetHost {
    public static let scheme = "schier-widget"

    let site: URL
    let folder: URL
    let session: URLSession
    private var fetching: [String: Task<Data, Error>] = [:]

    public init(site: URL, folder: URL, configuration: URLSessionConfiguration = .site) {
        self.site = site
        self.folder = folder
        session = URLSession(configuration: configuration)
    }

    /// The address of the page that shows [widget].
    public nonisolated static func page(name: String, version: Int) -> URL {
        URL(string: "\(scheme)://\(name)/\(version)/")!
    }

    public struct File: Sendable {
        public let data: Data
        public let type: String
    }

    /// What is at [url], one of a widget's own files or its page.
    public func file(at url: URL) async throws -> File {
        guard url.scheme == Self.scheme, let name = url.host(), name.wholeMatch(of: /[a-z0-9][a-z0-9-]{0,63}/) != nil else { throw URLError(.badURL) }
        let parts = url.path(percentEncoded: false).split(separator: "/").map(String.init)
        guard let version = parts.first, version.wholeMatch(of: /[1-9][0-9]{0,8}/) != nil, parts.allSatisfy({ $0 != ".." && $0 != "." && !$0.contains("\\") }) else { throw URLError(.badURL) }
        if parts.count == 1 { return File(data: Data(Self.html.utf8), type: "text/html; charset=utf-8") }
        let path = parts.joined(separator: "/")
        return File(data: try await data("\(name)/\(path)"), type: Self.type(of: path))
    }

    private func data(_ path: String) async throws -> Data {
        let kept = folder.appending(path: path)
        if let data = try? Data(contentsOf: kept) { return data }
        if let task = fetching[path] { return try await task.value }
        let task = Task {
            let (data, response) = try await session.data(from: site.appending(path: "media/widgets/\(path)"))
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.fileDoesNotExist) }
            try FileManager.default.createDirectory(at: kept.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: kept, options: .atomic)
            return data
        }
        fetching[path] = task
        defer { fetching[path] = nil }
        return try await task.value
    }

    /// Fetches a widget's module before it is needed.
    public func prepare(name: String, version: Int) async {
        _ = try? await data("\(name)/\(version)/index.js")
    }

    static func type(of path: String) -> String {
        switch path.split(separator: ".").last.map(String.init) ?? "" {
        case "js", "mjs": "text/javascript; charset=utf-8"
        case "css": "text/css; charset=utf-8"
        case "json", "map": "application/json"
        case "svg": "image/svg+xml"
        case "png": "image/png"
        case "jpg", "jpeg": "image/jpeg"
        case "webp": "image/webp"
        case "gif": "image/gif"
        case "woff2": "font/woff2"
        case "wasm": "application/wasm"
        case "mp3": "audio/mpeg"
        case "mp4": "video/mp4"
        default: "application/octet-stream"
        }
    }

    /// The page a widget is mounted in, by the contract in
    /// widgets/README.md: the site's colours as variables that follow
    /// <html theme>, an element of its own, and `mount(element, { props })`.
    /// The app calls show(props, theme) and is told the height, or why the
    /// widget did not run.
    static let html = """
    <!doctype html>
    <html theme="light">
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' data: blob:; form-action 'none'; base-uri 'none'">
    <style>
    \(SiteStyle.variables)
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body { margin: 0; padding: 0; background: transparent; }
    body { font: 17px/1.5 Lato, -apple-system, 'Helvetica Neue', sans-serif; color: var(--gray-800); -webkit-text-size-adjust: 100%; -webkit-user-select: none; user-select: none; overflow: hidden; }
    p, ul, ol { margin: 0; padding: 0; list-style: none; }
    </style>
    <div id="widget"></div>
    <script>
    const element = document.getElementById('widget')
    const tell = (message) => window.webkit?.messageHandlers.widget.postMessage(message)
    let mounted, wanted
    const why = (error) => tell({ failed: String(error?.message ?? error) })
    window.show = (props, theme) => {
      document.documentElement.setAttribute('theme', theme)
      wanted = props
      try { mounted?.update(props) } catch (error) { why(error) }
    }
    new ResizeObserver(() => { if (mounted) tell({ height: Math.ceil(element.getBoundingClientRect().height) }) }).observe(element)
    window.start = async (props, theme) => {
      window.show(props, theme)
      try {
        const module = await import('./index.js')
        mounted = module.mount(element, { props: wanted })
        tell({ height: Math.ceil(element.getBoundingClientRect().height) })
      } catch (error) { why(error) }
    }
    </script>
    </html>
    """
}

/// The site's colours, from src/styles.css. SiteStyleTests checks they are
/// still what the site has.
public enum SiteStyle {
    static let variables = """
    :root { color-scheme: light; \(Palette.site.css) }
    [theme="dark"] { color-scheme: dark; }
    :root { --bg: var(--paper); --gray-100: var(--plate); --gray-200: color-mix(in oklab, var(--ink) 9%, var(--paper)); --gray-300: color-mix(in oklab, var(--ink) 16%, var(--paper)); --gray-400: color-mix(in oklab, var(--ink) 30%, var(--paper)); --gray-500: color-mix(in oklab, var(--ink) 66%, var(--paper)); --gray-600: var(--quiet); --gray-700: color-mix(in oklab, var(--ink) 82%, var(--paper)); --gray-800: var(--ink); --gray-900: var(--ink); --primary-050: color-mix(in srgb, var(--link) 7%, transparent); --primary-100: color-mix(in srgb, var(--link) 28%, transparent); --primary-200: color-mix(in srgb, var(--link) 53%, transparent); --primary-300: color-mix(in srgb, var(--link) 67%, transparent); --primary-400: color-mix(in srgb, var(--link) 87%, transparent); --primary-500: var(--link); --txt-link: var(--link); --txt-syntax-1: var(--link); --txt-syntax-2: light-dark(#1f6a9a, #7db8de); --txt-syntax-3: light-dark(#8a3f8f, #d59ad8); --txt-syntax-4: var(--quiet); --danger-500: light-dark(#b3261e, #f29a90); --warning-500: light-dark(#8a5300, #e9b667); --info-500: light-dark(#2b6187, #93bfdf); }
    """
}

/// A post as its page on the site shows it: what the site rendered, in the
/// site's own stylesheet, with what the page's scripts do to it
/// (src/routes/blog/$slug.tsx): captions, widgets and galleries.
public enum PreviewPage {
    /// [stylesheets] are the site's, from its home page.
    /// [accent] is the post's own, if it has one.
    public static func html(title: String, body: String, stylesheets: [String], isDark: Bool, accent: String = "") -> String {
        let palette = Palette(accent: accent)
        let escaped = title.replacing("&", with: "&amp;").replacing("<", with: "&lt;")
        return """
        <!doctype html>
        <html lang="en" theme="\(isDark ? "dark" : "light")"\(palette == .site ? "" : " style=\"\(palette.css)\"")>
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>\(escaped)</title>
        \(stylesheets.map { "<link rel=\"stylesheet\" href=\"\($0)\">" }.joined(separator: "\n"))
        <style>html { background: var(--bg) !important; } .site-page { min-height: 0; } /* No footer to hold down. */</style>
        </head>
        <body>
        <div class="site-page"><main><div class="blog-post-container"><article class="content blog-post"><header><h1>\(escaped)</h1></header>\(body)</article></div></main></div>
        <script type="module">
        const article = document.querySelector('article')
        article.querySelectorAll('img, video[data-caption]').forEach((media) => {
          if (media.closest('.gallery, .widget')) return
          const text = media.alt ?? media.dataset.caption
          const target = media.parentElement.tagName === 'PICTURE' ? media.parentElement : media
          if (!text || target.parentElement.tagName === 'FIGURE') return
          const figure = document.createElement('figure'), caption = document.createElement('figcaption')
          caption.textContent = text
          target.parentNode.append(figure)
          figure.append(target, caption)
        })
        article.querySelectorAll('.gallery__item').forEach((item) => item.classList.add('gallery__item--near'))
        // Arrows for a mouse, and which is shown (src/lib/galleryView.ts).
        for (const gallery of article.querySelectorAll('.gallery')) {
          const [track, prev, next, count] = ['track', 'prev', 'next', 'count'].map((part) => gallery.querySelector('.gallery__' + part))
          if (!track || !count) continue
          const total = track.children.length, at = () => Math.round(track.scrollLeft / Math.max(1, track.clientWidth))
          const update = () => {
            count.textContent = `${at() + 1} of ${total}`
            prev.disabled = at() <= 0
            next.disabled = at() >= total - 1
          }
          const go = (to) => track.scrollTo({ left: to * track.clientWidth, behavior: 'smooth' })
          prev.addEventListener('click', () => go(at() - 1))
          next.addEventListener('click', () => go(at() + 1))
          track.addEventListener('scroll', update, { passive: true })
          gallery.classList.add('gallery--live')
          update()
        }
        for (const place of article.querySelectorAll('div.widget[data-widget-src]')) {
          const kept = [...place.childNodes], host = document.createElement('div')
          host.className = 'widget__host'
          try {
            const module = await import(place.dataset.widgetSrc)
            place.replaceChildren(host)
            module.mount(host, { props: JSON.parse(place.dataset.widgetProps ?? '{}') })
            place.dataset.widgetMounted = ''
            place.style.minHeight = place.style.aspectRatio = ''
          } catch { place.replaceChildren(...kept) }
        }
        </script>
        </body>
        </html>
        """
    }

    /// The addresses of the stylesheets a page of the site's asks for.
    public static func stylesheets(in page: String) -> [String] {
        page.matches(of: /<link\b[^>]*>/).map { String($0.output) }.filter { $0.contains(/rel="stylesheet"/) }.compactMap { link in
            link.firstMatch(of: /href="([^"]+)"/).map { String($0.1) }
        }
        .filter { ($0.hasPrefix("/") && !$0.hasPrefix("//")) }
    }
}
