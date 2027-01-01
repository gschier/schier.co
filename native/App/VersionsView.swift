import SchierKit
import SwiftUI

/// A post's earlier versions: the copies on this device, which nothing else
/// has, and apart from them every save on the site, from anywhere.
struct VersionsView: View {
    let model: AppModel
    /// The post on the site, once it is there.
    let post: String?
    /// The post here: one being edited, or one kept only for its copies.
    let record: UUID?
    /// A version was put in place, so there is a post to go back to.
    let done: () -> Void
    @State private var copies: [Snapshot] = []
    @State private var revisions: [RevisionSummary] = []
    @State private var total = 0
    @State private var problem: String?
    @State private var isLoading = false

    private var library: Library { model.library }

    var body: some View {
        List {
            Section {
                ForEach(copies) { copy in
                    NavigationLink { CopyPage(model: model, copy: copy, record: record!, done: done) } label: { row(copy) }
                        .accessibilityIdentifier("copy")
                }
                if copies.isEmpty { Text("None yet. One is taken every few minutes while you write, and before anything big is taken out.").font(.subheadline).foregroundStyle(.secondary) }
            } header: {
                Label("On this \(device)", systemImage: symbol)
            } footer: { Text("Copies of what you were writing, saved or not. They are only on this \(device), and old ones go after a month.") }

            if let post {
                Section {
                    ForEach(revisions) { revision in
                        NavigationLink { RevisionPage(model: model, post: post, summary: revision, isNewest: revision.revision == total, record: record, done: done) } label: { row(revision) }
                            .accessibilityIdentifier("revision.\(revision.revision)")
                    }
                    if let problem { Label(problem, systemImage: "wifi.slash").font(.subheadline).foregroundStyle(.secondary) }
                    if isLoading { ProgressView().frame(maxWidth: .infinity) } else if let last = revisions.last, last.revision > 1 { Button("Show Older") { Task { await load(before: last.revision) } } }
                } header: {
                    Label("On the site", systemImage: "globe")
                } footer: { Text("Every save, from any device, the web or an assistant. Only you can see them.") }
            }
        }
        .navigationTitle("Versions")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private var device: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : UIDevice.current.userInterfaceIdiom == .mac ? "Mac" : "iPhone" }
    private var symbol: String { UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : UIDevice.current.userInterfaceIdiom == .mac ? "laptopcomputer" : "iphone" }

    private func load(before: Int? = nil) async {
        if let record, before == nil { copies = library.snapshots(record) }
        guard let post, !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            let list = try await library.revisions(post, before: before)
            revisions = (before == nil ? [] : revisions) + list.revisions
            total = list.total
            problem = nil
        } catch is CancellationError {} catch { problem = error.localizedDescription }
    }

    private func row(_ copy: Snapshot) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(copy.taken.formatted(.relative(presentation: .named)).capitalizedFirst)
            Text("\(copy.reason.words) · \(count(copy.document))").font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func row(_ revision: RevisionSummary) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(revision.whatItDid)
            Text([revision.revision == total ? "Now" : nil, revision.savedAt.formatted(date: .abbreviated, time: .shortened), revision.whoDidIt.isEmpty ? nil : revision.whoDidIt].compactMap { $0 }.joined(separator: " · "))
                .font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func count(_ document: PostDocument) -> String {
        let words = document.plainText.split(whereSeparator: \.isWhitespace).count
        return words == 1 ? "1 word" : "\(words) words"
    }
}

private extension Snapshot.Reason {
    var words: String {
        switch self {
        case .writing: "While writing"
        case .clearing: "Before a lot was taken out"
        case .replacing: "Before another version took its place"
        }
    }
}

private extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

// MARK: - One of this device's

private struct CopyPage: View {
    let model: AppModel
    let copy: Snapshot
    let record: UUID
    let done: () -> Void
    @State private var isAsking = false
    @State private var problem: String?

    private var library: Library { model.library }
    private var now: PostRecord? { library.records[record] }

    /// The copy, as if it were the post.
    private var then: PostRecord? {
        guard var then = now else { return nil }
        then.document = copy.document
        let unlisted = then.details.unlisted
        then.details = copy.details
        if then.isPublished { then.details.unlisted = unlisted }
        then.details.accent = copy.details.accent ?? now?.details.accent
        then.assets.merge(copy.assets) { have, _ in have }
        return then
    }

