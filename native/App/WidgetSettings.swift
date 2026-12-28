import SchierKit
import SwiftUI

/// The site's widgets, as it last listed them.
struct WidgetPicker: View {
    let model: AppModel
    let insert: (WidgetBlock) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List(model.library.catalogue) { entry in
                NavigationLink(value: entry) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(entry.title).font(.body.weight(.semibold))
                        Text(entry.description).font(.subheadline).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                }
            }
            .listStyle(.plain)
            .overlay {
                if model.library.catalogue.isEmpty {
                    ContentUnavailableView {
                        Label("No widgets yet", systemImage: "sparkles.rectangle.stack")
                    } description: {
                        Text(model.library.isSignedIn ? "The site has not listed any, or could not be reached." : "Sign in to see the site’s widgets. They are kept for later, so you can add one with no connection.")
                    } actions: {
                        if !model.library.isSignedIn { Button("Sign In") { Task { await model.signIn() } }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule) }
                    }
                }
            }
            .refreshable { await model.refresh() }
            .navigationTitle("Widgets")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } } }
            .navigationDestination(for: CatalogueEntry.self) { entry in
                WidgetForm(model: model, widget: WidgetBlock(entry.definition), isNew: true) { widget in insert(widget); dismiss() }
            }
        }
        .task { if model.library.catalogue.isEmpty { await model.refresh() } }
    }
}

/// The settings of a widget in the post, applied as they are changed.
struct WidgetSettings: View {
    let model: AppModel
    let widget: WidgetBlock
    let change: (WidgetBlock) -> Void

    var body: some View {
        NavigationStack { WidgetForm(model: model, widget: widget, isNew: false, change) }
            .presentationDetents([.large])
    }
}

/// Controls made from what a widget declares, under the widget itself.
private struct WidgetForm: View {
    let model: AppModel
    @State var widget: WidgetBlock
    let isNew: Bool
    let done: (WidgetBlock) -> Void
    @State private var height: CGFloat = 200
    @State private var isMoving = false
    @Environment(\.dismiss) private var dismiss

    init(model: AppModel, widget: WidgetBlock, isNew: Bool, _ done: @escaping (WidgetBlock) -> Void) {
        self.model = model
        _widget = State(initialValue: widget)
        _height = State(initialValue: widget.height.map { CGFloat($0) } ?? 200)
        self.isNew = isNew
        self.done = done
    }

    private var props: [PropSpec] { widget.definition?.props ?? [] }

    /// A later version, offered and never taken by itself.
    private var newer: WidgetDefinition? {
        guard !isNew, let entry = model.library.catalogue.first(where: { $0.name == widget.name }), entry.latest > widget.version else { return nil }
        return entry.definition
    }

    var body: some View {
        Form {
            Section {
                RunningWidget(widget: widget, host: model.widgets, height: $height)
                    .id(widget.pin)
                    .frame(height: height)
                    .accessibilityIdentifier("widget.preview")
            } footer: {
                if let summary = widget.definition?.summary, !summary.isEmpty { Text(summary) }
            }
            ForEach(props) { spec in
                Section {
                    PropControl(spec: spec, value: Binding(get: { widget.props[spec.key] ?? spec.default }, set: { set(spec, $0) }))
                } footer: {
                    if let help = spec.help { Text(help) }
                }
            }
            Section {
                if let newer {
                    Button("Use Version \(newer.version)…") { isMoving = true }
                }
                if widget.props != widget.definition?.defaults { Button("Reset to Defaults") { apply { $0.values = $0.definition?.defaults ?? [:] } } }
            } footer: {
                Text(newer == nil ? "Version \(widget.version)." : "This post uses version \(widget.version) and will until you change it.")
            }
        }
        .navigationTitle(widget.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if isNew { Button("Insert") { done(widget) }.accessibilityIdentifier("widget.insert") } else { Button("Done", role: .close) { dismiss() } }
            }
        }
        .confirmationDialog("Use version \(newer?.version ?? 0)?", isPresented: $isMoving, titleVisibility: .visible, presenting: newer) { newer in
            Button("Use Version \(newer.version)") { apply { $0 = $0.moved(to: newer) } }
        } message: { newer in
            let lost = widget.lost(movingTo: newer)
            Text(lost.isEmpty ? "All of its settings are kept." : "It does not have these settings as they are now, so they go back to its defaults: \(lost.formatted()).")
        }
    }

    private func set(_ spec: PropSpec, _ value: PropValue) {
        guard spec.allows(value) else { return }
        apply { $0.values[spec.key] = value }
    }

    private func apply(_ change: (inout WidgetBlock) -> Void) {
        change(&widget)
        if !isNew { done(widget) }
    }
}

