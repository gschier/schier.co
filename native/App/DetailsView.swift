import SchierKit
import SwiftUI

/// Everything about a post that is not the post, and what can be done with
/// it: its address and summary, who can see it, publishing, and the
/// newsletter, which is a step of its own.
struct DetailsView: View {
    let model: AppModel
    let id: UUID
    let preview: () -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var tags = ""
    @State private var asking: Ask?
    @State private var isWorking = false
    @State private var problem: String?

    private enum Ask: Identifiable {
        case publish, update, unpublish, replace
        var id: Self { self }
    }

    private var library: Library { model.library }
    private var record: PostRecord { library.records[id] ?? PostRecord() }
    private var host: String { library.site.host() ?? "the site" }
    private var isProject: Bool { record.isProject }
    private var noun: String { isProject ? "project" : "post" }

    private func detail<T>(_ path: WritableKeyPath<PostDetails, T>) -> Binding<T> {
        Binding(get: { record.details[keyPath: path] }, set: { new in library.edit(id) { $0.details[keyPath: path] = new } })
    }

    var body: some View {
        NavigationStack {
            Form {
                if let conflict = record.conflict { ConflictSection(model: model, conflict: conflict, id: id, isPublished: record.isPublished, replace: { asking = .replace }, leave: { dismiss() }) }
                if case .refused(let why) = record.standing {
                    Section { Label(why, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) } footer: { Text("Your words are kept on this device.") }
                }
                if let problem { Section { Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) } }

                action

                if record.link != nil || record.snapped != nil {
                    Section {
                        NavigationLink("Versions") { VersionsView(model: model, post: record.link?.post.id, record: id, done: { dismiss() }) }
                            .accessibilityIdentifier("versions")
                    }
                }

                Section {
                    LabeledContent("Address") {
                        TextField("Address", text: detail(\.slug), prompt: Text(record.link?.post.slug ?? record.wantedSlug))
                            .multilineTextAlignment(.trailing).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.asciiCapable)
                            .disabled(record.isPublished)
                            .accessibilityIdentifier("details.slug")
                    }
                    LabeledContent(isProject ? "Categories" : "Tags") {
                        TextField(isProject ? "Categories" : "Tags", text: $tags, prompt: Text("None"))
                            .multilineTextAlignment(.trailing).textInputAutocapitalization(isProject ? .words : .never).autocorrectionDisabled()
                            .onChange(of: tags) { let new = PostDetails.tags(from: tags, areCategories: isProject); library.edit(id) { $0.details.tags = new } }
                            .accessibilityIdentifier("details.tags")
                    }
                    TextField("Summary", text: detail(\.summary), prompt: Text("Summary, or its opening"), axis: .vertical).lineLimit(2...6)
                        .accessibilityIdentifier("details.summary")
                    LinksRow(library: library, id: id)
                    AccentRow(accent: record.accent ?? "") { accent in library.edit(id) { $0.details.accent = accent } }
                } header: {
                    Text("Details")
                } footer: {
                    Text(record.isPublished ? "A published \(noun) keeps its address, since links point at it." : "\(host)/\(isProject ? "projects" : "blog")/\(record.details.slug.isEmpty ? record.link?.post.slug ?? record.wantedSlug : Slug.make(record.details.slug))")
                }

                if isProject { ProjectSections(library: library, id: id) }
                FeaturedSection(library: library, id: id)

                // A project is on the timeline once it is published, and is
                // never emailed.
                if !isProject {
                    Section {
                        Picker("Who can find it", selection: Binding(get: { record.details.unlisted }, set: setUnlisted)) {
                            Text("Everyone").tag(false)
                            Text("Only with the link").tag(true)
                        }
                    } footer: {
                        Text(record.details.unlisted ? "Left out of the blog’s lists, search and feed." : "In the blog’s lists, search and feed once it is published.")
                    }
                }

                if record.isPublished {
                    if !isProject {
                        Section {
                            NavigationLink("Send to the Newsletter") { NewsletterView(library: library, id: id) }
                                .accessibilityIdentifier("newsletter")
                        } footer: { Text("Publishing does not email anyone. This does.") }
                    }
                    Section { Button("Unpublish", role: .destructive) { asking = .unpublish }.disabled(isWorking).accessibilityIdentifier("unpublish") }
                }
            }
            .navigationTitle(record.isPublished ? "Published" : "Draft")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", role: .close) { dismiss() } } }
            .confirmationDialog(question, isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), titleVisibility: .visible, presenting: asking) { ask in
                switch ask {
                case .publish: Button("Publish") { work { try await library.publish(id) } }
                case .update: Button("Update the \(noun.capitalized)") { work { try await library.showChanges(id) } }
                case .unpublish: Button("Unpublish", role: .destructive) { work { try await library.unpublish(id) } }
                case .replace: Button("Save Mine Over It", role: .destructive) { work { try await library.replaceSites(id) } }
                }
            } message: { ask in
                switch ask {
                case .publish where isProject: Text("Everyone can see it, among the things you’ve made. It is not a blog post, and nobody is emailed.")
                case .publish: Text((record.details.unlisted ? "Anyone with the link can read it. " : "Everyone can read it, and it goes in the blog’s feed. ") + videoNote + "Nobody is emailed.")
                case .update: Text("Readers see your changes at once. " + videoNote)
                case .unpublish: Text("It leaves the site and becomes a draft again.")
                case .replace: Text((record.isPublished ? "Readers see yours at once. " : "") + "The other one stays in its versions.")
                }
            }
        }
        .onAppear { tags = record.details.tags.joined(separator: ", ") }
        .interactiveDismissDisabled(isWorking)
    }

    private var question: String {
        switch asking {
        case .publish: "Publish “\(record.document.title)”?"
        case .update: "Update “\(record.document.title)”?"
        case .unpublish: "Unpublish “\(record.document.title)”?"
        case .replace: "Save yours over the one on the site?"
        case nil: ""
        }
    }

    private var videoNote: String {
        record.unready.isEmpty && !record.waiting.contains { $0.kind == .video } ? "" : "A video is still being converted, and shows once it is done. "
    }

    /// The one thing to do next.
    @ViewBuilder private var action: some View {
        Section {
            if !library.isSignedIn || library.needsSignIn {
                Button(library.access == nil ? "Sign In to Publish" : "Sign In Again") { Task { await model.signIn() } }.disabled(model.isSigningIn)
            } else if record.isPublished {
                if record.standing == .edited {
                    Button { asking = .update } label: { working("Update the \(noun.capitalized)") }.disabled(isWorking).accessibilityIdentifier("update")
                }
                if let page = record.link?.post.page {
                    Button("Open on the Site") { openURL(library.site.appending(path: page)) }
                }
            } else {
                if record.isUnsaved, record.conflict == nil {
                    Button { work { try await library.save(id) } } label: { Text(record.link == nil ? "Save as a Draft" : "Save the Draft") }
                        .disabled(isWorking)
                        .accessibilityIdentifier("details.save")
                }
                Button { asking = .publish } label: { working("Publish…") }
                    .disabled(isWorking || library.obstacle(id) != nil)
                    .accessibilityIdentifier("publish")
            }
            Button("Preview", action: preview).disabled(isWorking)
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if let problem = model.signInProblem { Text(problem).foregroundStyle(.red) }
                if library.isSignedIn, !record.isPublished, let why = library.obstacle(id) { Text(why) } else { Text(standing).accessibilityIdentifier("details.standing") }
            }
        }
    }

    private func working(_ title: String) -> some View {
        HStack {
            Text(title)
            Spacer()
            if isWorking { ProgressView() }
        }
    }

    private var standing: String {
        switch record.standing {
        case .local: "Only on this device."
        case .unsaved: library.failures[id].map { "The last save did not finish. \($0)" } ?? "What you changed since the last save is only on this device."
        case .saved: "Saved to the site as a draft. Only you can see it."
        case .published: "Readers see this version."
        case .edited: "Readers see the version before your changes."
        case .conflict: "It was saved somewhere else and changed here."
        case .refused: "The site did not save it."
        }
    }

    private func setUnlisted(_ unlisted: Bool) {
        // A draft's is saved with the rest of it; a published post's is done
        // at once, being for readers.
        if record.isPublished { work { try await library.setUnlisted(id, unlisted) } } else { library.edit(id) { $0.details.unlisted = unlisted } }
    }

    private func work(_ what: @escaping () async throws -> Void) {
        problem = nil
        isWorking = true
        Task {
            defer { isWorking = false }
            do { try await what() } catch SiteError.unanswered {
                problem = "The connection was lost before the site answered. Refresh the list to see whether it happened before trying again."
            } catch { problem = error.localizedDescription }
        }
    }
}

