import PhotosUI
import SchierKit
import SwiftUI

/// The page, and the few things around it.
struct EditorScreen: View {
    let model: AppModel
    let id: UUID
    @State private var holder = Holder()
    @State private var isShowingDetails = false
    @State private var isPreviewing = false

    /// Keeps the one controller for as long as the screen lasts.
    private final class Holder {
        var controller: EditorController?
        func controller(_ model: AppModel, _ id: UUID) -> EditorController {
            if let controller { return controller }
            let new = EditorController(library: model.library, id: id, widgets: model.widgets)
            controller = new
            return new
        }
    }

    var body: some View {
        let controller = holder.controller(model, id)
        PageView(controller: controller)
            .ignoresSafeArea()
            .background(Color(Look.paper))
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { tools(controller) }
            .modifier(EditorSheets(model: model, controller: controller, state: controller.state))
            .sheet(isPresented: $isShowingDetails) { DetailsView(model: model, id: id) { isShowingDetails = false; isPreviewing = true } }
            .fullScreenCover(isPresented: $isPreviewing) { PreviewScreen(model: model, id: id) }
            .modifier(SaveSteps(model: model, id: id) { isShowingDetails = true })
            .modifier(Upkeep(library: model.library, id: id, controller: controller))
            .onChange(of: isShowingDetails || isPreviewing || controller.state.sheet != nil) { _, isCovered in model.isCovered = isCovered }
            // A post left from a sheet does not leave the next one covered.
            .onAppear { model.isCovered = false }
            .onDisappear {
                // Gone for good, not under a preview.
                if model.open != .editor(id) { model.library.close(id) }
            }
    }

    @ToolbarContentBuilder private func tools(_ controller: EditorController) -> some ToolbarContent {
        // Beside the way back, where a phone has the room for it.
        ToolbarItem(placement: .topBarLeading) { StandingLabel(library: model.library, id: id) { isShowingDetails = true } }
            .sharedBackgroundVisibility(.hidden)
        ToolbarItem(placement: .topBarTrailing) { SaveButton(library: model.library, id: id) { model.save() } }
        ToolbarSpacer(.fixed, placement: .topBarTrailing)
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button("Preview", systemImage: "eye") { leave(controller); isPreviewing = true }
                .tint(Look.ink.color)
                .accessibilityIdentifier("preview")
            Button("Post details", systemImage: "paperplane") { leave(controller); isShowingDetails = true }
                .tint(Look.ink.color)
                .accessibilityIdentifier("details")
        }
    }

    private func leave(_ controller: EditorController) {
        controller.view.endEditing(true)
        model.library.flush()
    }
}

/// What opens over the page while writing.
private struct EditorSheets: ViewModifier {
    let model: AppModel
    let controller: EditorController
    @Bindable var state: EditorState

    func body(content: Content) -> some View {
        content
            .sheet(item: $state.sheet, onDismiss: { controller.sheetClosed() }) { sheet($0) }
            .alert("Something went wrong", isPresented: Binding(get: { state.problem != nil }, set: { if !$0 { state.problem = nil } })) {} message: { Text(state.problem ?? "") }
    }

    @ViewBuilder private func sheet(_ sheet: EditorState.Sheet) -> some View {
        switch sheet {
        case .media(let place):
            MediaPicker(place: place) { providers in
                state.sheet = nil
                if !providers.isEmpty { controller.take(providers, to: place) }
            }
            .ignoresSafeArea()
        case .photos(let object):
            PhotosEditor(controller: controller, state: state, object: object)
        case .widgets:
            WidgetPicker(model: model) { widget in controller.edit { controller.text.insert(.widget(widget)) } }
        case .widget(let object):
            if case .widget(let widget)? = controller.text.objects[object] {
                WidgetSettings(model: model, widget: widget) { new in
                    controller.edit { controller.text.update(object, change: .object(object)) { $0 = .widget(new) } }
                    controller.measure(object)
                }
            }
        case .link(let address, let words):
            LinkSheet(address: address, words: words) { address, words in controller.edit { controller.text.setLink(address, words: words) } }
        }
    }
}

