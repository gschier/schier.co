import SchierKit
import SwiftUI

/// The library beside or behind the post.
struct RootView: View {
    @Bindable var model: AppModel
    @State private var columns = NavigationSplitViewVisibility.automatic

    var body: some View {
        NavigationSplitView(columnVisibility: $columns) {
            LibraryView(model: model)
                .navigationSplitViewColumnWidth(min: 280, ideal: 340, max: 420)
        } detail: {
            // A stack of its own, so a post goes over the list on a phone.
            NavigationStack {
                switch model.open {
                case .editor(let id) where model.library.records[id] != nil: EditorScreen(model: model, id: id).id(id)
                case .site(let summary): ReaderScreen(model: model, summary: summary).id(summary.id)
                default:
                    Color(Look.paper).ignoresSafeArea()
                        .overlay { Button(model.isShowingProjects ? "New Project" : "New Post", systemImage: "square.and.pencil") { model.compose() }.buttonStyle(.borderless).foregroundStyle(.secondary) }
                }
            }
        }
        .navigationSplitViewStyle(.balanced)
    }
}

/// One line in the list: a post here, or one on the site.
private struct Entry: Identifiable, Hashable {
    var destination: AppModel.Destination
    var title: String
    var snippet: String
    var date: Date
    var isPublished: Bool
    var isUnlisted: Bool
    var standing: PostRecord.Standing
    var tags: [String]
    /// What only a project says, for when it was made, which is what it is
    /// listed by.
    var project: ProjectFacts?
    var id: AppModel.Destination { destination }

    init(_ record: PostRecord) {
        destination = .editor(record.id)
        title = record.document.title.trimmingCharacters(in: .whitespacesAndNewlines)
        snippet = record.document.isEmpty && record.snapped != nil ? "Empty now. Earlier copies are on this device." : String(record.document.plainText.prefix(400)).replacing("\n", with: " ").replacing("\u{2028}", with: " ")
        isPublished = record.isPublished
        date = record.modified
        isUnlisted = record.details.unlisted
        standing = record.standing
        tags = record.details.tags
        project = record.details.project
    }

    init(_ summary: PostSummary) {
        destination = .site(summary)
        title = summary.title
        snippet = summary.summary.replacing("\n", with: " ")
        isPublished = summary.published
        date = summary.published ? summary.date : summary.editedAt
        isUnlisted = summary.unlisted
        standing = summary.published ? .published : .saved
        tags = summary.tags
        project = summary.project
    }

    /// The newest first: a post by its date, and a project by when it was
    /// made, those of no known date last.
    static func isBefore(_ a: Entry, _ b: Entry) -> Bool {
        if let made = a.project, let other = b.project, made.started != other.started { return made.isNewer(than: other) }
        return a.date > b.date
    }

    func matches(_ words: [String], _ text: String) -> Bool {
        let all = "\(title) \(text) \(tags.joined(separator: " "))"
        return words.allSatisfy { all.localizedStandardContains($0) }
    }
}

struct LibraryView: View {
    @Bindable var model: AppModel
    @State private var search = ""
    @State private var isShowingAccount = false
    @State private var deleting: Entry?
    @State private var problem: String?

    private var library: Library { model.library }

    private var entries: (drafts: [Entry], published: [Entry]) {
        let words = search.split(separator: " ").map(String.init)
        let here = library.records.values.filter { !$0.isBlank && $0.shelved != true && $0.isProject == model.isShowingProjects }
        let linked = Set(here.compactMap { $0.link?.post.id })
        let published = Dictionary(library.remote.map { ($0.id, $0.date) }, uniquingKeysWith: { a, _ in a })
        var all = here.map { record in
            var entry = Entry(record)
            // A published post keeps its place by when readers got it.
            if record.isPublished, let date = record.link.flatMap({ published[$0.post.id] }) { entry.date = date }
            return (entry, record.document.plainText)
        }
        all += library.remote.filter { !linked.contains($0.id) && ($0.project != nil) == model.isShowingProjects }.map { (Entry($0), $0.summary) }
        let found = all.filter { words.isEmpty || $0.0.matches(words, $0.1) }.map(\.0).sorted(by: Entry.isBefore)
        return (found.filter { !$0.isPublished }, found.filter(\.isPublished))
    }

