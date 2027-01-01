import PhotosUI
import SchierKit
import SwiftUI

// What came to a post's details with projects (BRIEF.md, Things I've made):
// the featured picture and the links between the two, which both have, and
// what only a project says.

/// The picture beside it in lists: one of the text's, pressed to choose it
/// and again for none, or another. One of the text's is the same file, used
/// twice.
struct FeaturedSection: View {
    let library: Library
    let id: UUID
    @State private var picked: PhotosPickerItem?
    @State private var problem: String?

    private var record: PostRecord? { library.records[id] }
    private var cover: PostDetails.Cover? { record?.details.image }

    private func isFeatured(_ media: MediaBlock) -> Bool {
        guard let record, let cover else { return false }
        if let asset = cover.asset, asset == media.asset { return true }
        let path = record.path(MediaBlock(kind: .image, asset: cover.asset, path: cover.path))
        return path != nil && path == record.path(media)
    }

    /// The text's photos, each once, with the featured one before them when
    /// it is not among them.
    private var photos: [MediaBlock] {
        var all: [MediaBlock] = []
        for media in record?.document.media ?? [] where media.kind == .image && !all.contains(where: { $0.asset == media.asset && $0.path == media.path }) { all.append(media) }
        if let cover, !all.contains(where: isFeatured) { all.insert(MediaBlock(kind: .image, asset: cover.asset, path: cover.path), at: 0) }
        return all
    }

    var body: some View {
        Section {
            if !photos.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 10) {
                        ForEach(Array(photos.enumerated()), id: \.element) { n, media in
                            Button { choose(isFeatured(media) ? nil : media) } label: { EntryPicture(library: library, id: id, media: media) }
                                .buttonStyle(.plain)
                                .overlay { if isFeatured(media) { RoundedRectangle(cornerRadius: 10).strokeBorder(Look.accent.color, lineWidth: 3) } }
                                .accessibilityLabel(media.caption.isEmpty ? "Photo \(n + 1)" : media.caption)
                                .accessibilityAddTraits(isFeatured(media) ? .isSelected : [])
                                .accessibilityIdentifier("details.featured.\(n + 1)")
                        }
                    }
                    .padding(.vertical, 2)
                }
                .scrollIndicators(.hidden)
            }
            PhotosPicker(photos.isEmpty ? "Choose a Photo…" : "Choose Another…", selection: $picked, matching: .images, preferredItemEncoding: .current)
                .accessibilityIdentifier("details.featured.choose")
            if let problem { Text(problem).foregroundStyle(.orange) }
        } header: {
            Text("Featured image")
        } footer: {
            Text(cover == nil ? "None. Tap a photo from the text to show it small beside this in lists." : "Small beside this in lists. Tap it again for none.")
        }
        .onChange(of: picked) { _, item in
            guard let item else { return }
            picked = nil
            Task { await add(item) }
        }
    }

    private func choose(_ media: MediaBlock?) {
        library.edit(id) { $0.details.image = media.map { PostDetails.Cover(asset: $0.asset, path: $0.path) } }
    }

    private func add(_ item: PhotosPickerItem) async {
        problem = nil
        do {
            guard let data = try await item.loadTransferable(type: Data.self), let type = item.supportedContentTypes.first(where: { $0.conforms(to: .image) }) else { throw MediaIntake.Refusal("That is not a photo this app can read.") }
            let asset = try library.add(try await MediaIntake.read(data, type: type), to: id)
            choose(MediaBlock(kind: .image, asset: asset.id))
        } catch { problem = error.localizedDescription }
    }
}

/// A photo, small and square, from the file here or the site's copy.
private struct EntryPicture: View {
    let library: Library
    let id: UUID
    let media: MediaBlock
    @State private var image: UIImage?

    var body: some View {
        Color(Look.codeGround)
            .frame(width: 72, height: 72)
            .overlay { if let image { Image(uiImage: image).resizable().scaledToFill() } }
            .clipShape(.rect(cornerRadius: 10))
            .task(id: [media.asset?.uuidString, media.path]) { image = await picture() }
    }

    private func picture() async -> UIImage? {
        guard let record = library.records[id] else { return nil }
        if let asset = media.asset.flatMap({ record.assets[$0] }), let image = await MediaIntake.picture(of: library.store.url(of: asset, in: id), kind: .image, pixels: 320) { return UIImage(cgImage: image) }
        // One that is not an upload, such as an app's icon, has no small copy.
        guard let path = record.path(media), let url = URL(string: path.hasPrefix("/media/") ? MediaPath.thumbnail(path, width: 320) : path, relativeTo: library.site) else { return nil }
        return (try? await URLSession(configuration: .site).data(from: url)).flatMap { UIImage(data: $0.0) }
    }
}

/// When a project was made, where it stands and where else it is.
struct ProjectSections: View {
    let library: Library
    let id: UUID

    private var facts: ProjectFacts { library.records[id]?.details.project ?? ProjectFacts() }