/// The page's accent color: the system's picker, what the site makes of the
/// color in light and in dark, and the way back to the site's own.
private struct AccentRow: View {
    let accent: String
    let choose: (String) -> Void

    private var shown: String { accent.isEmpty ? Accent.rust : accent }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ColorPicker("Accent color", selection: Binding(get: { Color(UIColor(hex: shown)) }, set: pick), supportsOpacity: false)
                .accessibilityIdentifier("details.accent")
            HStack(spacing: 8) {
                let palette = Palette(accent: accent)
                sample("Light", palette.light)
                sample("Dark", palette.dark)
                Spacer(minLength: 0)
                if accent.isEmpty {
                    Text("The site’s own").font(.subheadline).foregroundStyle(.secondary)
                } else {
                    Button("Reset") { choose("") }.buttonStyle(.borderless).accessibilityIdentifier("details.accent.reset")
                }
            }
        }
    }

    private func pick(_ color: Color) {
        let hex = UIColor(color).hex
        // A picker may say again what it was given.
        if hex != shown { choose(hex) }
    }

    /// A link on the page, as the site draws it.
    private func sample(_ name: String, _ theme: Palette.Theme) -> some View {
        Text(name).font(.subheadline).underline(color: Color(UIColor(hex: theme.rule))).foregroundStyle(Color(UIColor(hex: theme.link)))
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(Color(UIColor(hex: theme.paper)), in: .rect(cornerRadius: 6))
            .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(Color(UIColor(hex: theme.line))) }
            .accessibilityLabel("\(name) page, \(accent.isEmpty ? "the site’s own color" : accent)")
    }
}

