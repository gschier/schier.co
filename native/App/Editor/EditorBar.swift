import SchierKit
import SwiftUI

/// The one row of controls, over the keyboard while writing and gone
/// otherwise. What it holds depends on where the caret is: a list has its
/// levels, code has its language, a selection has its styles.
struct EditorBar: View {
    let state: EditorState
    let act: (EditorController.Action) -> Void

    private var isCode: Bool { BlockMark(state.kind).isCode }
    private var isList: Bool { BlockMark(state.kind).text?.listLevel != nil }
    private var isTitle: Bool { state.kind == .title }

    var body: some View {
        if state.isWriting {
            HStack(spacing: 0) {
                if state.isInCaption {
                    Text("Caption").font(.subheadline).foregroundStyle(.secondary).padding(.leading, 16)
                    Spacer()
                    undo
                } else {
                    insert
                    if isCode { code } else { format }
                    Spacer(minLength: 0)
                    if !state.hasSelection { undo }
                }
                key("keyboard.chevron.compact.down", "Hide keyboard") { act(.hideKeyboard) }
            }
            .padding(.horizontal, 6)
            .frame(height: 48)
            .glassEffect(.regular.interactive(), in: .capsule)
            .frame(maxWidth: 640)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .transition(.opacity)
            .tint(Color(Look.ink))
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Formatting")
        }
    }

    private var insert: some View {
        Menu {
            Button("Photo or Video", systemImage: "photo") { act(.media) }
            Button("Widget", systemImage: "sparkles.rectangle.stack") { act(.widget) }
            Divider()
            Button("Code Block", systemImage: "curlybraces") { act(.code) }
            Button("Divider", systemImage: "minus") { act(.insert(.divider)) }
            Button("Summary Break", systemImage: "text.append") { act(.insert(.summaryBreak)) }
        } label: {
            Image(systemName: "plus").font(.system(size: 19, weight: .medium)).frame(width: 44, height: 44).contentShape(.rect)
        }
        .menuOrder(.fixed)
        .accessibilityLabel("Insert")
        .accessibilityIdentifier("bar.insert")
    }

    @ViewBuilder private var format: some View {
        Menu {
            kind("Body", "text.alignleft", .body)
            kind("Heading", "textformat.size.larger", .heading)
            kind("Subheading", "textformat.size", .subheading)
            kind("Quote", "text.quote", .quote)
            Divider()
            kind("Bulleted List", "list.bullet", .bullet(level: 0))
            kind("Numbered List", "list.number", .numbered(level: 0))
        } label: {
            Image(systemName: "textformat").font(.system(size: 17, weight: .medium)).frame(width: 44, height: 44).contentShape(.rect)
        }
        .menuOrder(.fixed)
        .disabled(isTitle)
        .accessibilityLabel("Paragraph style")
        .accessibilityIdentifier("bar.style")

        if isList {
            key("decrease.indent", "Outdent", isOff: !state.canOutdent) { act(.indent(-1)) }
            key("increase.indent", "Indent", isOff: !state.canIndent) { act(.indent(1)) }
        }
        key("bold", "Bold", isOn: state.style.contains(.bold), isOff: isTitle) { act(.style(.bold)) }
        key("italic", "Italic", isOn: state.style.contains(.italic), isOff: isTitle) { act(.style(.italic)) }
        if state.hasSelection || !isList {
            key("chevron.left.forwardslash.chevron.right", "Inline code", isOn: state.style.contains(.code), isOff: isTitle) { act(.style(.code)) }
        }
        key("link", "Link", isOn: state.isInLink, isOff: isTitle) { act(.link) }
    }

    @ViewBuilder private var code: some View {
        if case .code(_, let language) = state.kind {
            Menu {
                Picker("Language", selection: Binding(get: { language }, set: { act(.language($0)) })) {
                    ForEach(Languages.all, id: \.0) { Text($0.1).tag($0.0) }
                }
            } label: {
                HStack(spacing: 4) {
                    Text(Languages.name(language))
                    Image(systemName: "chevron.up.chevron.down").imageScale(.small)
                }
                .font(.subheadline.weight(.medium)).padding(.horizontal, 10).frame(height: 44).contentShape(.rect)
            }
            .accessibilityLabel("Code language, \(Languages.name(language))")
            .accessibilityIdentifier("bar.language")
            key("decrease.indent", "Outdent", isOff: !state.canOutdent) { act(.indent(-1)) }
            key("increase.indent", "Indent") { act(.indent(1)) }
            key("arrow.turn.left.down", "Write below the code") { act(.leaveCode) }
        }
    }

    private var undo: some View {
        key("arrow.uturn.backward", "Undo", isOff: !state.canUndo) { act(.undo) }
            .contextMenu { Button("Redo", systemImage: "arrow.uturn.forward") { act(.redo) }.disabled(!state.canRedo) }
    }

    private func kind(_ title: String, _ symbol: String, _ kind: ParagraphKind) -> some View {
        let isOn = switch (state.kind, kind) {
        case (.text(.bullet), .bullet), (.text(.numbered), .numbered): true
        case (.text(let have), _): have == kind
        default: false
        }
        return Toggle(isOn: Binding(get: { isOn }, set: { _ in act(.kind(kind)) })) { Label(title, systemImage: symbol) }
    }

    private func key(_ symbol: String, _ label: String, isOn: Bool = false, isOff: Bool = false, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 16, weight: isOn ? .bold : .medium))
                .foregroundStyle(isOn ? Look.accent.color : Look.ink.color)
                .frame(minWidth: 38, maxWidth: 46, minHeight: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .opacity(isOff ? 0.3 : 1)
        .disabled(isOff)
        .accessibilityLabel(label)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
