# The app

schier.co on an iPhone, for writing posts and projects: an app in SwiftUI with one
TextKit page for the title and the body, photos, videos and the site's own
widgets in the text, kept on the device as it is typed and saved to the site
when Save is pressed. An iPad gets the list beside the page, and the same
target builds for the Mac (Catalyst). The site is not changed by any of
this: the app is a client of the admin MCP (`src/server/mcp/server.ts`),
signed in over its OAuth.

```
SchierKit/        everything that is not a screen: the document and its
                  Markdown, the editing rules, storage, sync, the MCP and
                  OAuth. Builds for the Mac too, where its tests run.
App/              the screens; App/Editor is the page
UITests/          hands on the app in a simulator
scripts/          a local site to try it on, and the UI tests' runner
project.yml       what SchierCo.xcodeproj is made from
Signing.xcconfig  who signs it (below)
```

## Running it

iOS 26 or later; made with Xcode 27.3. Open `SchierCo.xcodeproj`, choose the
scheme `schier.co` and a simulator, and run. No signing is needed there, and
writing works at once: signing in is only for the site.

It talks to https://schier.co. A debug build can be pointed at a local site
instead, which keeps files and a sign-in of its own:

```sh
node native/scripts/local-site.mjs     # prints who to sign in as
xcrun simctl install booted native/build/Build/Products/Debug-iphonesimulator/SchierCo.app
SIMCTL_CHILD_SCHIER_SITE=http://localhost:3217 xcrun simctl launch booted co.schier.app
```

`local-site.mjs` makes a scratch database and media folder and drops them
when it stops, and no email or any other request leaves the computer.
`SCHIER_FRESH=1` starts the app with nothing in it.

After adding a file or changing `project.yml`, run `xcodegen` in `native/`
(`brew install xcodegen`) and commit the project it writes.

## On a phone

Put the team in `native/Signing.local.xcconfig`, which is not committed:

```
DEVELOPMENT_TEAM = XXXXXXXXXX
```

(the ten characters in Xcode, Settings, Accounts). Then choose the phone in
Xcode and run: it registers `co.schier.app` and signs it. The Mac build
(destination My Mac, Mac Catalyst) needs the team too, or it cannot keep a
sign-in: the keychain is only open to a signed app.

## Tests

```sh
cd native/SchierKit
swift test                                        # no simulator, no site
SITE=http://localhost:3217 VIDEO=clip.mov swift test --filter Live
                                                  # the real site, run by local-site.mjs
../scripts/ui-tests.sh <simulator udid>           # the whole app
```

The iPad's test is skipped on an iPhone and is best run on iOS 26.5: in the
27.0 beta simulator the system's own keyboard process crashes on an iPad.

`test/native.test.ts`, in the site's own `npm test`, renders the Markdown
the app writes with the site's renderer and compares what a reader would see
with what the app shows. The two sides share
`SchierKit/Tests/SchierKitTests/Fixtures/contract.json`. After changing what
the app writes, write it again with `UPDATE_CONTRACT=1 swift test --filter
contract` and run both. For many more documents than are kept:

```sh
FUZZ=20000 FUZZ_OUT=/tmp/fuzz.json swift test --filter fuzz
CONTRACT=/tmp/fuzz.json node --test test/native.test.ts
```

## How it holds together

- **The document** (`Document.swift`) is the app's own and is what is kept.
  Markdown is written from it (`MarkdownWriter.swift`) and only ever read
  back when writing it again gives the same text (`MarkdownReader.swift`),
  so a post with anything in it the app would change is read, not edited,
  with Edit on Web.
- **Editing** (`EditorText.swift`) is plain work on an attributed string:
  each paragraph says what it is, an object is one character on a line of
  its own, and undo is the document's. The text view types; everything else
  is done there.