/// Saved somewhere else and changed here. The safe choice is first, and none
/// is made alone.
private struct ConflictSection: View {
    let model: AppModel
    let conflict: PostRecord.Conflict
    let id: UUID
    let isPublished: Bool
    let replace: () -> Void
    let leave: () -> Void
    @State private var isDropping = false
    @State private var problem: String?

    var body: some View {
        Section {
            switch conflict {
            case .changed(let post):
                Label("This was saved from another device or the web since you last had it here. Nothing is saved until you choose.", systemImage: "exclamationmark.arrow.triangle.2.circlepath").font(.subheadline)
                NavigationLink("Compare the Two") {
                    ComparePage(model: model, title: "Theirs and Yours", from: post, to: model.library.records[id], removed: "On the site", added: "Yours, here")
                }
                .accessibilityIdentifier("conflict.compare")
                Button("Keep Both, Mine as a New Draft") { model.library.keepBoth(id) }.accessibilityIdentifier("conflict.both")
                Button("Use the One on the Site…") { isDropping = true }
                    .accessibilityIdentifier("conflict.theirs")
                    .confirmationDialog("Use the one on the site?", isPresented: $isDropping, titleVisibility: .visible) {
                        Button("Use the One on the Site") {
                            do {
                                if try !model.library.useSites(id) {
                                    leave()
                                    model.open = model.library.remote.first { $0.id == post.id }.map { .site($0) }
                                }
                            } catch { problem = error.localizedDescription }
                        }
                    } message: { Text("Yours is kept on this device, in its versions.") }
                Button("Save Mine Over It…", role: .destructive, action: replace)
            case .deleted:
                Label("This was deleted from the site. It is still here.", systemImage: "trash.slash").font(.subheadline)
                Button("Keep It as a New Draft") { model.library.keepBoth(id) }
            }
            if let problem { Text(problem).foregroundStyle(.orange) }
        } header: { Text("Saved somewhere else") }
    }
}

