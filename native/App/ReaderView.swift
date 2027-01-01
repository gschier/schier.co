import SchierKit
import SwiftUI
import WebKit

/// A post as the site shows it, in the site's own styles. The web view has
/// no cookies and no token: everything it loads is public, but for a draft's
/// own [files] that are only on this device.
struct PostPage: View {
    let model: AppModel
    let post: SitePost
    var files: PreviewFiles?
    @State private var html: String?
    @State private var problem: String?
    /// A photo is open over the page, and has the whole screen.
    @State private var isCovered = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        SitePage(html: html, site: model.library.site, files: files, isCovered: $isCovered)
            .ignoresSafeArea()
            .background(Color(Look.sitePaper(post.accent)))
            .overlay {
                if let problem {
                    ContentUnavailableView("Can’t show it right now", systemImage: "wifi.slash", description: Text(problem))
                } else if html == nil { ProgressView() }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbarVisibility(isCovered ? .hidden : .automatic, for: .navigationBar)
            .statusBarHidden(isCovered)
            .task(id: [post.asDrawn.content, post.accent ?? "", "\(scheme)"]) {
                do {
                    let body = try await model.library.rendered(post.asDrawn)
                    html = PreviewPage.html(title: post.title, body: body, stylesheets: await SiteLook.stylesheets(model.library), isDark: scheme == .dark, accent: post.accent ?? "", files: files?.files ?? [:])
                    isCovered = false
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
    let files: PreviewFiles?
    @Binding var isCovered: Bool

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.allowsInlineMediaPlayback = true
        if let files { configuration.setURLSchemeHandler(files, forURLScheme: PreviewFiles.scheme) }
        configuration.userContentController.add(context.coordinator, name: "page")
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

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeAllScriptMessageHandlers()
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.covered = { isCovered = $0 }
        guard let html, html != context.coordinator.shown else { return }
        context.coordinator.shown = html
        view.loadHTMLString(html, baseURL: site)
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var shown: String?
        var covered: (Bool) -> Void = { _ in }

        /// The page says when a photo is opened over it, and when it closes
        /// (src/lib/appPage.ts).
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.frameInfo.isMainFrame, let isCovered = (message.body as? [String: Any])?["isCovered"] as? Bool { covered(isCovered) }
        }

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
    /// Its photos and videos not on the site yet, for as long as this is open.
    @State private var files: PreviewFiles
    @Environment(\.dismiss) private var dismiss

    init(model: AppModel, id: UUID) {
        self.model = model
        self.id = id
        _files = State(initialValue: PreviewFiles(store: model.library.store))
    }

    private var record: PostRecord? { model.library.records[id] }

    var body: some View {
        NavigationStack {
            Group {
                if !model.library.isSignedIn {
                    ContentUnavailableView {
                        Label("Sign in to preview", systemImage: "eye")
                    } description: { Text("The site itself draws the preview, so it is just what readers get.") } actions: {
                        Button("Sign In") { Task { await model.signIn() } }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    }
                } else if let record { PostPage(model: model, post: files.post(record), files: files) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(Look.sitePaper(record?.accent)))
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", role: .close) { dismiss() }.accessibilityIdentifier("preview.done") } }
        }
    }
}
