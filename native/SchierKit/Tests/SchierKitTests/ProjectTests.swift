import Foundation
import Testing
@testable import SchierKit

// Projects (Project.swift): kept and saved as posts are, told apart by what
// they say, and linked with posts from either side.

@Suite struct MadeTests {
    private struct Cases: Decodable {
        struct Label: Decodable { var started: String, ended: String, ongoing: Bool, label: String }
        struct Made: Decodable { var started: String, ended: String, ongoing: Bool }
        var labels: [Label], refused: [Made], taken: [Made], newestFirst: [String]
    }

    @Test func saysWhenAThingWasMadeAsTheSiteDoes() throws {
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../test/made.json")
        let cases = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: file))
        for one in cases.labels {
            let facts = ProjectFacts(started: one.started, ended: one.ended, ongoing: one.ongoing)
            #expect(facts.problem == nil && facts.label == one.label)
        }
        for one in cases.taken { #expect(ProjectFacts(started: one.started, ended: one.ended, ongoing: one.ongoing).problem == nil, "\(one)") }
        for one in cases.refused {
            let facts = ProjectFacts(started: one.started, ended: one.ended, ongoing: one.ongoing)
            #expect(facts.problem != nil && facts.label == "", "\(one)")
        }
        let sorted = cases.newestFirst.reversed().map { ProjectFacts(started: $0) }.sorted { $0.isNewer(than: $1) }
        #expect(sorted.map(\.started) == cases.newestFirst)
    }
}

extension LibraryTests {
    private func shelf(_ library: Library, _ body: String = "Ash, for the hall.") -> UUID {
        let id = library.newPost(isProject: true)
        library.edit(id) {
            $0.document = Self.document("Shelf", body)
            $0.details.project = ProjectFacts(started: "2024-05", status: " Finished ", website: "example.com")
            $0.details.tags = PostDetails.tags(from: "woodworking, Woodworking, home", areCategories: true)
        }
        return id
    }

    @Test func aProjectIsSavedPublishedAndNeverEmailed() async throws {
        let library = try library()
        let id = shelf(library)
        #expect(library.records[id]?.standing == .local)
        try await library.save(id)
        let made = try #require(library.records[id]?.link?.post)
        #expect(made.id.hasPrefix("prj_") && made.project == ProjectFacts(started: "2024-05", status: "Finished", website: "https://example.com") && made.tags == ["Woodworking", "Home"])
        #expect(library.records[id]?.standing == .saved && made.page == "projects/shelf")

        // A post of the same name has an address of its own.
        let post = library.newPost()
        library.edit(post) { $0.document = Self.document("Shelf", "How it went.") }
        try await library.save(post)
        #expect(library.records[post]?.link?.post.page == "blog/shelf")

        // Published, a change asks to be let out, as a post's does.
        try await library.publish(id)
        library.edit(id) { $0.details.project?.ongoing = true }
        #expect(library.records[id]?.standing == .edited)
        await #expect(throws: SiteError.self) { try await library.save(id) }
        try await library.showChanges(id)
        #expect(await site.the(made.id)?.project?.ongoing == true)
        #expect(await site.sent == 0)
        await library.refresh()
        #expect(library.remote.filter { $0.project != nil }.map(\.slug) == ["shelf"] && library.remote.count == 2)
        #expect(library.records[id]?.standing == .published && library.records[post]?.standing == .saved)
    }

    @Test func aProjectMayBeBegunWithItsPhotoOrItsDate() async throws {
        let library = try library()
        let blank = library.newPost(isProject: true)
        library.close(blank)
        #expect(library.records[blank] == nil)

        let id = library.newPost(isProject: true)
        library.edit(id) { $0.details.project?.started = "2019" }
        library.close(id)
        #expect(try self.library().records[id]?.details.project?.started == "2019", "kept with no title yet")
        #expect(library.obstacle(id) == "Give it a title first.")
        library.edit(id) { $0.document.title = "Bench" }
        #expect(library.obstacle(id) == "Give it a photo or a sentence first.")
        let asset = try library.add(photo(), to: id)
        library.edit(id) { $0.details.image = .init(asset: asset.id) }
        #expect(library.obstacle(id) == nil)
        library.edit(id) { $0.details.project?.started = "2019-44" }
        #expect(library.obstacle(id)?.contains("is not a date") == true)
        library.edit(id) { $0.details.project?.started = "2019" }
        try await library.publish(id)
        #expect(await site.the(library.records[id]!.link!.post.id)?.image == "/media/images/a/1.jpg")
    }