    var body: some View {
        if let now, let then {
            let compared = Comparison(from: Said(now), to: Said(then))
            Form {
                if let problem { Section { Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) } }
                Section {
                    if now.shelved == true {
                        Button("Open as a New Draft") { open() }.accessibilityIdentifier("copy.open")
                    } else if compared.isEmpty {
                        Text("The post says the same now.").foregroundStyle(.secondary)
                    } else {
                        Button("Put This Back…") { isAsking = true }.accessibilityIdentifier("copy.restore")
                    }
                } footer: {
                    Text(now.shelved == true ? "What is on the site and is not changed." : compared.isEmpty ? "" : "It changes what is on this device only, until you save.")
                }
                CompareSections(compared: compared, removed: "As it is now", added: "In this copy")
            }
            .navigationTitle(copy.taken.formatted(date: .abbreviated, time: .shortened))
            .navigationBarTitleDisplayMode(.inline)
            .confirmationDialog("Put this copy back?", isPresented: $isAsking, titleVisibility: .visible) {
                Button("Put It Back") {
                    do {
                        try library.recover(copy, in: record)
                        done()
                    } catch { problem = error.localizedDescription }
                }
            } message: { Text("What is here now is kept as a copy first. Nothing is saved to the site.") }
        }
    }

    private func open() {
        do {
            let new = try library.openCopy(copy, of: record)
            done()
            model.open = .editor(new)
        } catch { problem = error.localizedDescription }
    }
}

// MARK: - One of the site's

private struct RevisionPage: View {
    let model: AppModel
    let post: String
    let summary: RevisionSummary
    let isNewest: Bool
    let record: UUID?
    let done: () -> Void
    @State private var version: Revision?
    /// What the site has, for a post that is only read here.
    @State private var current: SitePost?
    @State private var problem: String?
    @State private var isAsking = false
    @State private var isWorking = false
    @Environment(\.openURL) private var openURL

    private var library: Library { model.library }
    private var here: PostRecord? { library.record(of: post) }
    private var isPublished: Bool { here?.isPublished ?? current?.published ?? summary.published }

    var body: some View {
        Form {
            if let problem { Section { Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) } }
            if let version, let now = here.map({ Said($0) }) ?? current.map({ Said($0) }) {
                let compared = Comparison(from: now, to: after(version, now))
                Section { action(version, compared) } footer: { footer(version, compared) }
                Section {
                    NavigationLink("Read It") {
                        PostPage(model: model, post: SitePost(id: "version-\(post)-\(version.revision)", slug: version.slug, title: version.title, content: version.content, summary: version.summary, tags: version.tags, image: version.image, updatedAt: "\(version.revision)", accent: version.accent, project: version.project))
                    }
                }
                CompareSections(compared: compared, removed: "As it is now", added: "In this version")
            } else if problem == nil {
                Section { HStack { Text("Asking the site…"); Spacer(); ProgressView() } }
            }
        }
        .navigationTitle(summary.savedAt.formatted(date: .abbreviated, time: .shortened))
        .navigationBarTitleDisplayMode(.inline)
        .interactiveDismissDisabled(isWorking)
        .task { await load() }
        .confirmationDialog("Restore this version?", isPresented: $isAsking, titleVisibility: .visible) {
            Button("Restore") { restore() }
        } message: { Text(asked) }
    }

    private var asked: String {
        (isPublished ? "Readers see it at once. " : "It is saved to the site. ")
            + (here?.isUnsaved == true ? "What you have not saved is kept on this device first. " : "")
            + "What the site has now stays in the list, so you can go back."
    }

    /// The post once it is restored: what the site says stays, does.
    private func after(_ version: Revision, _ now: Said) -> Said {
        var after = Said(version)
        let kept = version.restore.keeps.map(\.field)
        if kept.contains("slug") { after.slug = now.slug }
        if kept.contains("unlisted") { after.unlisted = now.unlisted }
        return after
    }

    @ViewBuilder private func action(_ version: Revision, _ compared: Comparison) -> some View {
        if compared.isEmpty {
            Text(isNewest ? "This is how it is now." : "It says the same now.").foregroundStyle(.secondary)
        } else if version.restore.changes.isEmpty {
            // Only this device's own changes set them apart.
            Text("This is what the site has now. The difference is what you have not saved.").foregroundStyle(.secondary)
        } else if here?.conflict != nil {
            Text("It was saved somewhere else. Choose which one to keep in its details first.").foregroundStyle(.secondary)
        } else if here != nil, !library.canEdit(version) {
            Button("Restore on the Web") { openURL(library.site.appending(path: "admin/versions/\(post)").appending(queryItems: [URLQueryItem(name: "version", value: "\(version.revision)")])) }
                .accessibilityIdentifier("revision.web")
        } else {
            Button { isAsking = true } label: { HStack { Text("Restore This Version…"); Spacer(); if isWorking { ProgressView() } } }
                .disabled(isWorking || version.restore.problem != nil)
                .accessibilityIdentifier("revision.restore")
        }
    }

    @ViewBuilder private func footer(_ version: Revision, _ compared: Comparison) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let why = version.restore.problem { Text(why + ".") }
            if here != nil, !version.restore.changes.isEmpty, !library.canEdit(version) { Text("This version has something in it that this app would change, so it is restored and edited on the web.") }
            if !compared.isEmpty { ForEach(version.restore.keeps, id: \.field) { Text($0.why + ".") } }
        }
    }

    private func load() async {
        do {
            if here == nil { current = try await library.api.post(post) }
            version = try await library.revision(post, summary.revision)
            problem = nil
        } catch is CancellationError {} catch { problem = error.localizedDescription }
    }

    private func restore() {
        guard let version else { return }
        isWorking = true
        problem = nil
        Task {
            defer { isWorking = false }
            do {
                try await library.restore(version, of: post)
                done()
            } catch {
                let why = error.localizedDescription
                await load()
                problem = why
            }
        }
    }
}

