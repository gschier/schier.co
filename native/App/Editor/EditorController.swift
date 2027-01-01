import SchierKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// What the bar over the keyboard shows and what the page around it needs to
/// know.
@Observable
final class EditorState {
    var kind: BlockMark.Kind = .title
    var style: InlineStyle = []
    var hasSelection = false
    var isInLink = false
    var canIndent = false
    var canOutdent = false
    var canUndo = false
    var canRedo = false
    /// The text or a caption has the keyboard.
    var isWriting = false
    var isInCaption = false
    /// The widget being used in place rather than written around.
    var trying: UUID?

    /// Where photos that are chosen go.
    enum Place: Hashable {
        case caret
        /// In place of one of an object's, by which it is.
        case replacing(UUID, Int)
        /// After an object's last.
        case after(UUID)
    }

    enum Sheet: Identifiable, Hashable {
        case media(Place)
        /// A photo's or a gallery's photos.
        case photos(UUID)
        case widgets
        case widget(UUID)
        case link(address: String, words: String?)

        var id: Self { self }
    }
    var sheet: Sheet? {
        didSet { if oldValue == nil, sheet != nil { wasWriting = isWriting } }
    }
    /// Whether to go back to the keyboard when the sheet is closed.
    @ObservationIgnored var wasWriting = false
    /// Something that could not be added, and why.
    var problem: String?
    /// Counts up at every change to the post, for a sheet over it to follow.
    var changes = 0
    /// How many times over photos are being read in, which takes a while
    /// for ones that are not on the device.
    var adding = 0
}

/// The page: one text view holding the title and the body, with photos,
/// widgets and rules laid over the characters that stand for them.
///
/// It is TextKit 1 on purpose. Each object's view belongs to this controller
/// and lives as long as the object, so a widget keeps running and a photo
/// keeps its picture while the text around it moves; TextKit 2's attachment
/// views are made again whenever their line is laid out.
final class EditorController: UIViewController {
    let library: Library
    let id: UUID
    let widgets: WidgetHost
    let state = EditorState()
    let text: EditorText
    let page: EditorTextView

    private let layout = PageLayout()
    private var attachments: [UUID: ObjectAttachment] = [:]
    private var views: [UUID: BlockView] = [:]
    private let titleHint = UILabel()
    private let bodyHint = UILabel()
    private let dropLine = UIView()
    private var bar: UIHostingController<EditorBar>!
    private var barBottom: NSLayoutConstraint!
    /// Our own hand is on the text, so what the text view says is no news.
    private var isApplying = false
    /// The text view is about to change the text itself.
    private var isTyping = false
    private var columnWidth: CGFloat = 0
    private var drag: Drag?

