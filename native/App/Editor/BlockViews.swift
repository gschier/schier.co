import SchierKit
import UIKit

/// A view laid over one object in the text. Held down, it can be carried to
/// another place.
class BlockView: UIView, UIGestureRecognizerDelegate {
    let id: UUID
    unowned let editor: EditorController
    /// It is on the screen, or a screen away from it.
    var isNear = false { didSet { if isNear != oldValue { nearChanged() } } }
    var isSelected = false { didSet { if isSelected != oldValue { selectionChanged() } } }

    let more = UIButton(configuration: .plain())

    init(_ id: UUID, _ editor: EditorController) {
        self.id = id
        self.editor = editor
        super.init(frame: .zero)
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
        hold.minimumPressDuration = 0.4
        hold.delegate = self
        addGestureRecognizer(hold)
        more.showsMenuAsPrimaryAction = true
        more.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] in $0(self?.menu() ?? []) }])
        accessibilityCustomActions = [
            UIAccessibilityCustomAction(name: "Move up") { [weak self] _ in self?.step(-1); return true },
            UIAccessibilityCustomAction(name: "Move down") { [weak self] _ in self?.step(1); return true },
            UIAccessibilityCustomAction(name: "Delete") { [weak self] _ in self?.remove(); return true },
        ]
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    var object: EditorObject? { editor.text.objects[id] }

    func height(for width: CGFloat) -> CGFloat { 44 }
    /// The object may have changed.
    func refresh() {}
    func nearChanged() {}
    func selectionChanged() {}
    var canBeHeld: Bool { true }
    var deleteTitle: String { "Delete" }

    func menu() -> [UIMenuElement] {
        [UIMenu(options: .displayInline, children: [
            UIAction(title: "Move Up", image: UIImage(systemName: "arrow.up")) { [weak self] _ in self?.step(-1) },
            UIAction(title: "Move Down", image: UIImage(systemName: "arrow.down")) { [weak self] _ in self?.step(1) },
        ]), UIAction(title: deleteTitle, image: UIImage(systemName: "trash"), attributes: .destructive) { [weak self] _ in self?.remove() }]
    }

    private func step(_ by: Int) { editor.edit { editor.text.move(id, by: by) } }
    private func remove() { editor.edit { editor.text.remove(id) } }

    @objc private func held(_ gesture: UILongPressGestureRecognizer) { editor.dragged(gesture, self) }

    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        gesture is UILongPressGestureRecognizer ? canBeHeld : super.gestureRecognizerShouldBegin(gesture)
    }

    /// The text waits for this before it takes a touch for its own.
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        other.view === editor.page && other !== editor.page.panGestureRecognizer
    }

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        // Buttons and captions take their own touches.
        var view = touch.view
        while let v = view, v !== self {
            if v is UIControl || v is UITextView { return false }
            view = v.superview
        }
        return true
    }
}

/// A divider, or where the summary ends.
final class RuleBlockView: BlockView {
    private let isSummary: Bool
    private let label = UILabel()
    private let rule = CAShapeLayer()

    init(_ id: UUID, _ editor: EditorController, isSummary: Bool) {
        self.isSummary = isSummary
        super.init(id, editor)
        layer.addSublayer(rule)
        rule.fillColor = nil
        rule.lineWidth = isSummary ? 1.5 : 1
        rule.lineCap = .round
        if isSummary { rule.lineDashPattern = [0.5, 5] }
        label.text = "Summary ends here"
        label.textColor = Look.faded
        label.isHidden = !isSummary
        addSubview(label)
        more.configuration?.image = UIImage(systemName: "ellipsis", withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .medium))
        more.configuration?.baseForegroundColor = Look.faded
        more.accessibilityLabel = isSummary ? "Summary break options" : "Divider options"
        addSubview(more)
        isAccessibilityElement = false
        refresh()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: RuleBlockView, _) in self.setNeedsLayout() }
    }

    override func refresh() { label.font = Look.fonts.small; setNeedsLayout() }
    override func height(for width: CGFloat) -> CGFloat { max(44, Look.fonts.small.lineHeight + 16) }
    override func selectionChanged() { setNeedsLayout() }

    override func layoutSubviews() {
        super.layoutSubviews()
        let middle = bounds.midY
        rule.strokeColor = (isSelected ? Look.accent : Look.faint).resolvedColor(with: traitCollection).cgColor
        let path = UIBezierPath()
        more.frame = CGRect(x: bounds.maxX - 44, y: middle - 22, width: 44, height: 44)
        if isSummary {
            label.sizeToFit()
            label.center = CGPoint(x: bounds.midX, y: middle)
            label.textColor = isSelected ? Look.accent : Look.faded
            path.move(to: CGPoint(x: 1, y: middle))
            path.addLine(to: CGPoint(x: label.frame.minX - 12, y: middle))
            path.move(to: CGPoint(x: label.frame.maxX + 12, y: middle))
            path.addLine(to: CGPoint(x: more.frame.minX, y: middle))
        } else {
            path.move(to: CGPoint(x: bounds.midX - 50, y: middle))
            path.addLine(to: CGPoint(x: bounds.midX + 50, y: middle))
        }
        rule.path = path.cgPath
    }
}