/// Keeps the page up with what happens to the post outside it.
private struct Upkeep: ViewModifier {
    let library: Library
    let id: UUID
    let controller: EditorController

    func body(content: Content) -> some View {
        let record = library.records[id]
        content
            .onChange(of: library.reloads[id]) { controller.reload() }
            .onChange(of: record?.assets) { controller.refreshMedia() }
            .onChange(of: library.progress) { controller.refreshMedia() }
            .task(id: record?.unready.count) {
                // While a video is being converted, ask now and then.
                while !Task.isCancelled, library.records[id]?.unready.contains(where: { $0.video?.status == .processing }) == true {
                    try? await Task.sleep(for: .seconds(5))
                    await library.checkVideos(id)
                }
            }
    }
}

private struct PageView: UIViewControllerRepresentable {
    let controller: EditorController
    func makeUIViewController(context: Context) -> EditorController { controller }
    func updateUIViewController(_ controller: EditorController, context: Context) {}
}

/// Where the post stands, over the page: that it is not all saved, or that
/// saving failed, and nothing at all once it is, but for a moment after. In
/// a word or two, since longer ones push the buttons off a phone's bar; its
/// details say more.
private struct StandingLabel: View {
    let library: Library
    let id: UUID
    let open: () -> Void
    @State private var isJustSaved = false

    var body: some View {
        ZStack {
            if let (words, isUrgent) = said {
                Button(action: open) {
                    Text(words).font(.footnote.weight(.medium)).lineLimit(1).fixedSize().dynamicTypeSize(...DynamicTypeSize.xLarge)
                        .foregroundStyle(isUrgent ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("standing")
            }
        }
        .onChange(of: library.saves[id]) { isJustSaved = true }
        .task(id: library.saves[id]) {
            guard isJustSaved else { return }
            UIAccessibility.post(notification: .announcement, argument: "Saved")
            try? await Task.sleep(for: .seconds(2.5))
            isJustSaved = false
        }
    }

    private var said: (String, Bool)? {
        if library.diskProblem != nil { return ("Not kept here", true) }
        if library.saving.contains(id) { return ("Saving…", false) }
        guard let record = library.records[id] else { return nil }
        let isHeld = library.failures[id] != nil
        return switch record.standing {
        case .conflict: ("Two versions", true)
        case .refused: ("Save failed", true)
        case .edited: isHeld ? ("Save failed", true) : ("Unsaved", false)
        case .unsaved: isHeld ? ("Save failed", true) : ("Unsaved", false)
        case .local: record.isBlank ? nil : isHeld ? ("Save failed", true) : ("Unsaved", false)
        case .published: (isJustSaved ? "Saved" : "Published", false)
        case .saved: isJustSaved ? ("Saved", false) : nil
        }
    }
}

/// Lit while there is something to save.
private struct SaveButton: View {
    let library: Library
    let id: UUID
    let save: () -> Void

    var body: some View {
        let record = library.records[id]
        let canSave = record.map { $0.isUnsaved || $0.conflict != nil } == true && !library.saving.contains(id)
        Button("Save", action: save)
            .fontWeight(.semibold)
            .tint(Look.accent.color)
            .disabled(!canSave)
            // A phone with a keyboard has no menu to find it in.
            .keyboardShortcut("s")
            .accessibilityIdentifier("save")
    }
}

/// What Save asks and says: that readers will see it, that there is a
/// sign-in first, or that it did not go through.
private struct SaveSteps: ViewModifier {
    @Bindable var model: AppModel
    let id: UUID
    /// Shows the post's details, where the ways out of a conflict are.
    let choose: () -> Void

    private var title: String { model.library.records[id]?.document.title ?? "" }
    private func isOn(_ step: AppModel.SaveStep) -> Binding<Bool> { Binding(get: { model.saveStep == step }, set: { if !$0, model.saveStep == step { model.saveStep = nil } }) }
    private var failure: String? { if case .failed(let why)? = model.saveStep { why } else { nil } }

    func body(content: Content) -> some View {
        content
            .alert("Update “\(title)”?", isPresented: isOn(.update)) {
                Button("Cancel", role: .cancel) {}
                Button("Update the \(model.library.records[id]?.isProject == true ? "Project" : "Post")") { model.update() }
            } message: { Text("It is published, so readers see your changes at once.") }
            .alert("Sign in to save", isPresented: isOn(.signIn)) {
                Button("Not Now", role: .cancel) {}
                Button("Sign In") { Task { await model.signInAndSave() } }
            } message: { Text("Everything you have written is kept on this device. Saving puts it on \(model.library.site.host() ?? "the site"), where your other devices can get it.") }
            .alert("The save did not finish", isPresented: Binding(get: { failure != nil }, set: { if !$0 { model.saveStep = nil } }), presenting: failure) { _ in
                Button("OK", role: .cancel) {}
            } message: { Text("\($0) Everything is kept on this device.") }
            .onChange(of: model.saveStep) { _, step in
                guard step == .choose else { return }
                model.saveStep = nil
                choose()
            }
    }
}

/// The system's own photo picker, which needs no permission: the app sees
/// only what is picked.
struct MediaPicker: UIViewControllerRepresentable {
    let place: EditorState.Place
    let picked: ([NSItemProvider]) -> Void

    func makeUIViewController(context: Context) -> PHPickerViewController {
        var configuration = PHPickerConfiguration()
        configuration.filter = .any(of: [.images, .videos])
        switch place {
        case .caret: configuration.selectionLimit = 0
        case .replacing: configuration.selectionLimit = 1
        // What a gallery is made of here.
        case .after: (configuration.selectionLimit, configuration.filter) = (0, .images)
        }
        configuration.selection = .ordered
        // As they are: the site reads HEIC and turns HDR video itself.
        configuration.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: PHPickerViewController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(picked) }

    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        let picked: ([NSItemProvider]) -> Void
        init(_ picked: @escaping ([NSItemProvider]) -> Void) { self.picked = picked }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) { picked(results.map(\.itemProvider)) }
    }
}