// MARK: - What differs

/// Two readings of a post side by side: the site's and this device's.
struct ComparePage: View {
    let model: AppModel
    let title: String
    let from: SitePost
    let to: PostRecord?
    let removed: String
    let added: String

    var body: some View {
        Form {
            if let to { CompareSections(compared: Comparison(from: Said(from), to: Said(to)), removed: removed, added: added) }
            Section { NavigationLink("Read the One on the Site") { PostPage(model: model, post: from) } }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The fields that differ and the text's changes. What goes is struck out
/// and what comes is underlined, so it does not hang on colour.
struct CompareSections: View {
    let compared: Comparison
    let removed: String
    let added: String

    var body: some View {
        if !compared.isEmpty {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    mark(.init(kind: .removed, text: removed))
                    mark(.init(kind: .added, text: added))
                }
                .font(.footnote)
            }
        }
        if !compared.fields.isEmpty {
            Section {
                ForEach(compared.fields) { field in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(field.name).font(.footnote).foregroundStyle(.secondary)
                        if field.isAccent {
                            accent(.removed, field.from)
                            accent(.added, field.to)
                        } else {
                            if !field.from.isEmpty { mark(.init(kind: .removed, text: field.from)) }
                            if field.to.isEmpty { Text("None").foregroundStyle(.secondary) } else { mark(.init(kind: .added, text: field.to)) }
                        }
                    }
                }
            }
        }
        if !compared.rows.isEmpty {
            let shown = Array(compared.rows.filter { !isBlank($0) }.enumerated())
            Section("Text") {
                ForEach(shown, id: \.offset) { _, row in line(row).listRowSeparator(.hidden) }
                if shown.isEmpty { Text("Only empty lines differ.").foregroundStyle(.secondary) }
            }
            .listRowInsets(EdgeInsets(top: 5, leading: 16, bottom: 5, trailing: 16))
            .environment(\.defaultMinListRowHeight, 1)
        }
    }

    /// A color by its name, and beside it the color.
    private func accent(_ kind: TextDiff.Kind, _ accent: String) -> some View {
        HStack(spacing: 8) {
            Circle().fill(Color(UIColor(hex: accent.isEmpty ? Accent.rust : accent))).frame(width: 14, height: 14).accessibilityHidden(true)
            mark(.init(kind: kind, text: accent.isEmpty ? "The site’s own" : accent))
        }
    }

    /// The empty lines between paragraphs, which the room between rows says.
    private func isBlank(_ row: TextDiff.Row) -> Bool {
        if case .line(let part) = row { part.text.allSatisfy(\.isWhitespace) } else { false }
    }

    @ViewBuilder private func line(_ row: TextDiff.Row) -> some View {
        switch row {
        case .skipped(let count): Text(count == 1 ? "1 line the same" : "\(count) lines the same").font(.footnote).foregroundStyle(.secondary)
        case .line(let part): mark(part)
        case .edited(let parts): Text(parts.reduce(into: AttributedString()) { $0 += styled($1) }).accessibilityLabel(parts.map(spoken).joined(separator: ", "))
        }
    }

    private func mark(_ part: TextDiff.Part) -> some View { Text(styled(part)).accessibilityLabel(spoken(part)) }

    private func spoken(_ part: TextDiff.Part) -> String { part.kind == .same ? part.text : "\(part.kind == .removed ? "Removed" : "Added"): \(part.text)" }

    private func styled(_ part: TextDiff.Part) -> AttributedString {
        var text = AttributedString(part.text)
        switch part.kind {
        case .same: break
        case .removed:
            text.strikethroughStyle = .single
            text.backgroundColor = .red.opacity(0.16)
        case .added:
            text.underlineStyle = .single
            text.backgroundColor = Look.accent.color.opacity(0.18)
        }
        return text
    }
}