/// A photo or video, or several in one frame to swipe through, with the
/// caption of the one shown under it and how it is getting to the site. One
/// photo and a gallery are the same view, so one becomes the other where it
/// is. A tap opens its photos (PhotosEditor).
final class MediaBlockView: BlockView, UITextViewDelegate {
    private let strip = PhotoStrip()
    private var slides: [SlideView] = []
    private let caption = CaptionView()
    /// Measures the captions that are not shown.
    private static let sizer = CaptionView()
    private let hint = UILabel()
    private let status = UIButton(configuration: .plain())
    /// Which of how many is shown.
    private let count = UIButton(configuration: .plain())
    private let back = UIButton(configuration: .filled()), forward = UIButton(configuration: .filled())
    private var shown: [MediaBlock] = []
    /// Which of them is shown.
    private var index = 0
    private var pictures: [String: UIImage] = [:]
    private var loading: [String: Task<Void, Never>] = [:]
    /// Asked for since it was last far away, so what cannot be had is not
    /// asked for at every key.
    private var asked: Set<String> = []
    /// The strip is being moved from here, not by a finger.
    private var isPlacing = false, isStepping = false
    private let gap: CGFloat = 6

    var isEditingCaption: Bool { caption.isFirstResponder }

    override init(_ id: UUID, _ editor: EditorController) {
        super.init(id, editor)
        strip.delegate = self
        strip.step = { [weak self] in self?.step($0) }
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        tap.delegate = self
        strip.addGestureRecognizer(tap)
        addSubview(strip)

        for field in [caption, Self.sizer] {
            field.isScrollEnabled = false
            field.textContainerInset = UIEdgeInsets(top: 4, left: 8, bottom: 4, right: 8)
        }
        caption.editor = editor
        caption.delegate = self
        caption.backgroundColor = .clear
        caption.textAlignment = .center
        caption.textColor = Look.faded
        caption.returnKeyType = .done
        caption.smartQuotesType = .no
        caption.smartDashesType = .no
        caption.accessibilityLabel = "Caption"
        caption.accessibilityIdentifier = "caption"
        addSubview(caption)
        hint.text = "Add a caption"
        hint.textColor = Look.faded.withAlphaComponent(0.55)
        hint.isAccessibilityElement = false
        addSubview(hint)

        for pill in [status, count] {
            pill.configuration?.contentInsets = .init(top: 5, leading: 10, bottom: 5, trailing: 10)
            pill.configuration?.baseForegroundColor = .white
            pill.configuration?.background.backgroundColor = UIColor.black.withAlphaComponent(0.6)
            pill.configuration?.cornerStyle = .capsule
            pill.configuration?.imagePadding = 5
            pill.configuration?.titleLineBreakMode = .byTruncatingTail
            pill.configuration?.titleTextAttributesTransformer = .init { var a = $0; a.font = Look.fonts.small; return a }
            addSubview(pill)
        }
        status.addAction(UIAction { [weak self] _ in self?.explain() }, for: .touchUpInside)
        // Only to be read; a tap on it is one on the photo.
        count.isUserInteractionEnabled = false
        count.isAccessibilityElement = false

        more.configuration = .filled()
        for (button, symbol) in [(more, "ellipsis"), (back, "chevron.left"), (forward, "chevron.right")] {
            button.configuration?.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold))
            button.configuration?.baseBackgroundColor = UIColor.black.withAlphaComponent(0.45)
            button.configuration?.baseForegroundColor = .white
            button.configuration?.cornerStyle = .capsule
            addSubview(button)
        }
        for (button, step, name) in [(back, -1, "Previous photo"), (forward, 1, "Next photo")] {
            button.addAction(UIAction { [weak self] _ in self?.step(step) }, for: .touchUpInside)
            button.accessibilityLabel = name
        }
        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hovered)))
        refresh()
    }

    private var media: MediaBlock? { shown.indices.contains(index) ? shown[index] : nil }
    private var asset: MediaAsset? { media.flatMap(editor.asset) }
    private var isGallery: Bool { shown.count > 1 }

    // MARK: Its shape

    /// A gallery's frame is shaped by its tallest photo, within reason, and
    /// each is fitted whole inside it, as on the site (frameRatio in
    /// src/server/markdown.ts), so nothing moves from one to the next.
    private var ratio: CGFloat {
        let known = shown.compactMap(editor.shape)
        return isGallery ? min(2, max(0.75, known.min() ?? 4 / 3)) : known.first ?? 4 / 3
    }

    private func frameSize(for width: CGFloat) -> CGSize {
        let tallest = min(560, max(240, (editor.view.window?.bounds.height ?? 800) * 0.55))
        let height = min(width / max(ratio, 0.1), tallest)
        return CGSize(width: isGallery ? width : min(width, height * ratio), height: height)
    }

    /// Room for the longest caption, for the same reason.
    private func captionHeight(for width: CGFloat) -> CGFloat {
        Self.sizer.font = Look.fonts.caption
        return shown.indices.reduce(Look.fonts.caption.lineHeight + 8) { most, n in
            let field = n == index ? caption : Self.sizer
            if n != index { field.text = shown[n].caption }
            return max(most, ceil(field.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height))
        }
    }

    override func height(for width: CGFloat) -> CGFloat { frameSize(for: width).height + gap + captionHeight(for: width) }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = frameSize(for: bounds.width)
        isPlacing = true
        strip.frame = CGRect(x: (bounds.width - size.width) / 2, y: 0, width: size.width, height: size.height)
        strip.contentSize = CGSize(width: size.width * CGFloat(slides.count), height: size.height)
        for (n, slide) in slides.enumerated() { slide.frame = CGRect(x: size.width * CGFloat(n), y: 0, width: size.width, height: size.height) }
        if !strip.isDragging, !strip.isDecelerating, !isStepping { strip.contentOffset = CGPoint(x: size.width * CGFloat(index), y: 0) }
        isPlacing = false
        caption.frame = CGRect(x: 0, y: size.height + gap, width: bounds.width, height: bounds.height - size.height - gap)
        hint.sizeToFit()
        hint.center = CGPoint(x: bounds.midX, y: caption.frame.minY + 4 + hint.bounds.height / 2)
        more.frame = CGRect(x: strip.frame.maxX - 44, y: 8, width: 36, height: 30)
        back.frame = CGRect(x: strip.frame.minX + 8, y: strip.frame.midY - 18, width: 36, height: 36)
        forward.frame = CGRect(x: strip.frame.maxX - 44, y: strip.frame.midY - 18, width: 36, height: 36)
        // As wide as their words, not as wide as they last were.
        for pill in [count, status] { pill.bounds.size = pill.sizeThatFits(bounds.size) }
        count.frame.origin = CGPoint(x: strip.frame.maxX - count.frame.width - 8, y: strip.frame.maxY - count.frame.height - 8)
        status.frame.origin = CGPoint(x: strip.frame.minX + 8, y: strip.frame.maxY - status.frame.height - 8)
    }

    // The buttons are smaller than a finger; what is around them counts.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        for button in [more, back, forward] where !button.isHidden && button.alpha > 0 && button.isEnabled && button.frame.insetBy(dx: -8, dy: -8).contains(point) { return button }
        return super.hitTest(point, with: event)
    }

    // MARK: What it shows

    override func refresh() {
        guard let items = object?.items, !items.isEmpty else { return }
        caption.font = Look.fonts.caption
        hint.font = Look.fonts.caption
        if items != shown {
            shown = items
            index = min(index, items.count - 1)
            while slides.count > items.count { slides.removeLast().removeFromSuperview() }
            while slides.count < items.count {
                slides.append(SlideView())
                strip.addSubview(slides.last!)
            }
            strip.isScrollEnabled = isGallery
            showOne()
            editor.measure(id)
        }
        showStatus()
        load()
        setNeedsLayout()
    }

    /// Puts what is around the photo right for the one shown.
    private func showOne() {
        guard let media else { return }
        if caption.text != media.caption {
            if caption.markedTextRange != nil { caption.unmarkText() }
            caption.text = media.caption
        }
        hint.isHidden = !media.caption.isEmpty
        let kind = media.kind == .video ? "Video" : "Photo", place = isGallery ? " \(index + 1) of \(shown.count)" : ""
        strip.accessibilityLabel = "\(kind)\(place)\(media.caption.isEmpty ? "" : ": \(media.caption)")"
        strip.accessibilityHint = canOpen ? "Opens its photos, to caption, order, add to or take out." : nil
        strip.accessibilityTraits = isGallery ? [.image, .button, .adjustable] : canOpen ? [.image, .button] : .image
        caption.accessibilityLabel = isGallery ? "Caption of \(kind.lowercased())\(place)" : "Caption"
        more.accessibilityLabel = isGallery ? "Gallery options" : "\(kind) options"
        count.isHidden = !isGallery
        count.configuration?.title = "\(index + 1) of \(shown.count)"
        showArrows()
    }

    /// Goes to another of its photos.
    func show(_ next: Int, animated: Bool = false) {
        guard shown.indices.contains(next) else { return }
        isStepping = animated && next != index && strip.window != nil
        index = next
        showOne()
        showStatus()
        load()
        if isStepping { strip.setContentOffset(CGPoint(x: strip.bounds.width * CGFloat(next), y: 0), animated: true) } else { setNeedsLayout() }
    }

    private func step(_ by: Int) { show(index + by, animated: true) }

    // MARK: A pointer's arrows

    #if targetEnvironment(macCatalyst)
    private let isMac = true
    #else
    private let isMac = false
    #endif
    private var isPointedAt = false

    /// Always there on a Mac, and under a pointer on an iPad. A finger
    /// swipes.
    private func showArrows() {
        for (button, isEnd) in [(back, index == 0), (forward, index == shown.count - 1)] {
            button.isHidden = !isGallery || !(isMac || isPointedAt)
            button.isEnabled = !isEnd
            button.alpha = isEnd ? 0 : 1
        }
    }

    @objc private func hovered(_ gesture: UIHoverGestureRecognizer) {
        isPointedAt = gesture.state == .began || gesture.state == .changed
        showArrows()
    }

    // MARK: Opening it

    /// A video by itself is not a photo to add photos to.
    private var canOpen: Bool { isGallery || media?.kind == .image }

    @objc private func tapped() { if canOpen { editor.state.sheet = .photos(id) } }

    // MARK: How it is getting to the site

    private func showStatus() {
        let library = editor.library
        var words: String?, symbol: String?
        let failed = shown.compactMap(editor.asset).filter { $0.failure != nil && $0.path == nil && library.progress[$0.id] == nil }
        if isGallery, !failed.isEmpty {
            words = "\(failed.count) not uploaded"
            symbol = "exclamationmark.triangle.fill"
        } else if let asset {
            if let share = library.progress[asset.id] {
                words = share < 1 ? "Uploading \(Int(share * 100))%" : "Finishing…"
                symbol = "arrow.up"
            } else if asset.failure != nil, asset.path == nil {
                words = "Not uploaded"
                symbol = "exclamationmark.triangle.fill"
            } else if asset.path == nil, library.isSignedIn {
                words = "Uploads when you save"
                symbol = "arrow.up"
            } else if asset.kind == .video, let video = asset.video {
                switch video.status {
                case .processing: words = "Converting on the site…"; symbol = "gearshape"
                case .failed, .unreadable: words = "The site could not convert it"; symbol = "exclamationmark.triangle.fill"
                case .ready: break
                }
            }
        }
        status.isHidden = words == nil
        if status.configuration?.title != words {
            status.configuration?.title = words
            status.configuration?.image = symbol.flatMap { UIImage(systemName: $0, withConfiguration: UIImage.SymbolConfiguration(textStyle: .caption1)) }
            status.accessibilityHint = asset?.failure
            setNeedsLayout()
        }
    }

    private func explain() {
        guard let failure = (isGallery ? shown.compactMap(editor.asset).first { $0.failure != nil && $0.path == nil } : asset.flatMap { $0.path == nil ? $0 : nil })?.failure else { return }
        editor.state.problem = "\(failure) Saving tries it again."
    }

    // MARK: The pictures

    private func source(_ media: MediaBlock) -> String { media.asset?.uuidString ?? media.path ?? "" }

    /// The picture shown and those either side of it, let go of when they
    /// are far away. A gallery's other shapes are asked for too, since the
    /// frame is made by all of them.
    private func load() {
        guard isNear else { return }
        let near = shown.indices.filter { abs($0 - index) <= 1 }, kept = Set(near.map { source(shown[$0]) })
        for (source, task) in loading where !kept.contains(source) && !source.hasPrefix("shape ") {
            task.cancel()
            loading[source] = nil
            asked.remove(source)
        }
        for source in pictures.keys where !kept.contains(source) {
            pictures[source] = nil
            asked.remove(source)
        }
        for n in near { get(shown[n], as: source(shown[n]), pixels: Int(max(bounds.width, 320) * editor.traitCollection.displayScale)) }
        for (n, media) in shown.enumerated() where !near.contains(n) && editor.shape(of: media) == nil { get(media, as: "shape " + source(media), pixels: 320) }
        for (slide, media) in zip(slides, shown) { slide.show(pictures[source(media)], of: media, isWhole: isGallery) }
    }

    private func get(_ media: MediaBlock, as name: String, pixels: Int) {
        guard loading[name] == nil, asked.insert(name).inserted else { return }
        let editor = editor
        loading[name] = Task { [weak self] in
            let image = await editor.picture(of: media, pixels: pixels)
            guard let self, !Task.isCancelled else { return }
            loading[name] = nil
            guard let image else { return }
            if name == source(media) {
                pictures[name] = image
                for (slide, media) in zip(slides, shown) where source(media) == name { slide.show(image, of: media, isWhole: isGallery) }
            }
            editor.measure(id)
            setNeedsLayout()
        }
    }

    override func nearChanged() {
        if isNear { return load() }
        for task in loading.values { task.cancel() }
        loading = [:]
        pictures = [:]
        asked = []
        isStepping = false
        for slide in slides { slide.picture.image = nil }
    }

    override func selectionChanged() {
        strip.layer.borderWidth = isSelected ? 3 : 0
        strip.layer.borderColor = Look.accent.resolvedColor(with: traitCollection).cgColor
    }

    override var deleteTitle: String { isGallery ? "Delete All \(shown.count)" : "Delete" }

    override func menu() -> [UIMenuElement] {
        guard let media else { return [] }
        var own: [UIMenuElement] = []
        if canOpen { own.append(UIAction(title: isGallery ? "Edit Photos…" : "Add or Edit Photos…", image: UIImage(systemName: "photo.on.rectangle.angled")) { [weak self] _ in self?.tapped() }) }
        own.append(UIAction(title: isGallery ? "Replace This One…" : "Replace…", image: UIImage(systemName: "arrow.triangle.2.circlepath")) { [weak self] _ in
            guard let self else { return }
            editor.state.sheet = .media(.replacing(id, index))
        })
        if media.kind == .video {
            own.append(UIAction(title: "Loop Silently", subtitle: "Plays by itself with no controls", image: UIImage(systemName: "repeat"), state: media.loops ? .on : .off) { [weak self] _ in self?.change { $0.loops.toggle() } })
        } else {
            let isCover = editor.library.records[editor.id]?.details.image == cover
            own.append(UIAction(title: "Use on Social Cards", image: UIImage(systemName: "rectangle.on.rectangle"), state: isCover ? .on : .off) { [weak self] _ in
                guard let self, let cover else { return }
                editor.library.edit(editor.id) { $0.details.image = isCover ? nil : cover }
            })
        }
        return [UIMenu(options: .displayInline, children: own)] + super.menu()
    }

    private var cover: PostDetails.Cover? { media.map { .init(asset: $0.asset, path: $0.asset == nil ? $0.path : nil) } }

    /// Changes the one shown.
    private func change(_ edit: (inout MediaBlock) -> Void, as change: EditorText.Change = .command) {
        guard var items = object?.items, items.indices.contains(index) else { return }
        edit(&items[index])
        editor.setItems(items, of: id, change: change)
    }

    // MARK: The caption

    func textViewDidBeginEditing(_ textView: UITextView) {
        editor.writing(true)
        revealCaption()
    }

    var captionPlace: CGRect { caption.convert(caption.bounds, to: editor.page) }
    func revealCaption() { editor.page.reveal(captionPlace) }
    func textViewDidEndEditing(_ textView: UITextView) { editor.writing(false) }

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText string: String) -> Bool {
        if string == "\n" {
            // Done with it: on to the line below.
            if let at = editor.text.location(of: id) {
                editor.edit {
                    // Another photo below is no place to write; a line is
                    // made between them.
                    let isLine = editor.text.mark(at: at + 2).object == nil
                    editor.text.select(NSRange(location: isLine ? at + 2 : at + 1, length: 0))
                    if !isLine { _ = editor.text.type("\n", replacing: editor.text.selection) }
                }
                editor.page.becomeFirstResponder()
            }
            return false
        }
        if string.contains(where: \.isNewline) {
            textView.replace(textView.selectedTextRange!, withText: string.split(whereSeparator: \.isNewline).joined(separator: " "))
            return false
        }
        return true
    }

    func textViewDidChange(_ textView: UITextView) {
        hint.isHidden = !textView.text.isEmpty
        guard textView.markedTextRange == nil else { return }
        let words = textView.text ?? ""
        guard shown.indices.contains(index) else { return }
        shown[index].caption = words
        showOne()
        change({ $0.caption = words }, as: .caption(id, index))
        editor.measure(id)
    }
}