    var body: some View {
        let entries = entries
        List(selection: $model.open) {
            Picker("Show", selection: $model.isShowingProjects) {
                Text("Posts").tag(false)
                Text("Projects").tag(true)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("library.kind")
            if let problem = library.diskProblem { Notice(symbol: "externaldrive.badge.exclamationmark", text: problem) }
            if library.needsSignIn {
                Button { Task { await model.signIn() } } label: { Notice(symbol: "person.crop.circle.badge.exclamationmark", text: "Sign in again to save to the site. Everything here is kept.") }
            }
            if model.isShowingProjects, !library.hasProjects { Notice(symbol: "clock.badge.exclamationmark", text: "The site is older than this app and has no projects yet. What you write is kept here.") }
            if !entries.drafts.isEmpty {
                Section("Drafts") { ForEach(entries.drafts) { row($0) } }
            }
            if !entries.published.isEmpty {
                Section("Published") { ForEach(entries.published) { row($0) } }
            }
        }
        .listStyle(.plain)
        .overlay { empty(entries.drafts.isEmpty && entries.published.isEmpty) }
        .scrollContentBackground(.hidden)
        .background(Color(Look.paper))
        .navigationTitle(model.isShowingProjects ? "Projects" : "Posts")
        .searchable(text: $search, prompt: "Search")
        .searchToolbarBehavior(.minimize)
        .refreshable { await model.refresh() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Account", systemImage: library.isSignedIn ? "person.crop.circle" : "person.crop.circle.badge.plus") { isShowingAccount = true }
                    .tint(Color(Look.ink))
                    .accessibilityIdentifier("account")
            }
            DefaultToolbarItem(kind: .search, placement: .bottomBar)
            ToolbarSpacer(.flexible, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) {
                Button(model.isShowingProjects ? "New Project" : "New Post", systemImage: "square.and.pencil") { model.compose() }
                    .accessibilityIdentifier("compose")
            }
        }
        .sheet(isPresented: $isShowingAccount) { AccountView(model: model) }
        .confirmationDialog(deleting.map { $0.title.isEmpty ? "Delete this?" : "Delete “\($0.title)”?" } ?? "", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { entry in
            if case .editor(let id) = entry.destination, let record = library.records[id] {
                if record.link == nil {
                    Button("Delete", role: .destructive) { remove(id) }
                } else {
                    Button(record.isPublished ? "Delete from the site, for everyone" : "Delete here and on the site", role: .destructive) { remove(id, everywhere: true) }
                    if record.standing == .saved || record.standing == .published { Button("Remove from this device only") { remove(id) } }
                }
            }
        } message: { _ in Text("This can’t be undone.") }
        .alert("Not deleted", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {} message: { Text(problem ?? "") }
    }

    private func remove(_ id: UUID, everywhere: Bool = false) {
        if model.open == .editor(id) { model.open = nil }
        guard everywhere else { return library.discard(id) }
        Task {
            do { try await library.deleteEverywhere(id) } catch { problem = error.localizedDescription }
        }
    }

    private func row(_ entry: Entry) -> some View {
        NavigationLink(value: entry.destination) { EntryRow(entry: entry) }
            .listRowBackground(model.open == entry.destination ? Color(Look.accent).opacity(0.12) : .clear)
            .navigationLinkIndicatorVisibility(.hidden)
            .listRowSeparatorTint(Color(Look.faint))
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                if case .editor = entry.destination { Button("Delete", systemImage: "trash") { deleting = entry }.tint(.red) }
            }
            .contextMenu {
                if case .editor = entry.destination { Button("Delete…", systemImage: "trash", role: .destructive) { deleting = entry } }
            }
    }

    @ViewBuilder private func empty(_ isEmpty: Bool) -> some View {
        if isEmpty, !search.isEmpty {
            ContentUnavailableView.search(text: search)
        } else if isEmpty {
            VStack(spacing: 14) {
                Text(model.isShowingProjects ? "Nothing made yet" : "Nothing written yet").font(.title3.weight(.semibold))
                Text("Start a \(model.isShowingProjects ? "project" : "post") with or without a connection.\nSign in when you want it on the site.").font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                Button(model.isShowingProjects ? "New Project" : "New Post") { model.compose() }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule).padding(.top, 6)
            }
            .padding(32)
        }
    }
}