    /// The usual build: the main photo of the text featured too, from one
    /// file, and shown once.
    @Test func itsMainPhotoIsFeaturedWithoutGoingUpTwice() async throws {
        let library = try library()
        let id = library.newPost(isProject: true)
        let (main, one, two) = (try library.add(photo(), to: id), try library.add(photo(), to: id), try library.add(photo(), to: id))
        library.edit(id) {
            $0.document = PostDocument(title: "Shelf", blocks: [
                .paragraph(Paragraph(.body, "For the hall.")), .media(MediaBlock(kind: .image, asset: main.id, caption: "Done")), .paragraph(Paragraph(.body, "Ash.")),
                .gallery([MediaBlock(kind: .image, asset: one.id), MediaBlock(kind: .image, asset: two.id)]),
            ])
            $0.details.image = .init(asset: main.id)
        }
        try await library.save(id)
        #expect(await site.said().filter { $0 == "image" }.count == 3)
        let post = try #require(library.records[id]?.link?.post)
        #expect(post.content == "For the hall.\n\n![Done](\(post.image))\n\nAsh.\n\n```gallery\n![](/media/images/a/2.jpg)\n![](/media/images/a/3.jpg)\n```\n")
        #expect(post.asDrawn.content == "<div class=\"meta\"><span>Date unknown</span></div>\n\n\(post.content)")
        var alone = post
        (alone.content, alone.summary, alone.tags) = ("", "A shelf.", ["Home & garden"])
        alone.project = ProjectFacts(started: "2024", status: "Finished")
        #expect(alone.asDrawn.content == "<div class=\"meta\"><span>2024</span> <span>Finished</span> <span>Home &amp; garden</span></div>\n\n![](\(post.image))\n\nA shelf.")
        // Read back from the site, it is the same.
        library.discard(id)
        await library.refresh()
        guard case .editor(let again) = try await library.open(try #require(library.remote.first)) else { Issue.record("not edited here"); return }
        #expect(library.records[again]?.isUnsaved == false && library.records[again]?.fields.content == post.content && library.records[again]?.fields.image == post.image)
    }

    /// Before anything is saved, the preview has the photos from this device,
    /// the featured one where the page would, and once.
    @Test func itsPreviewHasPhotosThatAreOnlyHere() async throws {
        let library = try library(), id = library.newPost(isProject: true), files = PreviewFiles(store: library.store)
        let (main, other) = (try library.add(photo(), to: id), try library.add(photo(), to: id))
        library.edit(id) {
            $0.document = PostDocument(title: "Shelf", blocks: [.paragraph(Paragraph(.body, "For the hall.")), .media(MediaBlock(kind: .image, asset: main.id))])
            $0.details.project = ProjectFacts(started: "2024")
            $0.details.image = .init(asset: main.id)
        }
        let inText = files.post(library.records[id]!)
        #expect(inText.image.hasPrefix("schier-preview://") && inText.asDrawn.content == "<div class=\"meta\"><span>2024</span></div>\n\nFor the hall.\n\n![](\(inText.image))\n")
        library.edit(id) { $0.details.image = .init(asset: other.id) }
        let first = files.post(library.records[id]!)
        #expect(first.image != inText.image && first.asDrawn.content == "<div class=\"meta\"><span>2024</span></div>\n\n![](\(first.image))\n\nFor the hall.\n\n![](\(inText.image))\n")
        #expect(first.updatedAt != inText.updatedAt && files.files.count == 2)
        _ = try await library.rendered(first.asDrawn)
        #expect(await !site.said().contains("image"), "and nothing goes up for it")
    }

    @Test func aPublishedProjectIsEditedHereAndAPublishedPostIsRead() async throws {
        await site.put(SitePost(id: "prj_9", slug: "yaak", title: "Yaak", content: "An app.\n\nIt was [told of](/blog/next).\n", tags: ["Software"], image: "/static/images/projects/yaak.png", published: true, project: ProjectFacts(started: "2023", ongoing: true, website: "https://yaak.app", revenue: "$5k/month")))
        await site.put(SitePost(id: "pst_9", slug: "next", title: "Next", content: "Words.\n", published: true))
        let library = try library()
        await library.refresh()
        guard case .editor(let id) = try await library.open(library.remote.first { $0.id == "prj_9" }!) else { Issue.record("only read"); return }
        #expect(library.records[id]?.standing == .published)
        library.edit(id) { $0.details.project?.revenue = "$6k/month" }
        try await library.showChanges(id)
        let now = try #require(await site.the("prj_9"))
        #expect(now.project?.revenue == "$6k/month" && now.project?.website == "https://yaak.app" && now.image == "/static/images/projects/yaak.png" && now.content == "An app.\n\nIt was [told of](/blog/next).\n" && now.published)
        guard case .reader = try await library.open(library.remote.first { $0.id == "pst_9" }!) else { Issue.record("edited"); return }
    }

    /// A link is made from either side, and a save here changes only the ones
    /// changed here.
    @Test func linksChangedHereLeaveThoseMadeFromTheOtherSide() async throws {
        let library = try library()
        let id = shelf(library)
        library.edit(id) { $0.details.links = ["pst_a", "pst_b"] }
        try await library.save(id)
        let made = library.records[id]!.link!.post.id
        #expect(await site.the(made)?.links?.map(\.id) == ["pst_a", "pst_b"])
        #expect(library.records[id]?.details.links == nil && library.records[id]?.standing == .saved)

        library.edit(id) { $0.details.links = ["pst_b", "pst_c"] }
        #expect(library.records[id]?.standing == .unsaved)
        await site.links(made, ["pst_a", "pst_b", "pst_d"])
        try await library.save(id)
        #expect(await site.the(made)?.links?.map(\.id) == ["pst_b", "pst_d", "pst_c"])

        // An edit that says nothing of them leaves them, and so does a post's.
        library.edit(id) { $0.document = Self.document("Shelf", "Oak.") }
        #expect(library.records[id]?.fields.link == nil && library.records[id]?.fields.unlink == nil)
        let arguments = library.records[id]!.fields.arguments
        #expect(arguments["linkPosts"] == nil && arguments["unlinkPosts"] == nil && arguments["tags"] == nil && arguments["unlisted"] == nil)
        #expect(PostFields(title: "", content: "", link: ["prj_1"]).arguments.keys.sorted() == ["content", "image", "linkProjects", "summary", "tags", "title", "unlisted"])
    }

    @Test func aProjectChangedInTwoPlacesKeepsBoth() async throws {
        let library = try library()
        let id = shelf(library)
        library.edit(id) { $0.details.links = ["pst_a"] }
        try await library.save(id)
        let made = library.records[id]!.link!.post.id
        await site.webEdits(made) { $0.project?.status = "Retired" }
        library.edit(id) { $0.details.project?.status = "In progress" }
        await #expect(throws: SiteError.self) { try await library.save(id) }
        guard case .changed(let theirs)? = library.records[id]?.conflict else { Issue.record("no conflict"); return }
        #expect(Comparison(from: Said(theirs), to: Said(library.records[id]!)).fields.map { "\($0.name): \($0.from), \($0.to)" } == ["Status: Retired, In progress"])
        library.keepBoth(id)
        try await library.save(id)
        let mine = library.records[id]!.link!.post
        #expect(mine.id != made && mine.slug == "shelf-2" && mine.project?.status == "In progress" && mine.links?.map(\.id) == ["pst_a"])
        #expect(await site.the(made)?.project?.status == "Retired")

        // And an earlier version comes back with all it said.
        library.edit(id) { $0.details.project = ProjectFacts(); $0.details.tags = [] }
        try await library.save(id)
        try await library.restore(try await library.revision(mine.id, 1), of: mine.id)
        #expect(library.records[id]?.details.project?.status == "In progress" && library.records[id]?.details.tags == ["Woodworking", "Home"] && library.records[id]?.standing == .saved)
    }

    /// A site not yet brought up to date, or put back to how it was.
    @Test func aSiteWithoutProjectsLosesNone() async throws {
        let library = try library()
        let id = shelf(library)
        try await library.save(id)
        await library.refresh()
        await site.forgetProjects()
        await library.refresh()
        try await Task.sleep(for: .milliseconds(100))
        #expect(!library.hasProjects && library.trouble == nil && library.records[id]?.conflict == nil && library.remote.count == 1)
        library.edit(id) { $0.document = Self.document("Shelf", "Oak.") }
        await #expect(throws: SiteError.refused(MCPClient.older)) { try await library.save(id) }
        #expect(library.records[id]?.conflict == nil && library.records[id]?.document.plainText == "Oak.")
    }

    @Test func whatWasKeptBeforeThereWereProjectsIsAPost() throws {
        let old = #"{"slug":"","summary":"","tags":["a"],"unlisted":false}"#
        let details = try JSONDecoder().decode(PostDetails.self, from: Data(old.utf8))
        #expect(details.project == nil && details.links == nil)
        #expect(!PostRecord(details: details).isProject)
    }
}