- **Photos** (`Block.media` and `.gallery`) are one thing in the editor: an
  object with one photo or several (`EditorText.setItems`), one view
  (`MediaBlockView`) and one sheet (`App/Editor/PhotosEditor.swift`). One is
  written as an image and several as the site's gallery fence
  (`src/lib/gallery.ts`), byte for byte as the web editor's card writes it. A
  gallery with a line in it that is not a photo or video of the site's leaves
  the post to the web, as anything else does. While some of a gallery is not
  uploaded, the site has the ones that are.
- **The reader and the preview** (`PreviewPage`, `App/ReaderView.swift`) are
  the site's own HTML (`render_preview`) and stylesheet, and its own code for
  captions, galleries and the large view: `Resources/page.js` is made from
  `src/lib/appPage.ts` by `node scripts/app-page.mjs`, and
  `test/native.test.ts` fails while it is behind. A draft's photos and videos
  that are not uploaded yet are in its preview under addresses made up for
  that one look (`PreviewFiles.swift`), which only its web view answers, from
  the post's own folder. Nothing goes up, the addresses are never in the post,
  and a page with them is not kept.
- **Saving** (`Library.swift`) happens on this device by itself, within half
  a second, and on the site only when asked: `save` for a draft, and
  `showChanges` for a published post, which the screen confirms first. It
  looks at the site's copy first, and the save carries the `updatedAt` it saw
  (`update_post`'s `expectedUpdatedAt`), so the site refuses it if someone
  saved in between. What was asked is written down before asking
  (`PostRecord.attempt`), so when no answer comes the next look finds out
  whether it happened. Refreshing looks and never saves.
- **Uploading** (`Library.upload`, `MCPClient.put`) is one file at a time, each
  PUT by itself to an address `upload_image` or `upload_video` signs for it,
  since `/mcp` answers 413 to a call over 4 MB. Each path is written down as it
  comes, so a save tried again sends only what is missing. A photo goes as it
  is unless the site says it is too large; then a smaller copy of it goes
  (`UploadCopy.swift`), three tries at most, and its own file is never changed.
  One that still will not go is named by its place in the post, and holds up
  the rest only when readers would see the post without it.
- **Going back** (`Versions.swift`) is two things kept apart. Copies on this
  device (`Snapshot`, in each post's `snapshots/`) are taken while writing
  and before something is lost or replaced, thinned with age, and hold on to
  the photos they use. The site's versions are every save from anywhere
  (`list_revisions`), and restoring one keeps what is unsaved here as a copy
  first. Anything that takes the place of unsaved work goes through
  `protect`, and does not happen if that fails.
- **Projects** (`Project.swift`), the things on `/projects`, are records like
  posts, told apart by having a project's facts in their details
  (`PostDetails.project`); their tags are its categories. So all of the above
  is as true of them, and only `MCPClient` knows that the site has other tools
  for them. One kept before there were any has no facts, so is a post. Links between
  the two are saved as what changed in them here, since the other side can
  change them too (`PostRecord.take`). When one was made follows
  `src/lib/made.ts`, and both are tested against `test/made.json`.
- **A post's color** (`Accent.swift`) is one accent, and the page's palette
  is made from it here just as `src/lib/palette.ts` makes it: both are tested
  against `test/palettes.json`, so changing one means changing the other. A
  save says a color only when it changed here, empty to go back to the site's
  own; one that says nothing leaves it. What was kept before the app knew of
  colors has none written down, which means not known, never none.
- **Signing in** (`OAuth.swift`) comes back to `http://127.0.0.1`, on
  whatever port the app is listening on, since the site takes no app's own
  scheme. The token is in the keychain, for this device alone, and lasts
  thirty days, as the site has it.
- **Widgets** (`WidgetHost.swift`, `App/Editor/WidgetViews.swift`) are the
  published modules, mounted by the contract in `widgets/README.md`, each in
  a web view with no cookies, no token and no network but its own files,
  which are kept once fetched. A post keeps the settings schema of the
  version it pins, so it can be edited offline and nothing upgrades by
  itself.