/// The newsletter: who would get it and what they would read, and then, if
/// so asked, the sending of it, once.
struct NewsletterView: View {
    let library: Library
    let id: UUID
    @State private var status: NewsletterStatus?
    @State private var dryRun: NewsletterResult?
    @State private var sent: NewsletterResult?
    @State private var problem: String?
    @State private var isAsking = false
    @State private var isWorking = false

    private var record: PostRecord? { library.records[id] }

    var body: some View {
        Form {
            if let sent {
                Section { Label("Sent to \(people(sent.recipients))\(sent.failed > 0 ? ", and \(sent.failed) failed" : "").", systemImage: "checkmark.circle").foregroundStyle(.green).accessibilityIdentifier("newsletter.sent") }
            } else if let before = status?.sent {
                Section { Label("Sent to \(people(before.recipients)) on \(before.createdAt.formatted(date: .long, time: .shortened)).", systemImage: "checkmark.circle") } footer: { Text("A post is emailed once.") }
            } else if let asked = record?.newsletterAsked {
                Section {
                    Label("You asked for this to be sent on \(asked.formatted(date: .long, time: .shortened)), and the answer never came.", systemImage: "questionmark.circle").foregroundStyle(.orange)
                    if status?.canSend == true { Button("It Was Not Sent, Let Me Ask Again") { library.newsletterWasNotSent(id) } }
                } footer: { Text(status == nil ? "The site cannot be asked right now." : "The site has no record of sending it. Give it a few minutes first: it is recorded when it starts, but a request can be slow to arrive.") }
            } else if let status {
                if let why = status.canSend ? nil : status.reason { Section { Text(why) } }
                if !status.mail.configured { Section { Text("Email is not set up on the site, so nothing can be sent.") } }
                if let email = dryRun?.email, let count = dryRun?.recipients {
                    Section("What they get") {
                        LabeledContent("Subject", value: email.subject)
                        Text(email.text).font(.footnote).foregroundStyle(.secondary).textSelection(.enabled)
                    }
                    Section {
                        Button(role: .destructive) { isAsking = true } label: {
                            HStack { Text("Email \(people(count))…"); Spacer(); if isWorking { ProgressView() } }
                        }
                        .disabled(isWorking || !status.canSend || !status.mail.configured || count == 0)
                        .accessibilityIdentifier("newsletter.send")
                    } footer: { Text("Everyone who has confirmed their address. Once it goes it cannot be called back.") }
                }
            } else if problem == nil {
                Section { HStack { Text("Asking the site…"); Spacer(); ProgressView() } }
            }
            if let problem { Section { Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) } }
        }
        .navigationTitle("Newsletter")
        .navigationBarTitleDisplayMode(.inline)
        .task { await look() }
        .refreshable { await look() }
        .alert("Email \(people(dryRun?.recipients ?? 0)) now?", isPresented: $isAsking) {
            Button("Cancel", role: .cancel) {}
            Button("Send", role: .destructive, action: send)
        } message: { Text("“\(record?.document.title ?? "")” goes to everyone subscribed. This can’t be undone.") }
    }

    private func people(_ count: Int) -> String { count == 1 ? "1 person" : "\(count) people" }

    private func look() async {
        problem = nil
        do {
            status = try await library.newsletterStatus(id)
            if status?.canSend == true { dryRun = try await library.newsletterPreview(id) }
        } catch { problem = error.localizedDescription }
    }

    private func send() {
        isWorking = true
        problem = nil
        Task {
            defer { isWorking = false }
            do { sent = try await library.sendNewsletter(id) } catch {
                problem = error.localizedDescription
                status = try? await library.newsletterStatus(id)
            }
        }
    }
}