private struct LinkSheet: View {
    @State private var address: String
    @State private var words: String
    private let hasWords: Bool
    let done: (String, String?) -> Void
    private let wasLinked: Bool
    @Environment(\.dismiss) private var dismiss
    @FocusState private var isFocused: Bool

    init(address: String, words: String?, done: @escaping (String, String?) -> Void) {
        var address = address
        let isLinked = !address.isEmpty
        if address.isEmpty, let copied = UIPasteboard.general.hasURLs ? UIPasteboard.general.url : nil, ["http", "https"].contains(copied.scheme) { address = copied.absoluteString }
        _address = State(initialValue: address)
        _words = State(initialValue: words ?? "")
        hasWords = words != nil
        wasLinked = isLinked
        self.done = done
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("Address", text: $address, prompt: Text("example.com"))
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled().focused($isFocused).submitLabel(.done).onSubmit(save)
                    .accessibilityIdentifier("link.address")
                if hasWords { TextField("Text", text: $words, prompt: Text("Text")) }
                if wasLinked { Button("Remove Link", role: .destructive) { done("", nil); dismiss() } }
            }
            .navigationTitle("Link")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done", role: .confirm, action: save).disabled(Link.clean(address) == nil) }
            }
        }
        .presentationDetents([.height(280), .medium])
        .onAppear { isFocused = true }
    }

    private func save() {
        guard SchierKit.Link.clean(address) != nil else { return }
        done(address, words.isEmpty ? nil : words)
        dismiss()
    }

    private typealias Link = SchierKit.Link
}