    init(library: Library, id: UUID, widgets: WidgetHost) {
        self.library = library
        self.id = id
        self.widgets = widgets
        let storage = NSTextStorage()
        let container = NSTextContainer(size: CGSize(width: 300, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        container.widthTracksTextView = true
        storage.addLayoutManager(layout)
        layout.addTextContainer(container)
        layout.usesFontLeading = false
        page = EditorTextView(frame: .zero, textContainer: container)
        text = EditorText(storage: storage)
        super.init(nibName: nil, bundle: nil)
        layout.text = text
        text.decorate = { [weak self] _, range in self?.decorate(range) }
        text.load(library.records[id]?.document ?? PostDocument())
        text.changed = { [weak self] in self?.textChanged() }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    // MARK: Setting up

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Look.paper
        page.controller = self
        page.delegate = self
        page.backgroundColor = .clear
        page.alwaysBounceVertical = true
        page.keyboardDismissMode = .interactive
        page.contentInsetAdjustmentBehavior = .always
        page.allowsEditingTextAttributes = false
        page.adjustsFontForContentSizeCategory = false
        page.linkTextAttributes = [:]
        page.tintColor = Look.accent
        // The site curls quotes and lengthens dashes itself.
        page.smartQuotesType = .no
        page.smartDashesType = .no
        page.smartInsertDeleteType = .no
        page.accessibilityIdentifier = "page"
        page.accessibilityLabel = "Post"
        page.supportsAdaptiveImageGlyph = false
        // Holding a photo down carries the photo, not the text it stands in.
        page.textDragInteraction?.isEnabled = false
        page.frame = view.bounds
        page.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(page)

        for (hint, words) in [(titleHint, "Title"), (bodyHint, "Start writing")] {
            hint.text = words
            hint.textColor = Look.faded.withAlphaComponent(0.55)
            hint.isAccessibilityElement = false
            page.addSubview(hint)
        }
        dropLine.backgroundColor = Look.accent
        dropLine.layer.cornerRadius = 1.5
        dropLine.isHidden = true
        page.addSubview(dropLine)

        bar = UIHostingController(rootView: EditorBar(state: state, act: { [weak self] in self?.act($0) }))
        bar.view.backgroundColor = .clear
        bar.sizingOptions = .intrinsicContentSize
        addChild(bar)
        bar.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(bar.view)
        bar.didMove(toParent: self)
        barBottom = bar.view.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor)
        NSLayoutConstraint.activate([
            bar.view.leadingAnchor.constraint(equalTo: view.leadingAnchor), bar.view.trailingAnchor.constraint(equalTo: view.trailingAnchor), barBottom,
        ])
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self]) { (self: EditorController, _) in self.restyle() }
        settle()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // A new post is for writing in.
        if text.document.isEmpty { page.becomeFirstResponder() }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let side = max(22, (view.bounds.width - view.safeAreaInsets.left - view.safeAreaInsets.right - Look.widestColumn) / 2)
        let insets = UIEdgeInsets(top: 10, left: side, bottom: 60, right: side)
        if page.textContainerInset != insets { page.textContainerInset = insets }
        // The text ends above the bar and the keyboard, and scrolls under
        // them.
        let covered = state.isWriting ? max(0, view.bounds.maxY - bar.view.frame.minY - view.safeAreaInsets.bottom) : 0
        if abs(page.contentInset.bottom - covered) > 0.5 {
            // The keyboard comes up over what is being written, or grows over
            // it. Someone who has scrolled away from there is left alone.
            let photo = views.values.lazy.compactMap { $0 as? MediaBlockView }.first { $0.isEditingCaption }
            let isFollowed = !page.isDragging && (page.contentInset.bottom == 0 || page.isSeen(photo?.captionPlace ?? page.caretPlace))
            page.contentInset.bottom = covered
            page.verticalScrollIndicatorInsets.bottom = covered
            if isFollowed {
                if let photo { photo.revealCaption() } else if page.isFirstResponder { page.scrollRangeToVisible(text.selection) }
            }
        }
        let width = view.bounds.width - view.safeAreaInsets.left - view.safeAreaInsets.right - side * 2
        if width != columnWidth, width > 0 {
            columnWidth = width
            for id in views.keys { measure(id) }
            page.setNeedsLayout()
        }
    }

    /// The text size changed: every font is made again.
    private func restyle() {
        Look.fonts = Look.Fonts()
        text.storage.beginEditing()
        decorate(NSRange(location: 0, length: text.storage.length))
        text.storage.endEditing()
        for id in views.keys { views[id]?.refresh(); measure(id) }
        settle()
    }

    /// Another version of the post has come from the site.
    func reload() {
        guard let document = library.records[id]?.document, document != text.document else { return }
        edit { text.load(document) }
        page.setContentOffset(CGPoint(x: 0, y: -page.adjustedContentInset.top), animated: false)
    }

    // MARK: How it looks

    private func decorate(_ range: NSRange) {
        guard text.storage.length > 0 else { return }
        // Spacing depends on what is above and below.
        var whole = text.paragraph(at: range.location).union(text.paragraph(at: max(range.upperBound - 1, range.location)))
        if whole.location > 0 { whole = whole.union(text.paragraph(at: whole.location - 1)) }
        if whole.upperBound < text.storage.length { whole = whole.union(text.paragraph(at: whole.upperBound)) }
        for at in [whole.location, whole.upperBound - 1] { if let code = text.codeBlock(at: at) { whole = whole.union(code) } }

        text.eachParagraph(in: whole) { range, mark in
            let style = Look.paragraphStyle(text, range, mark)
            text.storage.enumerateAttributes(in: range) { have, run, _ in
                var want = Look.attributes(mark, EditorText.style(have), isLink: have[.address] != nil)
                want[.paragraphStyle] = style
                for key in [NSAttributedString.Key.block, .inlineStyle, .address] { want[key] = have[key] }
                if let object = mark.object, (text.storage.string as NSString).character(at: run.location) == 0xFFFC {
                    want[.attachment] = attachment(object)
                }
                text.storage.setAttributes(want, range: run)
            }
        }
    }

    private func attachment(_ id: UUID) -> ObjectAttachment {
        if let have = attachments[id] { return have }
        let new = ObjectAttachment(id: id)
        attachments[id] = new
        if let view = makeView(id) {
            views[id] = view
            new.height = columnWidth > 0 ? view.height(for: columnWidth) : 200
        }
        return new
    }

    private func makeView(_ id: UUID) -> BlockView? {
        switch text.objects[id] {
        case .media, .gallery: MediaBlockView(id, self)
        case .widget: WidgetBlockView(id, self)
        case .divider: RuleBlockView(id, self, isSummary: false)
        case .summaryBreak: RuleBlockView(id, self, isSummary: true)
        case nil: nil
        }
    }

    /// Gives an object the room its view needs.
    func measure(_ id: UUID) {
        guard columnWidth > 0, let view = views[id], let attachment = attachments[id] else { return }
        let height = view.height(for: columnWidth).rounded(.up)
        guard abs(height - attachment.height) > 0.5 else { return }
        attachment.height = height
        guard let at = text.location(of: id) else { return }
        page.textStorage.edited(.editedAttributes, range: NSRange(location: at, length: 1), changeInLength: 0)
        page.setNeedsLayout()
    }

    /// Puts each object's view over its place, and takes away the views of
    /// ones no longer in the text. They are kept, for undo.
    func place() {
        guard columnWidth > 0 else { return }
        let inset = page.textContainerInset
        var seen: Set<UUID> = []
        text.eachParagraph { range, mark in
            guard let id = mark.object, let view = views[id], let attachment = attachments[id] else { return }
            seen.insert(id)
            let line = layout.lineFragmentRect(forGlyphAt: layout.glyphIndexForCharacter(at: range.location), effectiveRange: nil)
            let frame = CGRect(x: inset.left, y: inset.top + line.minY, width: columnWidth, height: attachment.height)
            if view.superview == nil { page.addSubview(view) }
            if drag?.id != id, view.frame != frame { view.frame = frame }
            view.isSelected = text.selection.length > 0 && NSLocationInRange(range.location, text.selection)
            view.isNear = frame.intersects(page.bounds.insetBy(dx: 0, dy: -page.bounds.height))
        }
        for (id, view) in views where !seen.contains(id) {
            view.isNear = false
            view.removeFromSuperview()
        }
        placeHints()
        placeLanguages()
    }

    private func placeHints() {
        let title = text.paragraph(at: 0)
        titleHint.isHidden = title.length > 1 || page.markedTextRange != nil
        titleHint.font = Look.fonts.title
        let isBare = title.length > 1 && text.storage.length == title.length + 1 && text.mark(at: text.end) == .body && page.markedTextRange == nil
        bodyHint.isHidden = !isBare
        bodyHint.font = Look.fonts.body
        for (hint, location) in [(titleHint, 0), (bodyHint, text.end)] where !hint.isHidden {
            let line = layout.lineFragmentUsedRect(forGlyphAt: layout.glyphIndexForCharacter(at: location), effectiveRange: nil)
            hint.sizeToFit()
            hint.frame.origin = CGPoint(x: page.textContainerInset.left, y: page.textContainerInset.top + line.minY)
        }
    }

    // MARK: Code's language, on the block itself

    private var languages: [UIButton] = []

    private func placeLanguages() {
        var used = 0
        var last: UUID?
        text.eachParagraph { range, mark in
            guard case .code(let group, let language) = mark.kind else { last = nil; return }
            defer { last = group }
            guard group != last else { return }
            if used == languages.count {
                let button = UIButton(configuration: .plain())
                button.showsMenuAsPrimaryAction = true
                button.configuration?.contentInsets = .init(top: 6, leading: 10, bottom: 6, trailing: 10)
                button.configuration?.baseForegroundColor = Look.faded
                languages.append(button)
                page.addSubview(button)
            }
            let button = languages[used]
            used += 1
            let name = Languages.name(language)
            if button.configuration?.title != name || button.tag != range.location {
                button.configuration?.attributedTitle = AttributedString(name, attributes: AttributeContainer([.font: Look.fonts.small]))
                button.tag = range.location
                button.accessibilityLabel = "Code language, \(name)"
                button.menu = UIMenu(title: "Language", children: Languages.all.map { value, name in
                    UIAction(title: name, state: value == language ? .on : .off) { [weak self] _ in self?.edit { self?.text.setLanguage(value, ofCodeAt: button.tag) } }
                })
            }
            let block = layout.frame(of: range)
            button.sizeToFit()
            button.frame.origin = CGPoint(x: page.textContainerInset.left + columnWidth - button.frame.width, y: page.textContainerInset.top + block.minY - Look.codeHead + 4)
            button.isHidden = false
        }
        for button in languages[used...] { button.isHidden = true }
    }

    // MARK: Changing it

    /// Does something to the text and shows what came of it.
    func edit(_ change: () -> Void) {
        page.inputDelegate?.textWillChange(page)
        isApplying = true
        page.textStorage.beginEditing()
        change()
        page.textStorage.endEditing()
        page.selectedRange = text.selection
        isApplying = false
        page.inputDelegate?.textDidChange(page)
        settle()
        page.scrollRangeToVisible(text.selection)
        page.setNeedsLayout()
    }

    private func textChanged() {
        let document = text.document
        library.edit(id) { $0.document = document }
        for (id, view) in views where text.objects[id] != nil { view.refresh() }
        state.changes += 1
    }

    /// What is typed next looks as it should, and the bar shows it.
    fileprivate func settle() {
        let mark = text.mark(at: text.selection.location)
        var attributes = text.typingAttributes
        attributes.merge(Look.attributes(mark, text.typingStyle, isLink: text.typingAddress != nil)) { $1 }
        attributes[.paragraphStyle] = Look.paragraphStyle(text, text.paragraph(at: text.selection.location), mark)
        page.typingAttributes = attributes

        // A selection from the title on into the body can be formatted, all
        // but the title.
        state.kind = mark == .title && text.selection.upperBound >= text.paragraph(at: 0).upperBound ? BlockMark.body.kind : mark.kind
        state.style = text.selectedStyle
        state.hasSelection = text.selection.length > 0
        state.isInLink = text.link(at: text.selection.location) != nil
        state.canIndent = text.canIndent(by: 1)
        state.canOutdent = text.canIndent(by: -1)
        state.canUndo = text.canUndo
        state.canRedo = text.canRedo

        // Code is not prose: nothing is corrected or capitalised in it. A
        // keyboard whose space bar is held is not changed under the finger.
        let isCode = mark.isCode || text.typingStyle.contains(.code)
        if !page.isHeld, (page.autocorrectionType == .no) != isCode {
            page.autocorrectionType = isCode ? .no : .default
            page.autocapitalizationType = isCode ? .none : .sentences
            page.spellCheckingType = isCode ? .no : .default
            if page.isFirstResponder, page.markedTextRange == nil { page.reloadInputViews() }
        }
    }

    enum Action {
        case style(InlineStyle), kind(ParagraphKind), code, leaveCode, language(String), indent(Int), undo, redo, link, media, widget, insert(EditorObject), hideKeyboard
    }

    func act(_ action: Action) {
        switch action {
        case .style(let style): edit { text.toggle(style) }
        case .kind(let kind): edit { kind == .body ? text.set(.body) : text.toggle(kind) }
        case .code: edit { text.toggleCode() }
        case .leaveCode: edit { text.leaveCode() }
        case .language(let name): edit { text.setLanguage(name, ofCodeAt: text.selection.location) }
        case .indent(let step): edit { text.indent(by: step) }
        case .undo: edit { text.undo() }
        case .redo: edit { text.redo() }
        case .insert(let object): edit { text.insert(object) }
        case .media: state.sheet = .media(.caret)
        case .widget: state.sheet = .widgets
        case .hideKeyboard: view.endEditing(true)
        case .link:
            let have = text.link(at: text.selection.location)
            let range = text.selection.length > 0 ? text.selection : have?.range ?? text.selection
            // Words over several lines keep their lines, so are not offered
            // to be changed.
            let words = (text.storage.string as NSString).substring(with: range)
            state.sheet = .link(address: have?.address ?? "", words: words.contains("\n") ? nil : words)
        }
        if case .hideKeyboard = action { return }
        if state.sheet == nil, !page.isFirstResponder { page.becomeFirstResponder() }
    }

    // MARK: Photos and videos

    /// Puts what was picked or pasted where it was asked for, in order: at
    /// the caret, several photos are a gallery.
    func add(_ intakes: [MediaIntake], to place: EditorState.Place = .caret) {
        var added: [MediaBlock] = []
        for intake in intakes {
            do {
                let asset = try library.add(intake, to: id)
                added.append(MediaBlock(kind: asset.kind, asset: asset.id))
            } catch { state.problem = error.localizedDescription }
        }
        guard let first = added.first else { return }
        switch place {
        case .replacing(let object, let n) where items(of: object).indices.contains(n):
            var items = items(of: object)
            (items[n].kind, items[n].asset, items[n].path) = (first.kind, first.asset, nil)
            setItems(items, of: object)
        case .after(let object) where !items(of: object).isEmpty:
            let had = items(of: object)
            setItems(had + added, of: object)
            (views[object] as? MediaBlockView)?.show(had.count)
        // What they were for may be gone by the time they are read.
        default: edit { text.insert(added) }
        }
    }

    /// The photos of an object in the text, or none.
    func items(of object: UUID) -> [MediaBlock] { text.location(of: object) == nil ? [] : text.objects[object]?.items ?? [] }

    /// Changes an object's photos, leaving the caret and the page where they
    /// are unless none are left and it goes.
    func setItems(_ items: [MediaBlock], of object: UUID, change: EditorText.Change = .command) {
        if items.isEmpty { return edit { text.setItems(items, of: object, change: change) } }
        text.setItems(items, of: object, change: change)
        settle()
    }

    func asset(of media: MediaBlock) -> MediaAsset? { media.asset.flatMap { library.records[id]?.assets[$0] } }

    /// Width over height, once it is known: a file here says its own, and
    /// one only the site has is known when it has been seen.
    func shape(of media: MediaBlock) -> CGFloat? { asset(of: media).map { CGFloat($0.aspectRatio) } ?? media.path.flatMap { shapes[$0] } }
    private var shapes: [String: CGFloat] = [:]

    /// The picture, from the file here or the site's small copy.
    func picture(of media: MediaBlock, pixels: Int) async -> UIImage? {
        if let asset = asset(of: media), let image = await MediaIntake.picture(of: library.store.url(of: asset, in: id), kind: asset.kind, pixels: pixels) { return UIImage(cgImage: image) }
        guard var path = library.records[id]?.path(media) else { return nil }
        if media.kind == .video { path = path.replacing(/\.\w+$/, with: ".jpg") }
        guard let url = URL(string: MediaPath.thumbnail(path, width: min(pixels, 1280)), relativeTo: library.site), let (data, _) = try? await URLSession(configuration: .site).data(from: url), let image = UIImage(data: data) else { return nil }
        if let path = media.path, image.size.height > 0 { shapes[path] = image.size.width / image.size.height }
        return image
    }

    /// Back to writing, where it was left.
    func sheetClosed() {
        if state.wasWriting { page.becomeFirstResponder() }
    }

    /// Another widget is being tried, or none.
    func stoppedTrying(_ id: UUID) { (views[id] as? WidgetBlockView)?.showTrying() }

    /// The post's photos and videos changed state: uploaded, converted.
    func refreshMedia() {
        for (id, view) in views where view is MediaBlockView {
            view.refresh()
            measure(id)
        }
    }

    // MARK: Moving an object by hand

    private struct Drag {
        let id: UUID
        let grip: CGFloat
        var gap: Int?
        var scroll: CADisplayLink?
    }

    func dragged(_ gesture: UILongPressGestureRecognizer, _ view: BlockView) {
        let point = gesture.location(in: page)
        switch gesture.state {
        case .began:
            drag = Drag(id: view.id, grip: point.y - view.frame.minY)
            page.bringSubviewToFront(view)
            page.bringSubviewToFront(dropLine)
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            let link = CADisplayLink(target: self, selector: #selector(scrollWhileDragging))
            link.add(to: .main, forMode: .common)
            drag?.scroll = link
            UIView.animate(withDuration: 0.2) { view.transform = CGAffineTransform(scaleX: 0.97, y: 0.97); view.alpha = 0.75 }
        case .changed:
            guard let drag else { return }
            view.center.y = point.y - drag.grip + view.bounds.height / 2
            showGap(near: point.y)
        default:
            guard let drag else { return }
            drag.scroll?.invalidate()
            self.drag = nil
            dropLine.isHidden = true
            if gesture.state == .ended, let gap = drag.gap {
                edit { text.move(drag.id, to: gap) }
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
            UIView.animate(withDuration: 0.25) {
                view.transform = .identity
                view.alpha = 1
                self.place()
            }
        }
    }

    @objc private func scrollWhileDragging() {
        guard let drag, let view = views[drag.id] else { return }
        let top = page.bounds.minY + page.adjustedContentInset.top, bottom = page.bounds.maxY - page.adjustedContentInset.bottom
        let finger = view.frame.minY + drag.grip
        let step: CGFloat = finger < top + 60 ? -6 : finger > bottom - 60 ? 6 : 0
        let furthest = max(page.contentSize.height + page.adjustedContentInset.bottom - page.bounds.height, -page.adjustedContentInset.top)
        let y = min(max(page.contentOffset.y + step, -page.adjustedContentInset.top), furthest)
        guard step != 0, y != page.contentOffset.y else { return }
        page.contentOffset.y = y
        view.center.y += step
        showGap(near: finger + step)
    }

    private func showGap(near y: CGFloat) {
        let nearest = text.gaps.map { ($0, top(ofGap: $0)) }.min { abs($0.1 - y) < abs($1.1 - y) }
        guard let nearest else { return }
        if drag?.gap != nil, drag?.gap != nearest.0 { UISelectionFeedbackGenerator().selectionChanged() }
        drag?.gap = nearest.0
        dropLine.isHidden = false
        dropLine.frame = CGRect(x: page.textContainerInset.left, y: nearest.1 - 6, width: columnWidth, height: 3)
    }

    private func top(ofGap location: Int) -> CGFloat {
        let inset = page.textContainerInset.top
        guard location < text.storage.length else { return inset + layout.usedRect(for: page.textContainer).maxY }
        let range = text.paragraph(at: location)
        return inset + (text.mark(at: location).isCode ? layout.frame(of: range).minY - Look.codeHead : layout.frame(of: range).minY)
    }
}

// MARK: - The text view's own doings

extension EditorController: UITextViewDelegate {
    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText string: String) -> Bool {
        page.letGo()
        guard page.markedTextRange == nil else { return true }
        var done = false
        page.textStorage.beginEditing()
        isApplying = true
        done = text.type(string, replacing: range)
        isApplying = false
        page.textStorage.endEditing()
        if done { edit {} } else { isTyping = true }
        return !done
    }

    func textViewDidChange(_ textView: UITextView) {
        isTyping = false
        guard page.markedTextRange == nil else { return place() }
        isApplying = true
        page.textStorage.beginEditing()
        text.typed(selection: page.selectedRange)
        page.textStorage.endEditing()
        if page.selectedRange != text.selection { page.selectedRange = text.selection }
        isApplying = false
        settle()
        page.setNeedsLayout()
        page.scrollRangeToVisible(text.selection)
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
        guard !isApplying, !isTyping, page.markedTextRange == nil else { return }
        let fixed = text.select(page.selectedRange)
        if fixed != page.selectedRange {
            isApplying = true
            page.selectedRange = fixed
            isApplying = false
        }
        settle()
        page.setNeedsLayout()
    }

    func textViewDidBeginEditing(_ textView: UITextView) { writing(true) }
    func textViewDidEndEditing(_ textView: UITextView) { writing(false) }

    func writing(_ isWriting: Bool, inCaption: Bool = false) {
        // Moving between the text and a caption is not stopping.
        DispatchQueue.main.async { [self] in
            let caption = views.values.contains { ($0 as? MediaBlockView)?.isEditingCaption == true }
            state.isInCaption = caption
            state.isWriting = page.isFirstResponder || caption
            view.setNeedsLayout()
        }
    }

    func textView(_ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
        guard text.mark(at: range.location).text != nil, range.length > 0 else { return nil }
        func action(_ title: String, _ symbol: String, _ action: Action) -> UIAction {
            UIAction(title: title, image: UIImage(systemName: symbol)) { [weak self] _ in self?.act(action) }
        }
        let format = UIMenu(title: "Format", image: UIImage(systemName: "bold.italic.underline"), children: [
            action("Bold", "bold", .style(.bold)), action("Italic", "italic", .style(.italic)), action("Code", "chevron.left.forwardslash.chevron.right", .style(.code)), action("Link", "link", .link),
        ])
        return UIMenu(children: suggestedActions.filter { ($0 as? UIMenu)?.identifier != .format } + [format])
    }

    /// The system knows an attachment as a picture to copy or save, which
    /// these are not to it: each has a menu of its own.
    func textView(_ textView: UITextView, menuConfigurationFor textItem: UITextItem, defaultMenu: UIMenu) -> UITextItem.MenuConfiguration? { nil }
    func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction) -> UIAction? { nil }

    func scrollViewDidScroll(_ scrollView: UIScrollView) { page.setNeedsLayout() }
}