    private func fact<T: Equatable>(_ path: WritableKeyPath<ProjectFacts, T>) -> Binding<T> {
        Binding(get: { facts[keyPath: path] }, set: { new in library.edit(id) { $0.details.project?[keyPath: path] = new } })
    }

    private func field(_ name: String, _ path: WritableKeyPath<ProjectFacts, String>, _ prompt: String = "None", _ keyboard: UIKeyboardType = .default, _ identifier: String) -> some View {
        LabeledContent(name) {
            TextField(name, text: fact(path), prompt: Text(prompt))
                .multilineTextAlignment(.trailing).autocorrectionDisabled().keyboardType(keyboard)
                .textInputAutocapitalization(keyboard == .default ? .sentences : .never)
                .accessibilityIdentifier("details.\(identifier)")
        }
    }

    var body: some View {
        Section {
            field("Made", \.started, "2022 or 2022-12-24", .numbersAndPunctuation, "started")
            if !facts.ongoing { field("Finished", \.ended, "If it took a while", .numbersAndPunctuation, "ended") }
            Toggle("Ongoing", isOn: Binding(get: { facts.ongoing }, set: { on in
                library.edit(id) {
                    $0.details.project?.ongoing = on
                    if on { $0.details.project?.ended = "" }
                }
            }))
            .accessibilityIdentifier("details.ongoing")
        } header: {
            Text("When")
        } footer: {
            let tidy = facts.started.isEmpty && facts.ended.isEmpty
            Text(facts.problem ?? (tidy && !facts.ongoing ? "A year, a month or a day, as exactly as you know. Empty goes under Date unknown." : "Shown as \(facts.label)."))
        }
        Section {
            LabeledContent("Status") {
                HStack {
                    TextField("Status", text: fact(\.status), prompt: Text("None")).multilineTextAlignment(.trailing).accessibilityIdentifier("details.status")
                    Menu {
                        ForEach(["In progress", "Finished", "Acquired", "Retired"], id: \.self) { status in Button(status) { fact(\.status).wrappedValue = status } }
                    } label: { Image(systemName: "chevron.up.chevron.down").font(.footnote) }
                        .accessibilityLabel("Usual statuses")
                        .accessibilityIdentifier("details.status.usual")
                }
            }
            field("Website", \.website, "None", .URL, "website")
            field("Source", \.sourceUrl, "None", .URL, "source")
            field("Revenue", \.revenue, "None", .default, "revenue")
        }
    }
}

/// The projects a post is about, or the posts about a project, of those the
/// site has.
struct LinksRow: View {
    let library: Library
    let id: UUID

    private var record: PostRecord? { library.records[id] }
    private var name: String { record?.isProject == true ? "Writing About It" : "Projects" }

    var body: some View {
        NavigationLink { LinksPage(library: library, id: id, name: name) } label: {
            LabeledContent(name) { Text(said).lineLimit(1) }
        }
        .accessibilityIdentifier("details.links")
    }

    private var said: String {
        let links = record?.links ?? []
        if links.isEmpty { return "None" }
        let titles = links.compactMap { link in library.remote.first { $0.id == link }?.title ?? record?.link?.post.links?.first { $0.id == link }?.title }
        return links.count == 1 ? titles.first ?? "1" : "\(links.count)"
    }
}

private struct LinksPage: View {
    let library: Library
    let id: UUID
    let name: String
    @State private var search = ""
    /// What was linked when this was opened, which stays at the top.
    @State private var first: [String] = []

    private var record: PostRecord? { library.records[id] }

    private var entries: [PostSummary] {
        let isProject = record?.isProject == true
        let words = search.split(separator: " ")
        let all = library.remote.filter { ($0.project != nil) != isProject }
            .filter { entry in words.allSatisfy { entry.title.localizedStandardContains($0) } }
            .sorted { isProject ? $0.date > $1.date : $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        return all.filter { first.contains($0.id) } + all.filter { !first.contains($0.id) }
    }

    var body: some View {
        List {
            Section {
                ForEach(entries) { entry in
                    let isLinked = record?.links.contains(entry.id) == true
                    Button { toggle(entry.id) } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(entry.title.isEmpty ? "Untitled" : entry.title).foregroundStyle(Look.ink.color)
                                if !entry.published { Text("Draft").font(.footnote).foregroundStyle(.secondary) }
                            }
                            Spacer()
                            if isLinked { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Look.accent.color) }
                        }
                    }
                    .accessibilityAddTraits(isLinked ? .isSelected : [])
                }
                if entries.isEmpty { Text(search.isEmpty ? "None on the site yet." : "None by that name.").foregroundStyle(.secondary) }
            } footer: {
                Text(record?.isProject == true ? "Readers see the published ones on its page, from the first." : "Each published one is named on the post, and the post on its page.")
            }
        }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Find by title")
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { first = record?.links ?? [] }
    }

    private func toggle(_ entry: String) {
        library.edit(id) {
            var links = $0.links
            if let n = links.firstIndex(of: entry) { links.remove(at: n) } else { links.append(entry) }
            $0.details.links = links
        }
    }
}
