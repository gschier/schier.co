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

    func menu() -> [UIMenuElement] {
        [UIMenu(options: .displayInline, children: [
            UIAction(title: "Move Up", image: UIImage(systemName: "arrow.up")) { [weak self] _ in self?.step(-1) },
            UIAction(title: "Move Down", image: UIImage(systemName: "arrow.down")) { [weak self] _ in self?.step(1) },
        ]), UIAction(title: "Delete", image: UIImage(systemName: "trash"), attributes: .destructive) { [weak self] _ in self?.remove() }]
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

/// A photo or video, its caption under it, and how it is getting to the
/// site.
final class MediaBlockView: BlockView, UITextViewDelegate {
    private let picture = UIImageView()
    private let play = UIImageView(image: UIImage(systemName: "play.fill"))
    private let caption = CaptionView()
    private let hint = UILabel()
    private let status = UIButton(configuration: .plain())
    private let bar = UIProgressView(progressViewStyle: .bar)
    private var shown: MediaBlock?
    private var loaded: String?
    private var loading: Task<Void, Never>?
    private let gap: CGFloat = 6

    var isEditingCaption: Bool { caption.isFirstResponder }

    override init(_ id: UUID, _ editor: EditorController) {
        super.init(id, editor)
        picture.contentMode = .scaleAspectFill
        picture.clipsToBounds = true
        picture.layer.cornerRadius = 8
        picture.backgroundColor = Look.codeGround
        picture.isAccessibilityElement = true
        addSubview(picture)
        play.tintColor = .white
        play.contentMode = .center
        play.backgroundColor = UIColor.black.withAlphaComponent(0.45)
        play.layer.cornerRadius = 26
        addSubview(play)

        caption.editor = editor
        caption.delegate = self
        caption.isScrollEnabled = false
        caption.backgroundColor = .clear
        caption.textAlignment = .center
        caption.textColor = Look.faded
        caption.textContainerInset = UIEdgeInsets(top: 4, left: 8, bottom: 4, right: 8)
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

        status.configuration?.contentInsets = .init(top: 5, leading: 10, bottom: 5, trailing: 10)
        status.configuration?.baseForegroundColor = .white
        status.configuration?.background.backgroundColor = UIColor.black.withAlphaComponent(0.6)
        status.configuration?.cornerStyle = .capsule
        status.configuration?.imagePadding = 5
        status.configuration?.titleTextAttributesTransformer = .init { var a = $0; a.font = Look.fonts.small; return a }
        status.addAction(UIAction { [weak self] _ in self?.explain() }, for: .touchUpInside)
        addSubview(status)

        more.configuration = .filled()
        more.configuration?.image = UIImage(systemName: "ellipsis", withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold))
        more.configuration?.baseBackgroundColor = UIColor.black.withAlphaComponent(0.45)
        more.configuration?.baseForegroundColor = .white
        more.configuration?.cornerStyle = .capsule
        addSubview(more)
        refresh()
    }

    private var media: MediaBlock? { if case .media(let m)? = object { m } else { nil } }
    private var asset: MediaAsset? { media?.asset.flatMap { editor.library.records[editor.id]?.assets[$0] } }

    private var ratio: CGFloat { asset.map { CGFloat($0.aspectRatio) } ?? picture.image.map { $0.size.width / max($0.size.height, 1) } ?? 4 / 3 }

    private func pictureSize(for width: CGFloat) -> CGSize {
        let tallest = min(560, max(240, (editor.view.window?.bounds.height ?? 800) * 0.55))
        let height = min(width / max(ratio, 0.1), tallest)
        return CGSize(width: min(width, height * ratio), height: height)
    }

    private func captionHeight(for width: CGFloat) -> CGFloat {
        max(ceil(caption.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height), Look.fonts.caption.lineHeight + 8)
    }

    override func height(for width: CGFloat) -> CGFloat { pictureSize(for: width).height + gap + captionHeight(for: width) }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = pictureSize(for: bounds.width)
        picture.frame = CGRect(x: (bounds.width - size.width) / 2, y: 0, width: size.width, height: size.height)
        play.frame = CGRect(x: picture.frame.midX - 26, y: picture.frame.midY - 26, width: 52, height: 52)
        caption.frame = CGRect(x: 0, y: size.height + gap, width: bounds.width, height: bounds.height - size.height - gap)
        hint.sizeToFit()
        hint.center = CGPoint(x: bounds.midX, y: caption.frame.minY + 4 + hint.bounds.height / 2)
        more.frame = CGRect(x: picture.frame.maxX - 44, y: 8, width: 36, height: 30)
        status.sizeToFit()
        status.frame.origin = CGPoint(x: picture.frame.minX + 8, y: picture.frame.maxY - status.frame.height - 8)
    }

    // The button is smaller than a finger; what is around it counts.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        if more.frame.insetBy(dx: -8, dy: -8).contains(point) { return more }
        return super.hitTest(point, with: event)
    }

    override func refresh() {
        guard let media else { return }
        caption.font = Look.fonts.caption
        hint.font = Look.fonts.caption
        if media != shown {
            shown = media
            if caption.text != media.caption { caption.text = media.caption }
            hint.isHidden = !media.caption.isEmpty
            let kind = media.kind == .video ? "Video" : "Photo"
            picture.accessibilityLabel = media.caption.isEmpty ? kind : "\(kind): \(media.caption)"
            more.accessibilityLabel = "\(kind) options"
        }
        play.isHidden = media.kind != .video
        showStatus()
        load()
        setNeedsLayout()
    }

    private func showStatus() {
        let library = editor.library
        var words: String?, symbol: String?
        if let asset {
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
        guard let asset, let failure = asset.failure, asset.path == nil else { return }
        editor.state.problem = "\(failure) Saving tries it again."
    }

    /// The picture, from the file here or the site's small copy, let go of
    /// when it is far away.
    private func load() {
        guard isNear, let media else { return }
        let source = media.asset?.uuidString ?? media.path ?? ""
        guard loaded != source, loading == nil else { return }
        let scale = editor.traitCollection.displayScale, pixels = Int(max(bounds.width, 320) * scale)
        let library = editor.library, record = editor.id
        loading = Task { [weak self] in
            var image: UIImage?
            if let asset = media.asset.flatMap({ library.records[record]?.assets[$0] }) {
                image = await MediaIntake.picture(of: library.store.url(of: asset, in: record), kind: asset.kind, pixels: pixels).map { UIImage(cgImage: $0) }
            }
            if image == nil, var path = media.path {
                if media.kind == .video { path = path.replacing(/\.\w+$/, with: ".jpg") }
                if let url = URL(string: MediaPath.thumbnail(path), relativeTo: library.site), let (data, _) = try? await URLSession(configuration: .site).data(from: url) { image = UIImage(data: data) }
            }
            guard let self, !Task.isCancelled else { return }
            loading = nil
            loaded = source
            picture.image = image
            if image != nil { editor.measure(id); setNeedsLayout() }
        }
    }

    override func nearChanged() {
        if isNear { load() } else {
            loading?.cancel()
            loading = nil
            loaded = nil
            picture.image = nil
        }
    }

    override func selectionChanged() {
        picture.layer.borderWidth = isSelected ? 3 : 0
        picture.layer.borderColor = Look.accent.resolvedColor(with: traitCollection).cgColor
    }

    override func menu() -> [UIMenuElement] {
        guard let media else { return [] }
        var own: [UIMenuElement] = [UIAction(title: "Replace…", image: UIImage(systemName: "arrow.triangle.2.circlepath")) { [weak self] _ in
            guard let self else { return }
            editor.state.sheet = .media(replacing: id)
        }]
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

    private func change(_ edit: (inout MediaBlock) -> Void, as change: EditorText.Change = .command) {
        editor.text.update(id, change: change) { if case .media(var m) = $0 { edit(&m); $0 = .media(m) } }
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
        shown?.caption = words
        change({ $0.caption = words }, as: .object(id))
        editor.measure(id)
    }
}

/// A caption's field. Undo in it is the page's: one post, one history.
final class CaptionView: UITextView {
    weak var editor: EditorController?
    override var undoManager: UndoManager? { editor?.page.undoManager }
}