/// The text view, with this app's undo, clipboard, caret and keys.
final class EditorTextView: UITextView {
    weak var controller: EditorController?
    private let undoing = PageUndo()

    override var undoManager: UndoManager? {
        undoing.controller = controller
        return undoing
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        controller?.place()
    }

    /// Over a photo or a widget, touches are its own: the text's long press,
    /// taps and loupe stay out of it. Scrolling does not.
    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        if gesture !== panGestureRecognizer, gesture.view === self {
            var view = hitTest(gesture.location(in: self), with: nil)
            while let v = view, v !== self {
                if v is BlockView { return false }
                view = v.superview
            }
        }
        return super.gestureRecognizerShouldBegin(gesture)
    }

    /// Brings the caret into the room between the buttons and the bar, and
    /// moves nothing when it is there already. The text view's own way counts
    /// the space under the text and scrolls too soon.
    override func scrollRangeToVisible(_ range: NSRange) {
        guard let position = position(from: beginningOfDocument, offset: range.upperBound) else { return }
        layoutIfNeeded()
        reveal(caretRect(for: position))
    }

    /// The text view asks for this itself when typing, with room added that
    /// is not needed.
    override func scrollRectToVisible(_ rect: CGRect, animated: Bool) {
        guard isFirstResponder else { return }
        // Selecting with the space bar held moves one end or the other.
        if isHeld, selectedRange.length > 0 { reveal(rect) } else { scrollRangeToVisible(selectedRange) }
    }

    func reveal(_ rect: CGRect) {
        guard !rect.isNull, !rect.isInfinite else { return }
        if isHeld {
            wanted = rect
            follow()
        } else if rect.maxY + 14 > seen.upperBound { scroll(by: rect.maxY + 14 - seen.upperBound) } else if rect.minY - 8 < seen.lowerBound { scroll(by: rect.minY - 8 - seen.lowerBound) }
    }

    /// What can be seen of the page, between the buttons and the bar.
    private var seen: ClosedRange<CGFloat> {
        let top = bounds.minY + adjustedContentInset.top
        return top...max(bounds.maxY - adjustedContentInset.bottom, top)
    }

    func isSeen(_ rect: CGRect) -> Bool { rect.maxY > seen.lowerBound && rect.minY < seen.upperBound }
    var caretPlace: CGRect { selectedTextRange.map { caretRect(for: $0.end) } ?? .null }

    /// Scrolls as far as there is page, and says how far it has got.
    @discardableResult private func scroll(by step: CGFloat, animated: Bool = false) -> CGFloat {
        let furthest = max(contentSize.height + adjustedContentInset.bottom - bounds.height, -adjustedContentInset.top)
        let y = min(max(contentOffset.y + step, -adjustedContentInset.top), furthest)
        let before = contentOffset.y
        if abs(y - before) > (isHeld ? 0.1 : 0.5) { super.setContentOffset(CGPoint(x: contentOffset.x, y: y), animated: animated) }
        return contentOffset.y - before
    }

    // MARK: The space bar held to move the caret

    private var hold: CursorHold?
    /// The caret as it was last asked to be seen.
    private var wanted = CGRect.null
    private var following: CADisplayLink?
    var isHeld: Bool { hold != nil }

    override func beginFloatingCursor(at point: CGPoint) {
        wanted = caretPlace
        hold = CursorHold(at: point, offset: contentOffset.y)
        // Where the page will be once a caret that was out of sight is not.
        hold = CursorHold(at: point, offset: contentOffset.y + hidden(wanted))
        super.beginFloatingCursor(at: point)
    }

    override func updateFloatingCursor(at point: CGPoint) {
        hold?.move(to: point)
        super.updateFloatingCursor(at: hold?.target ?? point)
        follow()
    }

    override func endFloatingCursor() {
        super.endFloatingCursor()
        letGo()
    }

    /// The hold is over, however it ended.
    func letGo() {
        guard isHeld else { return }
        let rest = hidden(wanted)
        following?.invalidate()
        following = nil
        hold = nil
        scroll(by: rest, animated: true)
        controller?.settle()
    }

    /// How far a caret is from being seen whole.
    private func hidden(_ caret: CGRect) -> CGFloat {
        guard let hold, !caret.isNull else { return 0 }
        return hold.nudge(caret: caret.minY, caret.maxY, top: seen.lowerBound, bottom: seen.upperBound)
    }

    override func resignFirstResponder() -> Bool {
        letGo()
        return super.resignFirstResponder()
    }

    /// How fast the page goes by, with the finger well past an edge.
    private var speed: CGFloat {
        guard let hold, selectedRange.length == 0 else { return 0 }
        return hold.speed(top: adjustedContentInset.top, bottom: bounds.height - adjustedContentInset.bottom)
    }

    /// Scrolls from now on, if there is reason to. It is done a frame at a
    /// time and not as the system's animation, which is begun again every
    /// time the caret is asked to be seen and so gets nowhere.
    private func follow() {
        guard following == nil, speed != 0 || hidden(wanted) != 0 else { return }
        following = CADisplayLink(target: self, selector: #selector(followOn))
        following?.add(to: .main, forMode: .common)
    }

    @objc private func followOn(_ link: CADisplayLink) {
        let time = link.targetTimestamp - link.timestamp, speed = speed, rest = hidden(wanted)
        // On at a pace, or the rest of the way to the caret, slowing down.
        let step = speed != 0 ? speed * time : abs(rest) < 1 ? rest : rest * min(time * 14, 1) + (rest > 0 ? 0.3 : -0.3)
        let moved = scroll(by: step)
        guard moved != 0 else {
            following?.invalidate()
            following = nil
            return
        }
        guard speed != 0 else { return }
        // The caret goes along with the page.
        hold?.carry(moved)
        guard let target = hold?.target else { return }
        super.updateFloatingCursor(at: target)
        if let place = closestPosition(to: target), let caret = selectedTextRange, compare(place, to: caret.start) != .orderedSame {
            selectedTextRange = textRange(from: place, to: place)
        }
    }

    /// While the space bar is held the system scrolls by itself, faster and
    /// faster, from as soon as the caret is near an edge, and at the next
    /// touch takes the caret and the page back to where they began. It asks
    /// here, and is not heard: `followOn` does it instead.
    override func setContentOffset(_ offset: CGPoint, animated: Bool) {
        if !isHeld { super.setContentOffset(offset, animated: animated) }
    }

    /// Where the finger is once what has been scrolled is counted, which the
    /// system does not do; and while the page goes by, on a line that can be
    /// seen whole.
    override func closestPosition(to point: CGPoint) -> UITextPosition? {
        guard let hold else { return super.closestPosition(to: point) }
        var at = hold.target
        guard speed != 0 else { return super.closestPosition(to: at) }
        at.y = min(max(at.y, seen.lowerBound), seen.upperBound)
        guard let place = super.closestPosition(to: at) else { return nil }
        // Half under the edge: the line before it, or after it at the top.
        let caret = caretRect(for: place), rest = hidden(caret)
        guard rest != 0 else { return place }
        at.y = rest > 0 ? caret.minY - 3 : caret.maxY + min(caret.height, 60) * 0.8
        return super.closestPosition(to: at)
    }

    /// As tall as the letters beside it, not as the line and the room under
    /// it, or as a photo.
    override func caretRect(for position: UITextPosition) -> CGRect {
        var rect = super.caretRect(for: position)
        guard let controller, textStorage.length > 0 else { return rect }
        let at = min(offset(from: beginningOfDocument, to: position), controller.text.end)
        let mark = controller.text.mark(at: at)
        if mark.object != nil {
            let isAfter = at > controller.text.paragraph(at: at).location
            rect.origin.x = isAfter ? textContainerInset.left + textContainer.size.width - 1 : textContainerInset.left - 5
            return rect
        }
        let font = textStorage.attribute(.font, at: at, effectiveRange: nil) as? UIFont ?? Look.fonts.body
        let glyph = layoutManager.glyphIndexForCharacter(at: at)
        let line = layoutManager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
        let baseline = textContainerInset.top + line.minY + layoutManager.location(forGlyphAt: glyph).y
        // Only for the line the caret is on: at a wrap it may be shown at the
        // end of the one before.
        if abs(rect.midY - (baseline - font.capHeight / 2)) < line.height {
            rect.origin.y = baseline - font.ascender
            rect.size.height = font.ascender - font.descender + 1
        }
        return rect
    }

    override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        if markedTextRange == nil { controller?.text.willCompose() }
        super.setMarkedText(markedText, selectedRange: selectedRange)
    }

    // MARK: Clipboard

    static let blocks = UTType(exportedAs: "co.schier.blocks").identifier

    struct Clip: Codable {
        var post: UUID
        var blocks: [Block]
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)) {
            let board = UIPasteboard.general
            return board.hasStrings || board.hasImages || board.contains(pasteboardTypes: [Self.blocks, UTType.movie.identifier, UTType.image.identifier])
        }
        // Bold and italic are this app's to do, not the text view's.
        if action == #selector(toggleBoldface(_:)) || action == #selector(toggleItalics(_:)) { return true }
        return super.canPerformAction(action, withSender: sender)
    }

    override func copy(_ sender: Any?) {
        guard let controller else { return }
        let blocks = controller.text.copied()
        guard !blocks.isEmpty, let record = controller.library.records[controller.id] else { return }
        // Text for anywhere, Markdown at that, and everything for here.
        let words: String = if blocks.count == 1, case .paragraph(let p) = blocks[0] { p.text } else { MarkdownWriter(path: record.path).write(blocks) }
        var item: [String: Any] = [UTType.utf8PlainText.identifier: words]
        if let data = try? JSONEncoder().encode(Clip(post: controller.id, blocks: blocks)) { item[Self.blocks] = data }
        UIPasteboard.general.setItems([item])
    }

    override func cut(_ sender: Any?) {
        copy(sender)
        controller?.edit { controller?.text.deleteSelection() }
    }

    override func paste(_ sender: Any?) {
        guard let controller else { return }
        let board = UIPasteboard.general
        if let data = board.data(forPasteboardType: Self.blocks), let clip = try? JSONDecoder().decode(Clip.self, from: data) {
            return controller.paste(clip)
        }
        let media = board.itemProviders.filter { $0.hasItemConformingToTypeIdentifier(UTType.movie.identifier) || $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }
        // A picture copied from a page comes with its address as text; one
        // copied with words around it is words.
        if !media.isEmpty, media.count == board.numberOfItems || !board.hasStrings {
            return controller.take(media)
        }
        if let blocks = RichPaste.blocks(from: board) {
            return controller.edit { controller.text.paste(blocks) }
        }
        if let string = board.string { controller.edit { controller.text.paste(text: string) } }
    }

    // MARK: Keys

    override func toggleBoldface(_ sender: Any?) { controller?.act(.style(.bold)) }
    override func toggleItalics(_ sender: Any?) { controller?.act(.style(.italic)) }
    override func toggleUnderline(_ sender: Any?) {}

    override var keyCommands: [UIKeyCommand]? {
        func key(_ title: String, _ input: String, _ modifiers: UIKeyModifierFlags, _ action: Selector) -> UIKeyCommand {
            let command = UIKeyCommand(title: title, action: action, input: input, modifierFlags: modifiers)
            command.wantsPriorityOverSystemBehavior = true
            return command
        }
        return (super.keyCommands ?? []) + [
            key("Indent", "\t", [], #selector(tab)), key("Outdent", "\t", .shift, #selector(backTab)),
            key("Link", "k", .command, #selector(link)), key("Heading", "1", [.command, .alternate], #selector(heading)), key("Subheading", "2", [.command, .alternate], #selector(subheading)),
            key("Body", "0", [.command, .alternate], #selector(plain)), key("Bulleted List", "8", [.command, .shift], #selector(bullets)), key("Numbered List", "7", [.command, .shift], #selector(numbers)),
            key("Quote", "9", [.command, .shift], #selector(quote)), key("Code", "c", [.command, .alternate], #selector(code)),
        ]
    }

    @objc private func tab() {
        guard let controller else { return }
        if controller.text.canIndent(by: 1) { controller.act(.indent(1)) }
        // From the title, down to the body.
        else if controller.text.mark(at: controller.text.selection.location) == .title { insertText("\n") }
    }
    @objc private func backTab() { controller?.act(.indent(-1)) }
    @objc private func link() { controller?.act(.link) }
    @objc private func heading() { controller?.act(.kind(.heading)) }
    @objc private func subheading() { controller?.act(.kind(.subheading)) }
    @objc private func plain() { controller?.act(.kind(.body)) }
    @objc private func bullets() { controller?.act(.kind(.bullet(level: 0))) }
    @objc private func numbers() { controller?.act(.kind(.numbered(level: 0))) }
    @objc private func quote() { controller?.act(.kind(.quote)) }
    @objc private func code() { controller?.act(.code) }
}

/// Undo as the system knows it (a shake, three fingers, ⌘Z), done by the
/// document. What the text view would keep of its own is not wanted: it
/// knows nothing of what the characters mean.
final class PageUndo: UndoManager {
    weak var controller: EditorController?

    override init() {
        super.init()
        disableUndoRegistration()
    }

    override var canUndo: Bool { controller?.text.canUndo ?? false }
    override var canRedo: Bool { controller?.text.canRedo ?? false }
    override func undo() { controller?.act(.undo) }
    override func redo() { controller?.act(.redo) }
}

extension EditorController {
    /// Pastes blocks copied here. From another post, its photos come too.
    func paste(_ clip: EditorTextView.Clip) {
        var blocks = clip.blocks
        if clip.post != id {
            let from = library.records[clip.post]
            blocks = blocks.compactMap { block in
                guard !block.items.isEmpty else { return block }
                return block.with(block.items.compactMap { media in
                    var m = media
                    guard let asset = m.asset.flatMap({ from?.assets[$0] }) else { return m }
                    if let path = asset.path { m.path = path }
                    let new = MediaAsset(kind: asset.kind, file: "\(UUID().uuidString).\((asset.file as NSString).pathExtension)", contentType: asset.contentType, width: asset.width, height: asset.height)
                    m.asset = try? library.add(MediaIntake(file: library.store.url(of: asset, in: clip.post), asset: new, path: asset.path, video: asset.video), to: id).id
                    return m.asset == nil && m.path == nil ? nil : m
                })
            }
        }
        edit { text.paste(blocks) }
    }

    /// Takes photos and videos from the clipboard or the picker.
    func take(_ providers: [NSItemProvider], to place: EditorState.Place = .caret) {
        Task {
            state.adding += 1
            defer { state.adding -= 1 }
            var intakes: [MediaIntake] = []
            for provider in providers {
                do { intakes.append(try await provider.intake()) } catch { state.problem = error.localizedDescription }
            }
            if !intakes.isEmpty { add(intakes, to: place) }
        }
    }
}

extension NSItemProvider {
    /// Its photo or video, as a file of this app's.
    func intake() async throws -> MediaIntake {
        let types = registeredTypeIdentifiers.compactMap { UTType($0) }
        guard let type = types.first(where: { $0.conforms(to: .movie) }) ?? types.first(where: { $0.conforms(to: .image) && $0 != .image }) ?? types.first(where: { $0.conforms(to: .image) }) else {
            throw MediaIntake.Refusal("That is not a photo or a video.")
        }
        let copy: URL = try await withCheckedThrowingContinuation { continuation in
            _ = loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                // The file is only there until this returns.
                guard let url else { return continuation.resume(throwing: error ?? CocoaError(.fileNoSuchFile)) }
                let suffix = url.pathExtension.isEmpty ? type.preferredFilenameExtension ?? "bin" : url.pathExtension
                let copy = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).\(suffix)")
                continuation.resume(with: Result { try FileManager.default.copyItem(at: url, to: copy); return copy })
            }
        }
        return try await MediaIntake.read(copy)
    }
}