private struct EntryRow: View {
    let entry: Entry

    // Its own colours: the system's turn white on a row the keyboard is on,
    // and this list's highlight is pale.

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(entry.title.isEmpty ? "Untitled" : entry.title)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(entry.title.isEmpty ? Look.faded.color : Look.ink.color)
                    .lineLimit(2)
                Spacer(minLength: 12)
                Text(date).font(.footnote).foregroundStyle(Look.faded.color).monospacedDigit()
            }
            if !entry.snippet.isEmpty { Text(entry.snippet).font(.subheadline).foregroundStyle(Look.faded.color).lineLimit(2) }
            if let (words, symbol, isUrgent) = state {
                Label(words, systemImage: symbol)
                    .font(.footnote)
                    .labelIconToTitleSpacing(5)
                    .foregroundStyle(isUrgent ? .orange : Look.faded.color)
                    .padding(.top, 1)
            }
        }
        .padding(.vertical, 7)
        .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
        .accessibilityElement(children: .combine)
    }

    private var date: String {
        if let project = entry.project { return project.label.isEmpty ? "Date unknown" : project.label }
        return Calendar.current.isDateInToday(entry.date)
            ? entry.date.formatted(date: .omitted, time: .shortened)
            : entry.date.formatted(.dateTime.day().month(.abbreviated).year(Calendar.current.isDate(entry.date, equalTo: .now, toGranularity: .year) ? .omitted : .defaultDigits))
    }

    /// Said only when it is something to know.
    private var state: (String, String, Bool)? {
        switch entry.standing {
        case .conflict: ("Saved elsewhere too", "exclamationmark.arrow.triangle.2.circlepath", true)
        case .refused: ("Not saved to the site", "exclamationmark.triangle", true)
        case .edited: ("Unsaved edits", "pencil.circle", false)
        case .local: ("Only on this device", "iphone", false)
        case .unsaved: ("Unsaved changes", "pencil.circle", false)
        case .saved: nil
        case .published: entry.isUnlisted ? ("Unlisted", "link", false) : nil
        }
    }
}

struct Notice: View {
    let symbol: String
    let text: String
    var body: some View {
        Label(text, systemImage: symbol)
            .font(.subheadline)
            .foregroundStyle(.orange)
            .frame(maxWidth: .infinity, alignment: .leading)
            .listRowBackground(Color.clear)
    }
}

/// Signing in and out.
struct AccountView: View {
    let model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var isLeaving = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if let access = model.library.access, model.library.isSignedIn, !model.library.needsSignIn {
                        LabeledContent("Signed in", value: model.library.site.host() ?? "")
                        LabeledContent("Until", value: access.expires.formatted(date: .long, time: .omitted))
                    } else {
                        Button { Task { await model.signIn() } } label: {
                            HStack {
                                Text(model.library.access == nil ? "Sign In" : "Sign In Again")
                                Spacer()
                                if model.isSigningIn { ProgressView() }
                            }
                        }
                        .disabled(model.isSigningIn)
                        .accessibilityIdentifier("sign.in")
                    }
                } footer: {
                    VStack(alignment: .leading, spacing: 8) {
                        if let problem = model.signInProblem { Text(problem).foregroundStyle(.red) }
                        Text(model.library.isSignedIn ? "What you write is kept on this device as you go. Save puts it on the site, and readers see nothing until you publish." : "You can write without signing in. Signing in lets you save drafts to \(model.library.site.host() ?? "the site"), preview and publish.")
                        if let trouble = model.library.trouble, trouble != .signedOut { Text(trouble.localizedDescription) }
                    }
                }
                if model.library.access != nil {
                    Section { Button("Sign Out", role: .destructive) { isLeaving = true } } footer: { Text("Posts on this device stay on it.") }
                }
            }
            .navigationTitle("Account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", role: .close) { dismiss() } } }
            .confirmationDialog("Sign out?", isPresented: $isLeaving) { Button("Sign Out", role: .destructive) { Task { await model.library.signOut() } } }
        }
        .presentationDetents([.medium, .large])
    }
}
