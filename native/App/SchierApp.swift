import AuthenticationServices
import Network
import SchierKit
import SwiftUI

@main
struct SchierApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .tint(Color(Look.accent))
                .preferredColorScheme(AppModel.appearance)
                .task { await model.keepUp() }
        }
        .onChange(of: phase) { _, now in model.sceneChanged(now) }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Post") { model.compose() }.keyboardShortcut("n")
            }
        }
    }
}

/// What every screen shares.
@Observable
final class AppModel {
    let library: Library
    let widgets: WidgetHost
    /// The post on screen.
    var open: Destination?
    var isSigningIn = false
    var signInProblem: String?

    @ObservationIgnored private var loopback: Loopback?
    @ObservationIgnored private var browser: ASWebAuthenticationSession?
    @ObservationIgnored private let anchor = Anchor()
    @ObservationIgnored private let network = NWPathMonitor()
    /// Where the browser sheet ends up, which closes it.
    private static let scheme = "co.schier.app"

    /// The system's, but for a debug build asked to be dark, on a simulator
    /// that cannot be.
    static var appearance: ColorScheme? {
        #if DEBUG
        ProcessInfo.processInfo.environment["SCHIER_DARK"] == nil ? nil : .dark
        #else
        nil
        #endif
    }

    enum Destination: Hashable {
        case editor(UUID)
        case site(PostSummary)
    }

    init() {
        var site = URL(string: "https://schier.co")!
        var root = URL.applicationSupportDirectory.appending(path: "schier.co", directoryHint: .isDirectory)
        #if DEBUG
        // For trying the app on a local site (scripts/local-site.mjs), with
        // files of its own so nothing of the real one's is touched.
        let environment = ProcessInfo.processInfo.environment
        if let other = environment["SCHIER_SITE"].flatMap(URL.init(string:)), other.host() == "localhost" {
            site = other
            root = .applicationSupportDirectory.appending(path: "local-\(other.port ?? 80)", directoryHint: .isDirectory)
            if environment["SCHIER_FRESH"] != nil {
                try? FileManager.default.removeItem(at: root)
                try? KeychainAccessStore(site: site).write(nil)
            }
        }
        #endif
        do {
            library = Library(site: site, store: try PostStore(root: root), access: KeychainAccessStore(site: site))
        } catch {
            // Nowhere at all to write: say so rather than take words that
            // would be lost.
            fatalError("No storage for posts: \(error)")
        }
        widgets = WidgetHost(site: site, folder: root.appending(path: "Widgets"))
    }

    func compose() { open = .editor(library.newPost()) }

    func sceneChanged(_ phase: ScenePhase) {
        switch phase {
        case .active:
            loopback?.resume()
            Task { await refresh() }
        case .inactive, .background: library.flush()
        @unknown default: library.flush()
        }
    }

    func refresh() async {
        await library.refresh()
        for entry in library.catalogue { await widgets.prepare(name: entry.name, version: entry.latest) }
    }

    /// Saves what is waiting as soon as there is a connection again.
    func keepUp() async {
        for await path in network where path.status == .satisfied { await refresh() }
    }

    func signIn() async {
        guard !isSigningIn else { return }
        isSigningIn = true
        signInProblem = nil
        defer { isSigningIn = false }
        let loopback = Loopback(done: "\(Self.scheme)://signed-in")
        self.loopback = loopback
        defer {
            loopback.stop()
            self.loopback = nil
        }
        do {
            let client = OAuthClient(site: library.site)
            let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : UIDevice.current.userInterfaceIdiom == .mac ? "Mac" : "iPhone"
            let attempt = try await client.begin(port: try await loopback.start(), name: "schier.co for \(device)")
            let browser = ASWebAuthenticationSession(url: attempt.url, callback: .customScheme(Self.scheme)) { _, error in
                // Closed by hand; when it is closed by the answer, the answer
                // is already here.
                if error != nil { loopback.stop() }
            }
            browser.presentationContextProvider = anchor
            self.browser = browser
            guard browser.start() else { throw SignInError.unavailable("The browser could not be opened.") }
            let answer = await loopback.answer()
            guard !answer.isEmpty else { return }
            try library.signIn(try await client.finish(attempt, with: answer))
            await refresh()
        } catch SignInError.cancelled {
        } catch { signInProblem = error.localizedDescription }
    }

    private final class Anchor: NSObject, ASWebAuthenticationPresentationContextProviding {
        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            return scenes.flatMap(\.windows).first { $0.isKeyWindow } ?? ASPresentationAnchor(windowScene: scenes.first!)
        }
    }
}
