import Foundation
import Testing
@testable import SchierKit

// A post's accent color: what the app makes of one, and that it is kept,
// saved, compared and brought back like the rest of the post.

@Suite struct PaletteTests {
    @Test func makesThePalettesTheSiteMakes() throws {
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../test/palettes.json")
        let theirs = try JSONDecoder().decode([String: [String: String]].self, from: Data(contentsOf: file))
        #expect(theirs.count > 60)
        for (accent, palette) in theirs {
            let ours = Dictionary(uniqueKeysWithValues: Palette(accent: accent).css.matches(of: /(--[a-z]+): ([^;]+);/).map { (String($0.1), String($0.2)) })
            #expect(ours == palette, "\(accent)")
        }
    }

    @Test func takesWhatTheSiteTakes() {
        #expect(Accent.clean(" #3B6EA5 ") == "#3b6ea5" && Accent.clean("  ") == "")
        for bad in ["3b6ea5", "#abc", "#12345g", "#1234567", "red", "#3b6ea5; --paper: red"] {
            #expect(Accent.clean(bad) == nil, "\(bad)")
            #expect(Palette(accent: bad) == .site, "\(bad)")
        }
        #expect(Palette(accent: "") == .site)
        #expect(Palette(accent: Accent.rust).light.link == Palette.site.light.link)
        // A picker's color, one of them past what the web can say.
        #expect(Accent.hex(red: 0x3b / 255.0, green: 0x6e / 255.0, blue: 0xa5 / 255.0) == "#3b6ea5")
        #expect(Accent.hex(red: 1.09, green: -0.2, blue: 0.02) == "#ff0005")
    }

    @Test func aPagesColorsAreItsPosts() {
        func page(_ accent: String) -> String { PreviewPage.html(title: "T", body: "<p>x</p>", stylesheets: [], isDark: false, accent: accent) }
        #expect(page("#3b6ea5").contains(#"theme="light" style="--paper: light-dark(#f5f9fd, #1d2024);"#))
        #expect(!page("").contains("--paper") && !page(#"red"><script>"#).contains("--paper"))
    }
}

extension LibraryTests {
    nonisolated static let blue = "#3b6ea5", amber = "#8a5a2b"

    // MARK: On this device

    /// Files written before posts had colors, by this app and the one before.
    @Test func postsAndCopiesFromBeforeColorsAreKeptWhole() async throws {
        let library = try library()
        let id = await shared(library)
        library.snapshotEvery = 0
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        library.edit(id) { $0.document = Self.document("Shared", "Three.") }
        library.flush()
        #expect(library.snapshots(id).count == 1)
        // As they would be without the field anywhere.
        let folder = library.store.folder(id)
        for name in try FileManager.default.subpathsOfDirectory(atPath: folder.path) where name.hasSuffix(".json") {
            let file = folder.appending(path: name), text = try String(contentsOf: file, encoding: .utf8)
            try Data(text.replacing(/"accent":"[^"]*",?/, with: "").utf8).write(to: file)
            #expect(try !String(contentsOf: file, encoding: .utf8).contains("accent"))
        }
        // Its color was chosen on the web, and the old app saw the save and
        // not the color.
        await site.webColors("pst_1", Self.blue)

        let again = try self.library()
        #expect(again.diskProblem == nil && again.records[id]?.document.plainText == "Three." && again.records[id]?.standing == .unsaved)
        #expect(again.records[id]?.accent == nil, "not known yet, and not said to be none")
        #expect(again.snapshots(id).map(\.document.plainText) == ["Two."])
        // Looking finds it out, is no conflict, and saves nothing.
        await again.refresh()
        await until("known") { again.records[id]?.accent == Self.blue }
        #expect(again.records[id]?.standing == .unsaved && again.records[id]?.fields.accent == nil)
        #expect(await site.said().filter { $0 == "update" }.isEmpty)
        // An old copy says nothing of it, so putting it back leaves it.
        try again.recover(again.snapshots(id)[0], in: id)
        #expect(again.records[id]?.accent == Self.blue)
        try await again.save(id)
        #expect(await site.the("pst_1")?.accent == Self.blue)
        #expect(await site.the("pst_1")?.content == "Two.\n")
    }

    @Test func aColorChosenOfflineIsKeptAndOnlySavedWhenAsked() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.details.accent = Self.blue }
        #expect(library.records[id]?.standing == .unsaved, "a color alone is a change")
        library.close(id)

