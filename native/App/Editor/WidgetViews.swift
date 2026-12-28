import SchierKit
import SwiftUI
import UIKit
import WebKit

/// Serves widgets' own files, and only those, to their web views.
final class WidgetFiles: NSObject, WKURLSchemeHandler {
    let host: WidgetHost
    private var going: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(host: WidgetHost) { self.host = host }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let key = ObjectIdentifier(task)
        going[key] = Task {
            do {
                guard let url = task.request.url else { throw URLError(.badURL) }
                let file = try await host.file(at: url)
                guard !Task.isCancelled else { return }
                task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": file.type, "Content-Length": "\(file.data.count)", "Cache-Control": "no-store"])!)
                task.didReceive(file.data)
                task.didFinish()
            } catch {
                if !Task.isCancelled { task.didFailWithError(error) }
            }
            going[key] = nil
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        going.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }
}

/// One widget, running: the site's published module mounted as the site's
/// pages mount it (widgets/README.md), in a web view that has no cookies,
/// no stored data, no way to the network but its own files, and nothing of
/// this app's to call but to say how tall it is.
final class WidgetWebView: UIView, WKNavigationDelegate, WKScriptMessageHandler {
    enum Phase: Equatable { case loading, running, failed(String) }

    private let web: WKWebView
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let name: String
    private let version: Int
    private var props: [String: PropValue]
    private(set) var phase = Phase.loading {
        didSet {
            phase == .loading ? spinner.startAnimating() : spinner.stopAnimating()
            web.alpha = phase == .running ? 1 : 0
            if phase != oldValue { onPhase(phase) }
        }
    }
    var onHeight: (CGFloat) -> Void = { _ in }
    var onPhase: (Phase) -> Void = { _ in }

    init(_ widget: WidgetBlock, host: WidgetHost) {
        name = widget.name
        version = widget.version
        props = widget.props
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(WidgetFiles(host: host), forURLScheme: WidgetHost.scheme)
        configuration.allowsInlineMediaPlayback = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        web = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 200), configuration: configuration)
        super.init(frame: .zero)
        configuration.userContentController.add(Listener(self), name: "widget")
        web.navigationDelegate = self
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.isScrollEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsLinkPreview = false
        #if DEBUG
        web.isInspectable = true
        #endif
        addSubview(web)
        addSubview(spinner)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: WidgetWebView, _) in self.show() }
        load()
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        web.frame = bounds
        spinner.center = CGPoint(x: bounds.midX, y: bounds.midY)
    }

    func load() {
        phase = .loading
        web.load(URLRequest(url: WidgetHost.page(name: name, version: version)))
    }

    /// New settings, for the widget that is running.
    func update(_ new: [String: PropValue]) {
        guard new != props else { return }
        props = new
        show()
    }

    private var arguments: [String: Any] {
        let values: [String: Any] = props.mapValues { switch $0 { case .string(let s): s; case .number(let n): n; case .bool(let b): b } }
        return ["props": values, "theme": traitCollection.userInterfaceStyle == .dark ? "dark" : "light"]
    }

    private func show() {
        guard phase == .running else { return }
        web.callAsyncJavaScript("window.show(props, theme)", arguments: arguments, in: nil, in: .page)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        web.callAsyncJavaScript("window.start(props, theme)", arguments: arguments, in: nil, in: .page)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    private func failed(_ error: Error) { phase = .failed(error.localizedDescription) }

    /// The system took its memory back.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }

    /// It goes nowhere but its own page.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.request.url == WidgetHost.page(name: name, version: version) && action.targetFrame?.isMainFrame == true ? .allow : .cancel
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let said = message.body as? [String: Any] else { return }
        if let why = said["failed"] as? String {
            phase = .failed(String(why.prefix(200)))
        } else if let height = said["height"] as? Double, height.isFinite {
            let wasRunning = phase == .running
            phase = .running
            // The page may have turned dark while it loaded.
            if !wasRunning { show() }
            onHeight(min(max(height, 24), 2000))
        }
    }

    /// The configuration keeps its handlers for good; this lets go.
    private final class Listener: NSObject, WKScriptMessageHandler {
        weak var view: WidgetWebView?
        init(_ view: WidgetWebView) { self.view = view }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) { view?.userContentController(controller, didReceive: message) }
    }
}

