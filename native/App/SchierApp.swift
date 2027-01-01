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
                // Quitting on a Mac does not always pass through the
                // background first.
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.willTerminateNotification)) { _ in model.library.flush() }
        }
        .onChange(of: phase) { _, now in model.sceneChanged(now) }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Post") { model.compose(isProject: false) }.keyboardShortcut("n")
                Button("New Project") { model.compose(isProject: true) }.keyboardShortcut("n", modifiers: [.command, .shift])
            }
            CommandGroup(replacing: .saveItem) {
                Button("Save") { model.save() }.keyboardShortcut("s")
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
    /// The list has the projects in it, not the posts.
    var isShowingProjects = false
    var isSigningIn = false
    var signInProblem: String?
    /// What Save has to ask or say, over the post on screen.
    var saveStep: SaveStep?
    /// Something is open over the post, where Save cannot ask anything.
    @ObservationIgnored var isCovered = false

    enum SaveStep: Hashable {
        /// Readers would see it.
        case update
        case signIn
        case failed(String)
        /// It was saved somewhere else too: which to keep is in its details.
        case choose
    }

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

    /// Starts a new post, or a new project, of the kind the list shows if it
    /// is not said.
    func compose(isProject: Bool? = nil) {
        isShowingProjects = isProject ?? isShowingProjects
        open = .editor(library.newPost(isProject: isShowingProjects))
    }

    // MARK: Saving

    /// Saves the post on screen: the button and ⌘S. A published one asks
    /// first, since readers see it.
    func save() {
        guard case .editor(let id) = open, let record = library.records[id] else { return }
        library.flush()
        guard record.isUnsaved || record.conflict != nil else { return }
        let step: SaveStep? = if record.conflict != nil { .choose } else if !library.isSignedIn || library.needsSignIn { .signIn } else if record.isPublished { .update } else { nil }
        if let step {
            if !isCovered { saveStep = step }
        } else {
            attempt(id) { try await self.library.save(id) }
        }
    }

    /// Readers get the changes, having been asked about.
    func update() {
        guard case .editor(let id) = open else { return }
        attempt(id) { try await self.library.showChanges(id) }
    }

    private func attempt(_ id: UUID, _ work: @escaping () async throws -> Void) {
        Task {
            // Pressed and then put in a pocket, it still gets to finish.
            var time = UIBackgroundTaskIdentifier.invalid
            func end() {
                UIApplication.shared.endBackgroundTask(time)
                time = .invalid
            }
            time = UIApplication.shared.beginBackgroundTask { end() }
            defer { end() }
            do { try await work() } catch {
                guard !(error is CancellationError), open == .editor(id), !isCovered else { return }
                saveStep = library.records[id]?.conflict != nil ? .choose : .failed(error.localizedDescription)
            }
        }
    }

    func signInAndSave() async {
        await signIn()
        if library.isSignedIn, !library.needsSignIn { save() } else if let signInProblem { saveStep = .failed(signInProblem) }
    }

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

    /// Looks at the site again as soon as there is a connection.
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