        // Opened again with no connection.
        let again = try self.library(signedIn: false)
        #expect(again.records[id]?.accent == Self.blue && again.records[id]?.standing == .unsaved)
        // And looked at with one.
        let online = try self.library()
        await online.refresh()
        try await Task.sleep(for: .milliseconds(200))
        #expect(await site.the("pst_1")?.accent == "")
        #expect(online.records[id]?.accent == Self.blue && online.records[id]?.conflict == nil)
    }

    @Test func aNewPostIsMadeWithItsColor() async throws {
        let library = try library()
        let id = library.newPost()
        library.edit(id) { $0.document = Self.document("New", "One."); $0.details.accent = Self.blue }
        try await library.save(id)
        #expect(await site.the("pst_1")?.accent == Self.blue)
        #expect(library.records[id]?.standing == .saved && library.records[id]?.fields.accent == nil)
    }

    // MARK: Saving

    @Test func aColorIsSavedChangedAndResetByItself() async throws {
        let library = try library()
        let id = await shared(library)
        for accent in [Self.blue, Self.amber, ""] {
            library.edit(id) { $0.details.accent = accent }
            #expect(library.records[id]?.fields.accent == accent, "said, none too")
            try await library.save(id)
            #expect(await site.the("pst_1")?.accent == accent)
            #expect(library.records[id]?.standing == .saved && library.records[id]?.accent == accent)
        }
        #expect(await site.history["pst_1"]!.map(\.post.content) == Array(repeating: "One.\n", count: 4))

        // Anything else saved leaves it out.
        library.edit(id) { $0.details.accent = Self.blue }
        try await library.save(id)
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        #expect(library.records[id]?.fields.accent == nil && library.records[id]?.fields.arguments["accent"] == nil)
        try await library.save(id)
        #expect(await site.the("pst_1")?.accent == Self.blue)
        // Chosen and put back before saving, nothing changed.
        library.edit(id) { $0.details.accent = Self.amber }
        library.edit(id) { $0.details.accent = Self.blue }
        #expect(library.records[id]?.standing == .saved)
    }

    @Test func aPublishedPostsColorIsShownToReadersWhenAsked() async throws {
        let library = try library()
        let id = await shared(library)
        try await library.publish(id)
        library.edit(id) { $0.details.accent = Self.blue }
        #expect(library.records[id]?.standing == .edited)
        await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(await site.the("pst_1")?.accent == "")
        try await library.showChanges(id)
        #expect(await site.the("pst_1")?.accent == Self.blue)
        #expect(library.records[id]?.standing == .published)
    }

    @Test func aColorChosenDuringASaveStaysUnsaved() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.details.accent = Self.blue }
        await site.pause("update")
        let saving = Task { try await library.save(id) }
        await until("asked") { await site.isPaused }
        library.edit(id) { $0.details.accent = "" }
        await site.resume()
        try await saving.value
        #expect(await site.the("pst_1")?.accent == Self.blue)
        #expect(library.records[id]?.accent == "" && library.records[id]?.standing == .unsaved)
        try await library.save(id)
        #expect(await site.the("pst_1")?.accent == "")
    }

    @Test func aLostAnswerToSavingAColorIsFoundOut() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.details.accent = Self.blue }
        await site.lose("update")
        await #expect(throws: SiteError.unanswered) { try await library.save(id) }
        try await library.save(id)
        #expect(library.records[id]?.standing == .saved && library.records[id]?.conflict == nil)
        #expect(await site.said().filter { $0 == "update" }.count == 1)
    }

    /// Until the site is updated it takes the rest of a save and passes over
    /// the color, which must not be called saved.
    @Test func aSiteThatTakesNoColorsIsNotSaidToHaveSavedOne() async throws {
        await site.ignoreColors()
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.document = Self.document("Shared", "Two."); $0.details.accent = Self.blue }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        #expect(library.failures[id]?.contains("color") == true && library.saves[id] == 1)
        #expect(await site.the("pst_1")?.content == "Two.\n")
        #expect(library.records[id]?.accent == Self.blue && library.records[id]?.standing == .unsaved && library.records[id]?.conflict == nil)
        await #expect(throws: SiteError.self) { try await library.publish(id) }
        #expect(await site.the("pst_1")?.published == false)
        // Updated, it is saved like any other.
        await site.ignoreColors(false)
        try await library.save(id)
        #expect(await site.the("pst_1")?.accent == Self.blue && library.failures[id] == nil)
    }

    // MARK: From the web

    @Test func aColorChosenOnTheWebIsTakenIn() async throws {
        let library = try library()
        let id = await shared(library)
        for accent in [Self.blue, ""] {
            await site.webColors("pst_1", accent)
            await library.refresh()
            await until("taken in") { library.records[id]?.accent == accent }
            #expect(library.records[id]?.standing == .saved)
        }
        // With the same words typed here as there, the color is theirs.
        await site.webEdits("pst_1") { $0.content = "Two.\n"; $0.accent = Self.amber }
        library.edit(id) { $0.document = Self.document("Shared", "Two.") }
        try await library.save(id)
        #expect(library.records[id]?.accent == Self.amber && library.records[id]?.standing == .saved)
        #expect(await site.the("pst_1")?.accent == Self.amber)
    }

    @Test func twoColorsAreAConflictToChooseBetween() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.details.accent = Self.blue }
        await site.webColors("pst_1", Self.amber)
        await #expect(throws: SiteError.self) { try await library.save(id) }
        guard case .changed(let theirs)? = library.records[id]?.conflict else { Issue.record("no conflict"); return }
        #expect(Comparison(from: Said(theirs), to: Said(library.records[id]!)).fields == [.init(name: "Accent color", from: Self.amber, to: Self.blue)])
        // Theirs, with mine kept; then mine again, over it.
        #expect(try library.useSites(id))
        #expect(library.records[id]?.accent == Self.amber && library.records[id]?.standing == .saved)
        #expect(library.snapshots(id).map(\.details.accent) == [Self.blue])
        try library.recover(library.snapshots(id)[0], in: id)
        #expect(library.records[id]?.accent == Self.blue && library.records[id]?.standing == .unsaved)
        await site.webColors("pst_1", "")
        await #expect(throws: SiteError.self) { try await library.save(id) }
        try await library.replaceSites(id)
        #expect(await site.the("pst_1")?.accent == Self.blue)

        // Kept as a draft of its own, it takes its color along.
        await site.webEdits("pst_1") { $0.content = "Theirs.\n" }
        library.edit(id) { $0.document = Self.document("Shared", "Mine.") }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        library.keepBoth(id)
        try await library.save(id)
        #expect(await site.the("pst_2")?.accent == Self.blue)
    }

    // MARK: Going back

    @Test func aCopyHasTheColorItHad() async throws {
        let library = try library()
        let id = await shared(library)
        library.snapshotEvery = 0
        library.edit(id) { $0.document = Self.document("Shared", "Plain.") }
        library.edit(id) { $0.details.accent = Self.blue }
        // Copies are in order to the millisecond.
        try await Task.sleep(for: .milliseconds(5))
        library.edit(id) { $0.details.accent = Self.amber }
        #expect(library.snapshots(id).map(\.details.accent) == [Self.blue, ""])
        // One from before the color was chosen takes it off again.
        try library.recover(library.snapshots(id)[1], in: id)
        #expect(library.records[id]?.accent == "" && library.snapshots(id).first?.details.accent == Self.amber)
        let copy = try library.openCopy(library.snapshots(id)[0], of: id)
        #expect(library.records[copy]?.accent == Self.amber)
    }

    @Test func aVersionsColorIsComparedAndRestored() async throws {
        let library = try library()
        let id = await shared(library)
        library.edit(id) { $0.details.accent = Self.blue }
        try await library.save(id)
        library.edit(id) { $0.details.accent = Self.amber }

        let first = try await library.revision("pst_1", 1)
        #expect(Comparison(from: Said(library.records[id]!), to: Said(first)).fields == [.init(name: "Accent color", from: Self.amber, to: "")])
        #expect(library.canEdit(first))
        try await library.restore(first, of: "pst_1")
        #expect(await site.the("pst_1")?.accent == "")
        #expect(library.records[id]?.accent == "" && library.records[id]?.standing == .saved)
        #expect(library.snapshots(id).map(\.details.accent) == [Self.amber], "the unsaved one is kept")
        try await library.restore(try await library.revision("pst_1", 2), of: "pst_1")
        #expect(library.records[id]?.accent == Self.blue)
    }

    @Test func aSaveOfAColorAloneSaysSo() {
        func did(_ changed: [String]) -> String { RevisionSummary(revision: 2, savedAt: Date(), action: "update", changed: changed).whatItDid }
        #expect(did(["accent"]) == "Changed the accent color")
        #expect(did(["content", "tags", "accent"]) == "Changed the text, tags and accent color")
        #expect(did([]) == "Saved with nothing changed")
        #expect(did(["something-new"]) == "Changed something this app does not show")
    }
}

extension FakeSite {
    func webColors(_ id: String, _ accent: String) { webEdits(id) { $0.accent = accent } }
    func ignoreColors(_ ignores: Bool = true) { takesColors = !ignores }
}