/// A widget in the text: itself, running, over a line with its name and
/// what can be done with it. Until Try it is pressed touches go to the page,
/// so it never gets in the way of scrolling.
final class WidgetBlockView: BlockView {
    private var web: WidgetWebView?
    private let frameLayer = CALayer()
    private let name = UILabel()
    private let detail = UILabel()
    private let trying = UIButton(configuration: .plain())
    private let settings = UIButton(configuration: .plain())
    private let message = UILabel()
    private let again = UIButton(configuration: .plain())
    /// Over the widget until it is being tried: a touch on it is a touch on
    /// the page, and it is one thing to VoiceOver, not all its parts.
    private let cover = UIView()
    private var shownPin: String?
    private var letGo: Task<Void, Never>?

    override init(_ id: UUID, _ editor: EditorController) {
        super.init(id, editor)
        frameLayer.cornerRadius = 10
        frameLayer.borderWidth = 1
        layer.addSublayer(frameLayer)
        name.textColor = Look.ink
        detail.textColor = Look.faded
        detail.lineBreakMode = .byTruncatingTail
        message.textColor = Look.faded
        message.textAlignment = .center
        message.numberOfLines = 0
        cover.isAccessibilityElement = true
        cover.accessibilityTraits = .button
        cover.accessibilityHint = "Opens its settings"
        for view in [cover, name, detail, message] { addSubview(view) }

        func dress(_ button: UIButton, _ symbol: String, _ label: String, _ action: @escaping () -> Void) {
            button.configuration?.image = symbol.isEmpty ? nil : UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .medium))
            button.configuration?.contentInsets = .init(top: 8, leading: 10, bottom: 8, trailing: 10)
            button.configuration?.baseForegroundColor = Look.faded
            button.configuration?.titleLineBreakMode = .byClipping
            button.accessibilityLabel = label
            button.addAction(UIAction { _ in action() }, for: .touchUpInside)
            addSubview(button)
        }
        dress(trying, "", "Try it") { [weak self] in self?.toggleTrying() }
        trying.configuration?.titleTextAttributesTransformer = .init { var a = $0; a.font = Look.fonts.small; return a }
        dress(settings, "slider.horizontal.3", "Widget settings") { [weak self] in self?.openSettings() }
        dress(again, "arrow.clockwise", "Try again") { [weak self] in self?.web?.load() }
        again.isHidden = true
        trying.accessibilityIdentifier = "widget.try"
        settings.accessibilityIdentifier = "widget.settings"
        more.configuration?.image = UIImage(systemName: "ellipsis", withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .medium))
        more.configuration?.baseForegroundColor = Look.faded
        more.accessibilityLabel = "Widget options"
        addSubview(more)
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        tap.delegate = self
        addGestureRecognizer(tap)
        refresh()
        showTrying()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: WidgetBlockView, _) in self.setNeedsLayout() }
    }

    private var widget: WidgetBlock? { if case .widget(let w)? = object { w } else { nil } }
    private var isTrying: Bool { editor.state.trying == id }
    override var canBeHeld: Bool { !isTrying }

    private let padding: CGFloat = 10
    private var foot: CGFloat { max(46, Look.fonts.small.lineHeight * 2 + 16) }
    private var stage: CGFloat { widget?.height.map { CGFloat($0) } ?? 200 }

    override func height(for width: CGFloat) -> CGFloat { stage + padding * 2 + foot }

    override func refresh() {
        guard let widget else { return }
        name.font = Look.fonts.small
        detail.font = Look.fonts.small.withSize(Look.fonts.small.pointSize - 1)
        message.font = Look.fonts.caption
        name.text = widget.title
        detail.text = Self.summary(widget)
        if shownPin != widget.pin {
            shownPin = widget.pin
            web?.removeFromSuperview()
            web = nil
            if isNear { run() }
        }
        web?.update(widget.props)
        settings.isEnabled = widget.definition != nil
        setNeedsLayout()
    }

    /// Its settings in a line, as the site's own editor says them.
    static func summary(_ widget: WidgetBlock) -> String {
        guard let definition = widget.definition else { return "Version \(widget.version), settings kept as written" }
        let props = widget.props
        return definition.props.compactMap { spec in
            switch props[spec.key] ?? spec.default {
            case .string(let s): spec.type == .enum ? spec.options?.first { $0.value == s }?.label ?? s : s.isEmpty ? nil : "“\(s)”"
            case .number: "\(spec.label.lowercased()) \((props[spec.key] ?? spec.default).fenceText)\(spec.unit ?? "")"
            case .bool(let on): on ? spec.label.lowercased() : "no \(spec.label.lowercased())"
            }
        }.joined(separator: ", ")
    }

    private func run() {
        guard web == nil, let widget else { return }
        let new = WidgetWebView(widget, host: editor.widgets)
        new.accessibilityIdentifier = "widget.running"
        new.onPhase = { [weak self] in self?.show($0) }
        new.onHeight = { [weak self] height in
            guard let self, abs(height - stage) > 0.5 else { return }
            // Learnt, not written: not something to undo.
            editor.text.update(id, change: nil) { if case .widget(var w) = $0 { w.height = height; $0 = .widget(w) } }
            editor.measure(id)
        }
        web = new
        insertSubview(new, belowSubview: cover)
        showTrying()
        show(.loading)
        setNeedsLayout()
    }

    private func show(_ phase: WidgetWebView.Phase) {
        if case .failed = phase {
            message.text = "This widget is not on this device yet.\nIt is still in your post."
            message.isHidden = false
            again.isHidden = false
        } else {
            message.isHidden = true
            again.isHidden = true
        }
        setNeedsLayout()
    }

    /// A widget off the screen for a while is stopped, so a post with many
    /// runs only the ones to be seen.
    override func nearChanged() {
        letGo?.cancel()
        if isNear { run() } else {
            if isTrying { editor.state.trying = nil; showTrying() }
            letGo = Task { [weak self] in
                try? await Task.sleep(for: .seconds(8))
                guard let self, !Task.isCancelled else { return }
                web?.removeFromSuperview()
                web = nil
            }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        frameLayer.frame = bounds
        frameLayer.borderColor = (isTrying || isSelected ? Look.accent : Look.faint).resolvedColor(with: traitCollection).cgColor
        let height = bounds.height - foot
        web?.frame = CGRect(x: padding, y: padding, width: bounds.width - padding * 2, height: height - padding * 2)
        cover.frame = CGRect(x: 0, y: 0, width: bounds.width, height: height)
        let wide = message.sizeThatFits(CGSize(width: bounds.width - 40, height: height))
        message.frame = CGRect(x: 20, y: height / 2 - wide.height / 2 - 14, width: bounds.width - 40, height: wide.height)
        again.sizeToFit()
        again.center = CGPoint(x: bounds.midX, y: message.frame.maxY + 18)
        var x = bounds.width - 4
        for button in [more, settings, trying] {
            button.updateConfiguration()
            let w = max(ceil(button.intrinsicContentSize.width), 44)
            x -= w
            button.frame = CGRect(x: x, y: height + (foot - 44) / 2, width: w, height: 44)
        }
        let lines = Look.fonts.small.lineHeight
        name.frame = CGRect(x: 14, y: height + (foot - lines * 2) / 2, width: x - 18, height: lines)
        detail.frame = CGRect(x: 14, y: name.frame.maxY, width: x - 18, height: lines)
    }

    override func selectionChanged() { setNeedsLayout() }

    @objc private func tapped() { if !isTrying { openSettings() } }
    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        gesture is UITapGestureRecognizer ? !isTrying : super.gestureRecognizerShouldBegin(gesture)
    }

    private func openSettings() {
        guard widget?.definition != nil else { return }
        editor.state.sheet = .widget(id)
    }

    private func toggleTrying() {
        let before = editor.state.trying
        editor.state.trying = isTrying ? nil : id
        if editor.state.trying != nil { editor.page.resignFirstResponder() }
        showTrying()
        if let before, before != id { editor.stoppedTrying(before) }
    }

    func showTrying() {
        cover.isHidden = isTrying
        cover.accessibilityLabel = "\(widget?.title ?? "Widget"), widget"
        web?.accessibilityElementsHidden = !isTrying
        trying.configuration?.title = isTrying ? "Done" : "Try it"
        trying.configuration?.baseForegroundColor = isTrying ? Look.accent : Look.faded
        trying.accessibilityLabel = isTrying ? "Done trying it" : "Try it"
        UIAccessibility.post(notification: .layoutChanged, argument: isTrying ? web : cover)
        setNeedsLayout()
    }
}

/// A widget running in a sheet.
struct RunningWidget: UIViewRepresentable {
    let widget: WidgetBlock
    let host: WidgetHost
    @Binding var height: CGFloat

    func makeUIView(context: Context) -> WidgetWebView {
        let view = WidgetWebView(widget, host: host)
        view.onHeight = { height = $0 }
        return view
    }

    func updateUIView(_ view: WidgetWebView, context: Context) { view.update(widget.props) }
}
