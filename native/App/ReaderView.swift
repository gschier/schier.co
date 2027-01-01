import SchierKit
import SwiftUI
import WebKit

/// A post as the site shows it, in the site's own styles. The web view has
/// no cookies and no token: everything it loads is public.
struct PostPage: View {
    let model: AppModel
    let post: SitePost
    @State private var html: String?
    @State private var problem: String?
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        SitePage(html: html, site: model.library.site)
            .ignoresSafeArea()
            .background(Color(Look.sitePaper(post.accent)))
            .overlay {
                if let problem {
                    ContentUnavailableView("Can’t show it right now", systemImage: "wifi.slash", description: Text(problem))
                } else if html == nil { ProgressView() }
            }
            .navigationBarTitleDisplayMode(.inline)
            .task(id: [post.asDrawn.content, post.accent ?? "", "\(scheme)"]) {
                do {
                    let body = try await model.library.rendered(post.asDrawn)
                    html = PreviewPage.html(title: post.title, body: body, stylesheets: await SiteLook.stylesheets(model.library), isDark: scheme == .dark, accent: post.accent ?? "")
                    problem = nil
                } catch { if html == nil { problem = error.localizedDescription } }
            }
    }
}

/// The site's stylesheets, which change address with each deploy: asked for
/// once a run, and the last ones used when it cannot be asked.
private enum SiteLook {
    static var found: [String]?

    static func stylesheets(_ library: Library) async -> [String] {
        if let found { return found }
        if let (data, response) = try? await URLSession(configuration: .site).data(from: library.site), (response as? HTTPURLResponse)?.statusCode == 200 {
            let sheets = PreviewPage.stylesheets(in: String(decoding: data, as: UTF8.self))
            if !sheets.isEmpty {
                found = sheets
                library.store.cache(sheets, "styles")
                return sheets
            }
        }
        return library.store.cached([String].self, "styles") ?? []
    }
}

private struct SitePage: UIViewRepresentable {
    let html: String?
    let site: URL

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.allowsInlineMediaPlayback = true
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.navigationDelegate = context.coordinator
        view.accessibilityIdentifier = "site.page"
        #if DEBUG
        view.isInspectable = true
        #endif
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        guard let html, html != context.coordinator.shown else { return }
        context.coordinator.shown = html
        view.loadHTMLString(html, baseURL: site)
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var shown: String?
        /// A link opens in the browser, not over the post.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard action.navigationType == .linkActivated, let url = action.request.url else { return .allow }
            if url.fragment() != nil, url.path() == webView.url?.path() { return .allow }
            if ["http", "https", "mailto"].contains(url.scheme) { await UIApplication.shared.open(url) }
            return .cancel
        }
    }
}

/// A post from the site to read, with editing left to the web editor.
struct ReaderScreen: View {
    let model: AppModel
    let summary: PostSummary
    @State private var post: SitePost?
    @State private var problem: String?
    @State private var isShowingVersions = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        Group {
            if let post { PostPage(model: model, post: post) }
            else if let problem { ContentUnavailableView("Can’t open it right now", systemImage: "wifi.slash", description: Text(problem)) }
            else { ProgressView() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(Look.sitePaper(post?.accent)))
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if summary.published { ShareLink(item: model.library.site.appending(path: summary.page)) }
                Button("Versions", systemImage: "clock.arrow.circlepath") { isShowingVersions = true }
                    .accessibilityIdentifier("versions")
                Button("Edit on Web") { openURL(model.library.site.appending(path: "admin/edit/\(summary.id)")) }
                    .accessibilityIdentifier("edit.web")
            }
        }
        .task { await load() }
        .sheet(isPresented: $isShowingVersions) {
            NavigationStack {
                VersionsView(model: model, post: summary.id, record: model.library.shelved(summary.id)) {
                    isShowingVersions = false
                    Task { await load() }
                }
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", role: .close) { isShowingVersions = false } } }
            }
        }
    }

    private func load() async {
        do {
            switch try await model.library.open(summary) {
            case .editor(let id): model.open = .editor(id)
            case .reader(let post): self.post = post
            }
        } catch { problem = error.localizedDescription }
    }
}

/// The post as it would be on the site, before anyone else sees it.
struct PreviewScreen: View {
    let model: AppModel
    let id: UUID
    @Environment(\.dismiss) private var dismiss

    private var record: PostRecord? { model.library.records[id] }

    /// What the site would be given, whether or not it has been yet.
    private var post: SitePost? {
        guard let record else { return nil }
        let fields = record.fields
        return SitePost(id: "preview-\(record.id)", slug: record.wantedSlug, title: fields.title, content: fields.content, summary: fields.summary, tags: fields.tags, image: fields.image, updatedAt: "\(fields.hashValue)", accent: record.accent, project: fields.project)
    }

    var body: some View {
        NavigationStack {
            Group {
                if !model.library.isSignedIn {
                    ContentUnavailableView {
                        Label("Sign in to preview", systemImage: "eye")
                    } description: { Text("The site itself draws the preview, so it is just what readers get.") } actions: {
                        Button("Sign In") { Task { await model.signIn() } }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    }
                } else if let post { PostPage(model: model, post: post) }
            }
            .safeAreaInset(edge: .top) {
                if let waiting = record?.waiting, !waiting.isEmpty, model.library.isSignedIn {
                    Text(waiting.count == 1 ? "One photo or video is uploaded when you save, and is not shown yet." : "\(waiting.count) photos and videos are uploaded when you save, and are not shown yet.")
                        .font(.footnote).foregroundStyle(.secondary).padding(10)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(Look.sitePaper(record?.accent)))
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", role: .close) { dismiss() }.accessibilityIdentifier("preview.done") } }
        }
    }
}