/// One setting, as the control that suits it.
private struct PropControl: View {
    let spec: PropSpec
    @Binding var value: PropValue

    var body: some View {
        switch spec.type {
        case .boolean:
            Toggle(spec.label, isOn: Binding(get: { value == .bool(true) }, set: { value = .bool($0) }))
        case .enum: choice
        case .number: NumberControl(spec: spec, value: $value)
        case .string:
            LabeledContent(spec.label) {
                TextField(spec.label, text: Binding(get: { if case .string(let s) = value { s } else { "" } }, set: { value = .string($0) }), prompt: Text("None"))
                    .multilineTextAlignment(.trailing)
                    .accessibilityIdentifier("prop.\(spec.key)")
            }
        }
    }

    private var chosen: Binding<String> { Binding(get: { if case .string(let s) = value { s } else { "" } }, set: { value = .string($0) }) }

    /// A few short choices side by side, as the site's editor has them;
    /// more in a menu.
    @ViewBuilder private var choice: some View {
        let options = spec.options ?? []
        if options.count <= 4, options.map(\.label.count).reduce(0, +) <= 32 {
            VStack(alignment: .leading, spacing: 10) {
                Text(spec.label)
                Picker(spec.label, selection: chosen) { ForEach(options, id: \.value) { Text($0.label).tag($0.value) } }.pickerStyle(.segmented).labelsHidden()
            }
        } else {
            Picker(spec.label, selection: chosen) { ForEach(options, id: \.value) { Text($0.label).tag($0.value) } }
        }
    }
}

/// A slider for the feel of it and a field for the exact number, both held
/// to the widget's bounds.
private struct NumberControl: View {
    let spec: PropSpec
    @Binding var value: PropValue
    @State private var typed = ""
    @State private var selected: TextSelection?
    @FocusState private var isTyping: Bool

    private var number: Double { if case .number(let n) = value { n } else { spec.min ?? 0 } }
    private var bounds: ClosedRange<Double> { (spec.min ?? 0)...max(spec.max ?? 100, (spec.min ?? 0) + .ulpOfOne) }

    var body: some View {
        VStack(spacing: 8) {
            HStack {
                Text(spec.label)
                Spacer()
                TextField(spec.label, text: $typed, selection: $selected)
                    .keyboardType((spec.step ?? 1).truncatingRemainder(dividingBy: 1) == 0 && bounds.lowerBound >= 0 ? .numberPad : .numbersAndPunctuation)
                    .multilineTextAlignment(.trailing)
                    .monospacedDigit()
                    .focused($isTyping)
                    .frame(maxWidth: 90)
                    .onSubmit(settle)
                    .accessibilityIdentifier("prop.\(spec.key)")
                if let unit = spec.unit, !unit.isEmpty { Text(unit).foregroundStyle(.secondary) }
            }
            Slider(value: Binding(get: { number }, set: { value = .number(snapped($0)) }), in: bounds) { Text(spec.label) }
                .accessibilityValue("\(PropValue.number(number).fenceText)\(spec.unit ?? "")")
                .accessibilityAdjustableAction { direction in value = .number(snapped(number + (direction == .increment ? 1 : -1) * (spec.step ?? 1))) }
        }
        .onAppear(perform: show)
        .onChange(of: value) { if !isTyping { show() } }
        .onChange(of: isTyping) {
            guard isTyping else { return settle() }
            // All of it, so what is typed takes its place, once the tap has
            // put its caret somewhere.
            Task { selected = TextSelection(range: typed.startIndex..<typed.endIndex) }
        }
        .onChange(of: typed) { if isTyping, let n = Double(typed.replacing(",", with: ".")), bounds.contains(n) { value = .number(n) } }
    }

    private func show() { typed = PropValue.number(number).fenceText }

    /// What was typed, brought within bounds.
    private func settle() {
        if let n = Double(typed.replacing(",", with: ".")), n.isFinite { value = .number(min(max(n, bounds.lowerBound), bounds.upperBound)) }
        show()
    }

    /// The nearest step up from the lowest, without the long tail that
    /// adding fractions leaves.
    private func snapped(_ n: Double) -> Double {
        let step = spec.step ?? 1
        let at = bounds.lowerBound + ((n - bounds.lowerBound) / step).rounded() * step
        return min(max((at * 1_000_000).rounded() / 1_000_000, bounds.lowerBound), spec.max ?? .infinity)
    }
}
