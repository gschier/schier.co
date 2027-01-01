import SchierKit
import SwiftUI

/// The photos at one place in the post, whether that is one or a gallery:
/// their captions and order, more of them, and fewer. The second makes it a
/// gallery and the last left is a photo again, with nothing to choose. Every
/// change is in the post at once, and undone there like any other.
struct PhotosEditor: View {
    let controller: EditorController
    let state: EditorState
    let object: UUID
    @State private var rows: [Row] = []
    @State private var isPicking = false
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: UUID?

    /// A photo by a name that stays with it as it moves, which its file is
    /// not: one can be there twice.
    private struct Row: Identifiable {
        var id = UUID()
        var media: MediaBlock
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Array(rows.enumerated()), id: \.element.id) { n, row in self.row(row, n) }
                        .onMove { from, to in change { $0.move(fromOffsets: from, toOffset: to) } }
                        .onDelete { gone in change { $0.remove(atOffsets: gone) } }
                }
                Section {
                    Button("Add Photos…", systemImage: "plus") { isPicking = true }
                        .accessibilityIdentifier("photos.add")
                    if state.adding > 0 { HStack(spacing: 10) { ProgressView(); Text("Adding…").foregroundStyle(.secondary) } }
                } footer: {
                    if rows.count == 1 { Text("With more than one, readers swipe through them in this order.") }
                }
            }
            // Its handles and its buttons to remove are always out.
            .environment(\.editMode, .constant(.active))
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", role: .close) { dismiss() }.accessibilityIdentifier("photos.done") } }
        }
        .presentationDetents([.medium, .large])
        .sheet(isPresented: $isPicking) {
            MediaPicker(place: .after(object)) { providers in
                isPicking = false
                if !providers.isEmpty { controller.take(providers, to: .after(object)) }
            }
            .ignoresSafeArea()
        }
        .onAppear(perform: follow)
        .onChange(of: state.changes, follow)
    }

    private var title: String {
        let kinds = Set(rows.map(\.media.kind))
        let noun = kinds.count > 1 ? "Photos and Videos" : kinds == [.video] ? "Videos" : "Photos"
        return rows.count > 1 ? "\(rows.count) \(noun)" : "Photo"
    }

    private func row(_ row: Row, _ n: Int) -> some View {
        HStack(spacing: 12) {
            Thumbnail(controller: controller, media: row.media)
            VStack(alignment: .leading, spacing: 3) {
                TextField("Add a caption", text: caption(row), axis: .vertical)
                    .lineLimit(1...4)
                    .focused($focused, equals: row.id)
                    .submitLabel(.done)
                    .accessibilityLabel("Caption of \(row.media.kind == .video ? "video" : "photo") \(n + 1)")
                    .accessibilityIdentifier("photos.caption.\(n + 1)")
                if let asset = controller.asset(of: row.media), asset.path == nil, asset.failure != nil {
                    Label("Not uploaded. Saving tries it again.", systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange)
                }
            }
        }
        .contextMenu {
            Button("Move Up", systemImage: "arrow.up") { move(row, by: -1) }.disabled(n == 0)
            Button("Move Down", systemImage: "arrow.down") { move(row, by: 1) }.disabled(n == rows.count - 1)
            Button("Remove", systemImage: "trash", role: .destructive) { change { $0.removeAll { $0.id == row.id } } }
        }
        .accessibilityAction(named: "Move up") { move(row, by: -1) }
        .accessibilityAction(named: "Move down") { move(row, by: 1) }
    }

    private func caption(_ row: Row) -> Binding<String> {
        Binding {
            rows.first { $0.id == row.id }?.media.caption ?? ""
        } set: { words in
            guard let n = rows.firstIndex(where: { $0.id == row.id }) else { return }
            // Return is the end of a caption, which is one line on the site.
            if words.contains(where: \.isNewline) { focused = nil }
            change(as: .caption(object, n)) { $0[n].media.caption = words.split(whereSeparator: \.isNewline).joined(separator: " ") }
        }
    }

    private func move(_ row: Row, by step: Int) {
        guard let n = rows.firstIndex(where: { $0.id == row.id }), rows.indices.contains(n + step) else { return }
        withAnimation { change { $0.swapAt(n, n + step) } }
    }

    private func change(as kind: EditorText.Change = .command, _ edit: (inout [Row]) -> Void) {
        var next = rows
        edit(&next)
        guard next.map(\.media) != rows.map(\.media) else { return }
        rows = next
        controller.setItems(next.map(\.media), of: object, change: kind)
        if next.isEmpty { dismiss() }
    }

    /// Takes in what changed from outside: photos that have been read in, or
    /// another version of the post. A photo still there keeps its row, and
    /// its field the keyboard.
    private func follow() {
        let items = controller.items(of: object)
        guard !items.isEmpty else { return dismiss() }
        guard items != rows.map(\.media) else { return }
        var had = rows
        rows = items.map { media in
            guard let n = had.firstIndex(where: { $0.media.asset == media.asset && $0.media.path == media.path }) else { return Row(media: media) }
            return Row(id: had.remove(at: n).id, media: media)
        }
    }
}

private struct Thumbnail: View {
    let controller: EditorController
    let media: MediaBlock
    @State private var image: UIImage?

    var body: some View {
        Color(Look.codeGround)
            .frame(width: 64, height: 64)
            .overlay { if let image { Image(uiImage: image).resizable().scaledToFill() } }
            .overlay { if media.kind == .video { Image(systemName: "play.fill").foregroundStyle(.white).shadow(radius: 3) } }
            .clipShape(.rect(cornerRadius: 8))
            .task(id: [media.asset?.uuidString, media.path]) { image = await controller.picture(of: media, pixels: 320) }
            .accessibilityHidden(true)
    }
}