extension MediaBlockView: UIScrollViewDelegate {
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { if scrollView === strip { isStepping = false } }

    /// The caption and the count follow the finger, from half way.
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard scrollView === strip, !isPlacing, !isStepping, strip.bounds.width > 0 else { return }
        let at = min(max(Int((strip.contentOffset.x / strip.bounds.width).rounded()), 0), shown.count - 1)
        guard at != index else { return }
        index = at
        showOne()
        showStatus()
        load()
        setNeedsLayout()
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        guard scrollView === strip else { return }
        isStepping = false
        setNeedsLayout()
    }
}

/// The frame photos are swiped through in. To VoiceOver it is one thing,
/// turned up and down.
private final class PhotoStrip: UIScrollView {
    var step: (Int) -> Void = { _ in }

    init() {
        super.init(frame: .zero)
        isPagingEnabled = true
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        scrollsToTop = false
        contentInsetAdjustmentBehavior = .never
        clipsToBounds = true
        layer.cornerRadius = 8
        backgroundColor = Look.codeGround
        isAccessibilityElement = true
        accessibilityIdentifier = "photos"
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func accessibilityIncrement() { step(1) }
    override func accessibilityDecrement() { step(-1) }
}

/// One photo or video of a strip.
private final class SlideView: UIView {
    let picture = UIImageView()
    private let play = UIImageView(image: UIImage(systemName: "play.fill"))

    init() {
        super.init(frame: .zero)
        clipsToBounds = true
        picture.clipsToBounds = true
        addSubview(picture)
        play.tintColor = .white
        play.contentMode = .center
        play.backgroundColor = UIColor.black.withAlphaComponent(0.45)
        play.layer.cornerRadius = 26
        addSubview(play)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func show(_ image: UIImage?, of media: MediaBlock, isWhole: Bool) {
        if picture.image !== image { picture.image = image }
        picture.contentMode = isWhole ? .scaleAspectFit : .scaleAspectFill
        play.isHidden = media.kind != .video
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        picture.frame = bounds
        play.frame = CGRect(x: bounds.midX - 26, y: bounds.midY - 26, width: 52, height: 52)
    }
}

/// A caption's field. Undo in it is the page's: one post, one history.
final class CaptionView: UITextView {
    weak var editor: EditorController?
    override var undoManager: UndoManager? { editor?.page.undoManager }
}
