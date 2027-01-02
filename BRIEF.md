# schier.co port

Greg's personal site and blog, ported from Go (gorilla/mux, pongo2
templates, Parcel 1 frontend) to TanStack Start, modelled on Platform
Pixels' `web/` (`~/Workspace/platformpixels2/web`). This file holds the
product decisions, dated. Decisions are Greg's. Where a task conflicts with
this file, say so and stop rather than guess.

## Goals (2026-10-13)

- One stack across Greg's projects: TanStack Start, React, Prisma on
  Postgres, Tailwind 4, Railway.
- Write more. An admin MCP so posts can be drafted, edited and published
  from agents and, later, a mobile companion.
- Port first, redesign after. The port reproduces the current site's
  pages, URLs, feeds and behaviour so it can be checked against the running
  Go site. The visual redesign is a separate project on the new stack.
- Off DigitalOcean Spaces and Mailjet: images in a Railway bucket, email
  through Resend.

## Where it lives

- The new app was built in `web/` beside the Go code, then on
  2026-10-13 ("No need to keep the go site. It's in git already") the Go
  code was deleted and `web/` moved to the repo root in the same commit.
  Paths in this file written as `web/...` are now relative to the root.
- Production is the Railway project `schier.co` (workspace Schier.co),
  services Web and Postgres. At cutover the Web service builds the app
  from the repo root with Railpack; the Postgres service stays and Prisma
  takes over its schema with a baseline migration. No data moves.
- A Railway bucket `assets` is created in the project at cutover and its
  credentials referenced into the Web service as the AWS_* variables.

## Stack

As Platform Pixels' `web/`, which is the reference for layout, config and
conventions:

- TanStack Start (React 19), file routes under `src/routes`, server
  functions for admin actions, server route handlers for feeds, MCP and
  assets. Vite 8, Nitro, TypeScript 6 strict, `#/` alias for `src/`.
- Tailwind 4 via the Vite plugin, one `src/styles.css`.
- Prisma 7 with `@prisma/adapter-pg`, client generated into
  `src/generated/prisma`, migrations in `prisma/migrations`, run by
  `npm run migrate` as the Railway pre-deploy command.
- Local Postgres from `web/docker-compose.yml` on host port 5439
  (5433 is Platform Pixels', 5438 the old Go compose's).
- Markdown: unified (remark-parse, remark-gfm, remark-rehype,
  rehype-stringify) with Shiki for code blocks, rendered on the server.
  Must reproduce what the Go renderer does: headings get id anchors,
  links open in a new tab with noopener, code blocks are highlighted.
- Markdown, built 2026-10-13 (`src/server/markdown.ts`,
  `test/markdown.test.ts`): 122 of 123 published posts render identically
  to the Go site. Accepted differences: the post
  `simple-vanilla-javascript-typing-carousel` writes `&lt;span&gt;` in its
  markdown and blackfriday escaped it a second time, so the live site shows
  the entity text; the port shows `<span>` as the author meant, and the
  test exempts that post. Code blocks are highlighted by Shiki (`pre.shiki`
  with inline colours) where Go used chroma classes; the code text is
  compared and must match, the highlighting markup is not. The port's
  stylesheet therefore needs its own `pre` and `code` styles rather than
  the Go site's `syntax.css`.
- Sentry (server) and OpenPanel (page views), both off until their
  variables are set, exactly as Platform Pixels wires them.
- Tests with `node --test` against a scratch database the tests create,
  never the compose one.
- No SDKs for S3 or Resend: hand-signed S3 calls copied from Platform
  Pixels' `src/server/s3.ts`, and a Resend mailer modelled on Kabook's
  `crates/server/src/mail.rs` (plain HTTP to `https://api.resend.com/emails`).

## Data

Prisma models over the existing tables, keeping column names so the
baseline migration is a no-op on production:

- `BlogPost`: id, createdAt, updatedAt, userId, content, date, editedAt,
  image, summary, published, score, shares, slug, stage, title, unlisted,
  views, votesTotal, votesUsers, tags (text[]), donations.
- `User`, `Session`: carried over for the data; see Admin.
- `NewsletterSubscriber`: id, createdAt, updatedAt, email, name,
  unsubscribed.
- `NewsletterSend`: id, createdAt, description, key, recipients.

## Pages and routes

Every public URL the Go router serves, with the same output. Redirects it
performs (old `/tags/{tag}`, `/blog/{slug}.html`, year-month-day slugs,
`/rss.xml`) are kept. Redirects for anything dropped go in the brief
before it is dropped.

- `/` home with the five most recent posts.
- `/blog`, `/blog/page/{n}`, `/blog/tags`, `/blog/tags/{tag}`,
  `/blog/search`, `/blog/{slug}`, `/blog/rss.xml`.
- `/blog/share/{slug}/{platform}` and `/blog/donate/{slug}` counters.
- `/projects`, `/books`.
- `/newsletter`, `/newsletter/thanks`, `/newsletter/unsubscribe/{id}`,
  `POST /forms/newsletter/subscribe`.
- `/robots.txt`, `/debug/health`.
- `/media/{key}` serves stored objects (see Images).
- `/mcp` the admin MCP.
- `/login`, `/logout`, `/register` (only with `REGISTRATION=enable`), and
  `/admin` with the editor, replacing `/blog/new` and `/blog/drafts`.

Votes and donations are carried as data. Their public UI (vote button,
donate link) is ported as-is for now; dropping it is a redesign decision.

Built 2026-10-13 (`src/server/posts.ts`, `views.ts`, `rss.ts`,
`src/components/site.tsx`, the routes, `src/styles.css`, 30 tests,
`scripts/compare-sites.mjs`, `scripts/screenshots.mjs`). The RSS feed
matches Go's item for item, and 20 screenshot pairs match apart from code
token colours. Decisions taken there:

- Views, shares, votes and donate clicks bump only their counter. Go
  saved the whole post on each, which set `edited_at` to the last view
  time; that was a bug and is not copied.
- Go's "Updated {date}" notice never showed (its date parse failed); the
  port leaves it out.
- `/blog/donate/{slug}` counts a share, as Go did; the `donations` column
  is never written by the site. (Earlier wording above saying "donations"
  was wrong.)
- Posts with the same date are ordered by id as a tiebreak so a group
  never splits across pages; recommended posts with equal scores are
  newest first.
- Forms are protected by an origin check on POST instead of Go's CSRF
  token. The vote endpoint is `/api/blog/vote`.
- The old `t.schier.co` analytics script is not ported; OpenPanel takes
  over.
- Admin URLs are `/admin` (drafts and posts), `/admin/new` and
  `/admin/edit/{id}`, from `adminLinks` in `src/components/site.tsx`;
  sign-in is `/login`, sign-out `/logout`. `/blog/drafts` and `/blog/new`
  are 404.
- Favicons and images live under `/static/...` as on the Go site.

## Admin and auth

- Greg is the only author. Sign-in is the login form, as on the Go site
  (decided 2026-10-13 after cutover: "I want the login form back. That
  was just a stop gap for pp"): `/login` with email and password checked
  against `users.password_hash` (bcrypt, `$2a$10$`), a row in `sessions`
  and a seven-day httpOnly cookie holding the session id, refreshed on
  each request as Go did; `/logout` deletes the session and clears the
  cookie. `/register` exists only while `REGISTRATION=enable`, as in Go.
  The token sign-in at `/admin?token=` is removed; `MCP_TOKEN` stays the
  bearer for `/mcp` only. The `users` and `sessions` tables are therefore
  kept for good. Built 2026-10-13 (`src/server/auth.ts`, a request
  middleware in `src/start.ts` that refreshes the cookie, 16 tests).
  Decisions taken there: sign-in lands on `/admin` (Go went to `/`); a
  wrong email takes as long as a wrong password; a stale cookie is
  cleared; new hashes are `$2b$`, old `$2a$` still check; sessions never
  expire on the server, as in Go, and the 83 rows copied from production
  stay valid, so server-side expiry is a follow-up.
- The MCP at `/mcp`: streamable HTTP, stateless, bearer `MCP_TOKEN`,
  JSON responses. Tools: list posts (with drafts), get a post, create or
  update a draft, publish, unpublish, unlist, delete, render a markdown
  preview, upload an image, and send a post to the newsletter with a
  dry-run that returns the rendered email.
- Built 2026-10-13 (`src/server/postActions.ts`, `src/server/mcp/server.ts`,
  `src/routes/mcp.ts`, 15 tests). Decisions taken there, differing from
  Go: a published post's slug cannot change (unpublish first; Go silently
  kept the old slug); `editedAt` moves only when content changes (Go moved
  it on every save); publishing refuses an empty title or content; uploads
  take only `image/*` up to 25 MB; slugs turn non-Latin scripts into
  dashes where Go transliterated them; `delete_post` has no confirm step.
  Refusals are tool errors with a plain message and are not sent to
  Sentry; other failures are.
- Built 2026-10-13 (`src/routes/admin/*`, `src/components/editor.tsx`,
  `src/server/editor.ts`, `src/lib/adminFns.ts`,
  `src/routes/api/admin/upload.ts`, 11 tests, `scripts/editor-check.mjs`
  as the reusable browser check). Decisions taken there: admin pages
  answer the site's 404 page without the cookie; logout without a cookie
  is a 404, with any cookie it clears it; the date field is UTC; Save,
  Publish, Unlist and Send save unsaved changes first; Cmd-S saves and
  leaving with unsaved changes asks; there is no autosave (Go had none);
  an uploaded image's alt text is its file name, as in Go. Shiki renders
  github-light and github-dark with CSS variables, so dark mode needs no
  inversion. The admin tests reach Start's request store through its
  internal `tanstack-start:event-storage` symbol, which an update could
  change.
- The editor page: the current one is a custom CodeMirror-ish setup in
  `frontend/editor`. Port its behaviour (markdown textarea, live preview
  via the render endpoint, image upload, publish and unlist actions) as a
  plain React page. No need to keep its code.

## Images (2026-10-13)

- Railway buckets are private, so the site serves images itself:
  `/media/{key}` (was `/assets/`; renamed 2026-10-13 because Vite emits
  the site's own build files under `/assets/`) fetches the object from the bucket and returns it with
  its content type and `Cache-Control: public, max-age=31536000, immutable`.
  Keys are what they were in the Space: `images/...`, `avatar/...`,
  `other/...`.
- New uploads go to `images/a/{unix}{ext}` as before and posts reference
  them as `/media/images/a/...`.
- `scripts/migrate-assets.mjs` moves everything off DigitalOcean. It lists
  the Space `schierco` (endpoint `nyc3.digitaloceanspaces.com`, DO_SPACES_*
  credentials) under `images/`, `avatar/` and `other/`, copies each object
  to the bucket with its content type, skipping ones already present with
  the same size, then rewrites every post's `content` and `image` from
  `https://schierco.nyc3.cdn.digitaloceanspaces.com/` and
  `https://schierco.nyc3.digitaloceanspaces.com/` to `/media/`. Idempotent;
  prints what it did; `--dry-run` only reports. `db-backups/` (951 stale
  20-byte files) is not copied.
- The Space stays up for a while after cutover for inbound links from
  elsewhere, then Greg deletes it.
- Local development needs no bucket (2026-10-13, "I want dev to be very
  fast"). Object storage sits behind one small interface,
  `src/server/storage.ts`, with two backends: the Railway bucket when the
  AWS_* variables are set, else a directory on disk, `ASSETS_DIR`
  (default `web/.media`, gitignored). `/media/{key}` and uploads use
  whichever is configured. In dev, a key missing from the directory is
  fetched once from `ASSETS_FALLBACK_URL` if set (the Space's CDN while it
  lives) and saved to the directory, so real posts show their images on
  the first visit without a copy step. `railway dev` does not emulate
  buckets (its generated compose holds only the Postgres service), so this
  is the local story.
- Built 2026-10-13: the route, `uploadImage`, and
  `scripts/migrate-assets.mjs`. Decision taken there: if any object fails
  to copy, the script does not rewrite posts, so no post ever points at an
  image the bucket lacks; a second run finishes the job.
- Postgres stays the only database, locally too. SQLite would mean a
  second dialect (the `tags text[]` column, the baseline migration, the
  scratch-database tests) for no speed the local container does not
  already give.

Space contents on 2026-10-13: images/ 273 objects 259 MB, avatar/ 5,
other/ 5, db-backups/ 951 (6 MB, not needed).

## Newsletter (2026-10-13)

- Subscribers and sends stay in Postgres as they are.
- Mailjet goes. Email is sent through Resend's HTTP API from `MAIL_FROM`
  (a verified subdomain, to be set up in Resend), with replies to Greg's
  address. With no `RESEND_API_KEY` the email is logged, not sent, so
  local runs and tests need no key. Tests use a recording fake.
- Two emails, as plain functions returning text and HTML: welcome on
  subscribe, and new post. Keep them minimal; Greg wants to rework what
  the newsletter sends, so they only need to be correct, not final.
- Sending a post is an admin action (editor button and MCP tool). A
  `NewsletterSend` row with key `post:{slug}` prevents a second send, and
  so do the Go site's old rows keyed by post id. As in Go, only a post
  dated within the last 24 hours can be sent, so publishing a post must
  set its `date` to now (Go set it at creation; the new publish action
  sets it at publish). A test send to one address is recorded under a
  `TEST:` key and does not block the real send.
- Built 2026-10-13 (`src/server/mail.ts`, `emails.ts`, `newsletter.ts`).
  Decisions taken there: a welcome goes only to a new subscriber, not on
  re-subscribe; a failed welcome is logged, not an error to the
  subscriber; addresses match case-insensitively; the send row is written
  before the first email so two sends cannot overlap, and is deleted if
  every email failed so the post can be sent again.

## Editor (2026-11-09)

- The body is CodeMirror 6 with markdown and GFM, replacing the textarea.
  The syntax marks always stay visible, on every line; the text is styled
  around them: headings larger by level, bold and italic drawn, inline
  code and fenced blocks on a faint ground, links coloured, list marks and
  quotes dimmed, in the site's colours and its dark mode. The whole body
  stays in the mono face, as the textarea and the mockup have it (16px on
  a phone, so iOS does not zoom). Spelling is checked.
- The keys stay as they were: Tab inserts a tab, or indents the selected
  lines two spaces; Shift-Tab takes that back; Enter keeps the indent and
  continues no list; Cmd-S saves; Escape leaves full screen. Undo is
  CodeMirror's history, and an inserted or replaced image is one step of
  it.
- An image alone on its line shows its thumbnail, alt text, size and
  Replace under the line. An upload shows the local file dimmed with a
  running bar, and its markdown goes in only when the upload is done, so a
  save mid-upload stores no placeholder. An image inside a paragraph gets
  nothing.
- The preview stays server-rendered half a second after typing stops, and
  scrolls to the heading the cursor is under.
- Layout follows the mockup's breakpoints. 1200 wide and up: the site's
  nav, the title, Other Fields folded (saying what is in it), then body
  and preview side by side filling the window, each scrolling on its own,
  with the buttons under the body held on screen. 1000 to 1199: the same
  without the nav. Below 1000: one pane, with the way back and the state
  at the top and a bar at the bottom holding Preview or Write and Image on
  the left, Publish and Save on the right, riding above the on-screen
  keyboard. Write and Preview is that one control, not also in the top
  bar. Unlist, View, Delete and the newsletter move into Other Fields,
  which opens as a sheet; a refusal floats above the bar. (The bottom bar
  is replaced by one bar at the top on 2026-12-06; see below.)
- The newsletter's status and buttons live in Other Fields at every size.
  The editor pages have no footer.
- The admin installs as an app: its own manifest (start `/admin`,
  standalone, the site's favicons and colours) and the iOS tags, on the
  admin's pages only; the public pages keep the site's manifest. No
  service worker; offline is not a goal.
- Nothing is lost: every change is kept in the browser's local storage
  under the post's id (one key for a new post) until a save succeeds. On
  opening, a kept copy that differs from the server's is offered with
  Restore and Discard, never restored silently (since 2026-12-28 also one
  older than the server's last change; see Saves and versions). This
  replaces "there is no autosave" above.
- Left for the widget round: the widget card, the picker, Insert widget,
  fence rendering and the slash command. (Built in that round; see
  Widgets.)

Phone fixes (2026-12-06), after editing a long draft with about 20 photos
on an iPhone:

- One pane (below 1000 wide: phones and an iPad upright) has one bar, at
  the top, and none at the bottom: the way back, the post's state, Write or
  Preview, Insert widget, Image, Other Fields, Publish (or Unpublish) and
  Save. On a phone they are icons with Save the one word ("Save", "Saved",
  "Saving…", "Create") and the state in small letters, in one row at 375
  wide, each at least 40 by 40; on an iPad the way back, Write or Preview
  and Publish carry their names too. Other Fields is no longer a row under
  the title there; its button in the bar puts the keyboard away and opens
  the sheet. Two panes are as they were.
- The editor on one pane is a fixed box the size and place of what the
  window shows, measured from `visualViewport` (`--view-h`, `--view-top`),
  so with the keyboard up it ends at the keyboard. The bar is its first
  part; under it the title, the body or the preview scroll on their own,
  up and down only; the page itself never scrolls. When the keyboard comes
  up over the cursor, the body brings it back into view. The sheets (Other
  Fields, the widget picker) and the refusal are placed in that box, so
  above the keyboard; a refusal floats just under the bar. The keyboard
  height (`--kb`) is no longer tracked.
- Nothing in the body is ever wider than it: CodeMirror's content no
  longer grows to its widest unbreakable part, and an image's row
  (caption, size, Replace) is as wide as its thumbnail (at least 15rem,
  at most the column) with the caption cut short. This was the sideways
  scrolling, and the zoom changing as such rows came into view. Pinch zoom
  stays allowed.
- Every image and video line is one fixed height from the moment it is
  drawn, uploading, loaded, processing or broken (188px: the thumbnail
  144px tall, plus its row, in pixels at every width since the site's root
  size changes at 600 wide), and CodeMirror is told that height, so
  scrolling a long post, or turning the phone, never moves the text as
  pictures load. The
  thumbnail is as wide as the picture's shape once known (from the media
  table, or the picture itself), a grey 4:3 until then; a small picture is
  not enlarged.
- Checked by `scripts/editor-check.mjs` with a long post
  (`scripts/long-post.mjs`) in Chromium and WebKit at 375 and 430 wide and
  an iPad upright, and on the iOS Simulator's Safari with the keyboard up.

## Widgets (2026-11-09)

Interactive demos inside posts, first round. `widgets/README.md` is the
contract for whoever writes one.

- A widget is a folder `widgets/<name>/`, a project of its own: its own
  `package.json`, lockfile and build, making one ES module (`index.js` in
  its output folder, with any assets it loads relative to
  `import.meta.url`). The site never installs or builds widgets: their
  `node_modules` and `dist` are gitignored, the site's `tsconfig.json`
  excludes the folder and Tailwind does not scan it, so the Railway build
  is unaffected.
- `widget.json`: id (the folder's name), name, description, build command,
  optional watch command, output folder, a size hint (`aspectRatio` or
  `height`) and the props schema, the site's own: key, label, optional help,
  default, and a type of `enum` (options with labels), `number` (min, max,
  step, unit), `boolean` or `string`. Checked by `checkWidgetJson`
  (`src/lib/widgets.ts`).
- The module exports `mount(element, { props })` returning
  `{ update(props), destroy() }`. It draws into a plain element (no iframe,
  no shadow DOM), keeps its styles under its own class and uses the site's
  CSS variables, which follow its light and dark themes. The types are
  `src/lib/widgetContract.ts`; each widget keeps an exact copy at
  `src/contract.ts`, and a test checks the copies match.
- Publishing is `npm run widget:publish <name>`
  (`scripts/widget-publish.mjs`): the widget's own `npm ci` and build, the
  next version (an integer from 1, one past the highest in the manifest or
  in storage), the output uploaded under `widgets/<name>/<version>/` through
  the site's storage (the bucket with the `AWS_*` variables, else
  `ASSETS_DIR`, in `src/server/storage.ts`'s layout), and the version
  recorded in the committed `widgets/manifest.json` with its date, files, a
  sha256 of the files and its whole `widget.json`. A version already in
  storage is refused: versions are immutable. `widgets/` is a storage key
  prefix, served at `/media/widgets/...` with the immutable cache header.
  One bucket serves dev and prod; production knows only the committed
  manifest.
- Decided in the build: a version published to the directory rather than
  the bucket is marked `"storage": "disk"` in the manifest and production
  ignores it, so a dev publish committed by mistake never points readers at
  a missing file; the script says so when it happens. On disk a version is
  claimed by making its folder, so two publishes at once cannot both take
  it; the bucket has no such claim here, so there the check is a listing,
  which two publishes of one widget in the same moment could both pass.
- A post pins one with a fence, ```` ```widget hello@1 ````, props as
  `key: value` lines read against that version's schema. An unknown key or
  a bad value falls back to the default and is listed on the editor's card;
  nothing throws. `src/server/markdown.ts` renders it as a `div.widget`
  carrying the pin, the module's address and the props, sized by the size
  hint, holding "Interactive demo: open on the site" linked to the post,
  which is what the feed shows (posters come later).
- The post page and the editor's preview mount widgets with
  `src/lib/widgetMount.ts`, loaded only when the post has a placeholder: a
  dynamic import per module address, once however often the post uses it.
  A preview re-render keeps a widget whose module did not change, moving its
  element into the new HTML and calling `update`. A fence naming a widget or
  version there is not shows the reason to the admin and the fallback to
  readers; a widget that fails to load or throws does the same.
- Dev versions: `<name>@dev`, on the dev server only, loads the local build
  from `/__widgets/<name>/` (a Vite middleware in `vite.config.ts`, so no
  such route exists in a production build, where a dev pin renders the
  fallback). `npm run widget:dev <name>` installs and runs the widget's
  watch; `/__widgets/events` tells open pages when a build changes, and they
  mount the new one with the props they had.
- Prepare for publish, in the editor on the dev server when the post has
  dev pins: lists them, publishes each through `publishWidget`, and repins
  the fences in one undoable change. Publishing a post refuses a dev pin, a
  version not in the manifest, or a widget fence with no pin
  (`publishPost`, so the editor and the MCP both refuse), with the fences
  found as the renderer finds them (in lists and quotes too). Decided in
  the build: saving new content to a post that is already published is
  refused the same way (`updatePost`), since its readers get it at once; a
  draft saves with any pin.
- The editor (after the mockup on the branch `stetta/tk_mw9rgdpu86gx556o`,
  `design/editor/`): a widget fence is a card, a CodeMirror block
  decoration hosting a React portal (`src/components/editor/widgetCard.tsx`).
  Closed: the name, the pin, the description and the settings in a line,
  with Edit and source. Open: a version control (published versions, and
  dev on the dev server), a form from the pinned version's schema (an enum
  of up to four short options is a segmented control, else a select; a
  number is a field with a slider; a boolean a toggle; a string a text
  field), and the fence's text folded under it with Edit it as text, which
  shows the fence as lines again with "show the card" to go back. Every
  form edit is a transaction on the fence's text, changing only the line
  it touches, and Cmd-Z and Cmd-Shift-Z inside the card are the body's undo
  and redo. Posters are not in this round, so the card has an icon where
  the mockup has one.
- The picker: Insert widget beside Upload image (and + in the phone's bottom
  bar), or a `/` alone on a line. It lists the manifest's widgets at their
  latest version and, on the dev server, the local folders as `@dev`, and
  inserts the fence with every default on lines of its own (in place of the
  slash). A popover under the line on two panes, a sheet on one. The
  mockup's "in N posts" count is left out.
- The MCP has `list_widgets`: each published widget's name, title,
  description, versions, latest version, its props schema and an example
  fence.
- The first widget is `widgets/hello`, Hello shapes: a row of bars, dots or
  diamonds to click, with count (number), shape (enum), animate (boolean)
  and caption (string), built with esbuild, its one dependency.
- Decided in the build: the editor's `<head>` moved to
  `src/components/editor/head.ts`. The admin routes imported it from the
  editor's module, which put the whole editor in the chunk every page loads;
  now the editor, its card and the widget loader load only on the editor's
  pages, and a post with no widget loads no widget code. The body's bar
  shows its three buttons as icons alone when the pane is under 640px wide.
- Not in this round: posters and screenshots, image resizing, variables
  shared between widgets, self-hosted fonts, the content architecture,
  widget analytics.

## Responsive images and video (2026-12-06)

For the woodworking posts written from phone photos and videos: images in
sizes to fit the reader, uploads made safe, and video. Built 2026-12-06
(`src/lib/media.ts`, `src/server/images.ts`, `media.ts`, `variants.ts`,
`video.ts`, `uploads.ts`, the media route, `src/routes/api/admin/media.ts`,
`src/routes/api/upload/video.ts`, the `media` table, `test/media.test.ts`,
`scripts/media-check.mjs`).

- Variants: `/media/variants/{key}/{width}.{format}`, the storage key
  itself, made from the stored image `{key}` on its first request, kept
  under the new `variants/` prefix (wipe it and they are made again) and
  served immutable. Widths 320, 640, 960, 1280, 1920, 2560; any other is a
  404, never made. Formats WebP and the original's own as the fallback
  (JPEG `.jpg`, PNG `.png`; a still GIF falls back to PNG, a WebP has WebP
  only); any other format is a 404. Nothing is made larger: a width over
  the image's is made at the image's own width when it is the smallest
  listed width that holds it, and a wider ask is a 301 to that one, so no
  copy is kept twice. An animated GIF or WebP, an SVG, an image that cannot
  be decoded and one over 50 megapixels are a 302 to the original.
- The server is protected: sharp runs one job at a time (a queue shared by
  variants and uploads, 200 waiting at most, then a 503 with Retry-After),
  two threads, no libvips cache; two asks for one variant share the work;
  a source over 50 megapixels is not decoded.
- What is known of each file is the `media` table (a migration: the
  pre-deploy `npm run migrate` makes it): key, kind, format, width, height,
  animated, status, and for a video its poster, its private upload, length
  and why it failed. An upload is recorded when stored. An old image (the
  273 from the Space) is probed the first time a post shows it: the first
  256 KB, or the whole file for a GIF or WebP or when that is not enough,
  read once and the answer kept, an undecodable one as `unreadable`. A
  page waits 1.5 seconds for probes at most (making a variant waits for
  its source's probe); the rest finish in the
  background and the post shows those images plainly until then. A missing
  image, or storage failing, is not recorded and is tried again after ten
  minutes.
- In a post (`src/server/markdown.ts`, given the table as `media`): an image
  the site keeps is a `<picture>` with a WebP `srcset` and an `<img>` in its
  own format with its `srcset`, `sizes` for the column (the window less the
  container's padding, at most 684px), `width` and `height`, and
  `loading="lazy"` on every image after the first. The stylesheet keeps the
  ratio while fitting it to the column and 60% of the window's height, so
  nothing moves as images load. An image hosted elsewhere is as it was; one
  never read is the plain `<img>`. Without `media`, the renderer draws what
  the Go site drew, which is what `test/markdown.test.ts` compares. The
  post page's captions (`src/lib/captions.ts`, shared with the editor's
  preview) move a `<picture>` whole into its figure.
- The feed gets one copy 960 wide in the image's own format, with no
  `srcset`, made absolute as before; it does not wait for probes, so an
  old image never seen goes out plain once. The newsletter's email carries no
  post images (only the summary), so it is unchanged. The social card
  (`og:image`) is the copy 1280 wide (or the image's own width when
  smaller) in its own format, and is now absolute.
- Uploads (the editor, and the MCP's `upload_image`): a JPEG, PNG, still
  WebP, TIFF, AVIF, HEIC or HEIF is decoded and written again with no
  metadata at all (GPS, camera, everything), its EXIF rotation baked in,
  converted to sRGB, and at most 4000 pixels on its long side (JPEG quality
  90). HEIC and HEIF become JPEG: sharp's prebuilt libvips cannot decode
  HEVC, so they are decoded by `heic-decode` (libheif compiled to
  WebAssembly, needing nothing installed) and encoded by sharp; so do TIFF
  and AVIF. A GIF, an animated WebP and an SVG are kept as they came; a
  file no image reader knows is kept as it came with no size; a TIFF of
  several pages becomes a JPEG of its first. A photo that cannot be
  decoded is refused (422). Uploads of 120 megapixels at most are decoded,
  a HEIC's size read from its header before it is. With the image queue
  full, an upload is a 503 to try again. Images stay at 25 MB.
- Keys are never reused now: variants are kept by the original's key and
  served immutable, so a second upload in the same second gets
  `images/a/{unix}-2{ext}` rather than replacing the first. (Changes the
  2026-10-13 decision that the second replaced the first.)
- Video: the editor's Upload control, paste and drop take MP4, MOV and
  WebM up to 500 MB, sent as the request's body (not a form) with a real
  progress bar; the server streams it to a scratch file, never into memory,
  and keeps it privately, location and all, as
  `video-sources/{unix}-{hex}{ext}`, a prefix `/media/` refuses. In the
  background, one at a time, at the lowest priority (`setPriority` 19, four
  threads), ffmpeg makes `video/{id}.mp4`: the first video and audio
  streams, rotated upright, fitting 1920 by 1080 (1080 by 1920 upright),
  never enlarged, H.264 High 8-bit 4:2:0 at CRF 23 with AAC 128k stereo,
  `+faststart`, every bit of metadata and every other stream dropped; an
  HDR source (an iPhone's HLG, or PQ) is tone-mapped to SDR, and if that
  filter fails, converted plainly. The poster is ffmpeg's most
  representative of the first 30 frames, cleaned as a photo, at
  `video/{id}.jpg`, recorded as an image so it has variants. A conversion
  a restart cut short is picked up the first time the site looks at media
  after it starts; one taking an hour is stopped. The upload is kept after
  conversion so it can be converted again; nothing deletes it yet.
- ffmpeg is `ffmpeg-static`'s binary (ffmpeg 7.0.2 for Linux x64, with x264
  and zimg), fetched by its install script during `npm ci`, so Railway
  needs no change; `FFMPEG_PATH` overrides it. Checked in a `node:24`
  Debian container for linux/amd64 with nothing installed: sharp, HEIC
  decoding, and a tone-mapped H.264 transcode all work.
- In markdown a video is an image: `![caption](/media/video/{id}.mp4)` is a
  `<video controls playsinline preload="metadata">` with its poster (1280
  wide), `width`, `height` and the caption under it;
  `![caption](/media/video/{id}.mp4 "loop")` is a muted clip that plays
  itself on a loop with no controls. Until it is converted a reader sees
  nothing where it goes and the admin a dashed line saying it is
  processing. Decided: a video whose conversion failed is also nothing to
  a reader (no broken player, no still), and the admin's line says why and
  to upload it again. A `/media/` video the table does not know is a plain
  player. The feed shows its poster linked to the post. Range requests
  serve seeking; checked playing and seeking in Chromium and WebKit.
- The editor: an image line's thumbnail is its 320-wide WebP copy, with
  its real size from `/api/admin/media`; a video line shows its first
  frame while uploading, then "Processing…" (asked again every five
  seconds), then its poster with a play mark and its size and length, or
  "Conversion failed" with the reason. The social image field's thumbnail
  is the small copy too.
- The MCP: `upload_video` gives an address, signed with `MCP_TOKEN` and good
  for an hour, to PUT the file to (`curl -T`), since a tool call cannot
  carry 500 MB; `video_status` says whether it plays yet. `upload_image`
  cleans as the editor's upload does.
- Old originals in the bucket are not rewritten. Whether they carry GPS
  is not known: only 6 of the 273 are on the Mac (PNG screenshots, no
  EXIF); six posts use JPEGs from the Space.
- Not in this round: widget posters, self-hosted fonts, a gallery or
  lightbox, AVIF. (The gallery and the large view came on 2026-12-07; see
  below.)

## Gallery, media tray and large view (2026-12-07)

How a gallery looks on the page, its arrows and counter, and what the large
view goes through changed on 2026-12-31: see Peek galleries below.

For short posts written from phone photos: a post shows only the photos the
story needs, the rest are kept with it, and the non-essential ones are
grouped. Built 2026-12-07 (`src/lib/gallery.ts`, `lightbox.ts`,
`galleryView.ts`, `src/server/postMedia.ts`, `takenAt.ts`,
`src/components/editor/mediaTray.tsx`, `galleryCard.tsx`, the `post_media`
table, `test/gallery.test.ts`, `scripts/gallery-check.mjs`).

- A gallery is a fence, ```` ```gallery ````, holding image lines, one per
  line, each with its caption as alt text; a video is written as an image,
  as everywhere. A blank line is nothing; any other line is left out and the
  admin is told which (a notice above the gallery on the post and in the
  preview); nothing throws. `gallery` with anything after it is a code block.
- On the page (`src/server/markdown.ts`): one item wide in the column, a
  strip the browser swipes and snaps by itself (no script needed). Every
  item sits in one frame shaped by the tallest known item (between 3:4 and
  2:1, at most 70% of the window's height), each fitted inside it whole, its
  caption under it; the line under the frame is in the HTML from the start
  and gets its arrows and the "3 of 12" counter from
  `src/lib/galleryView.ts`, so nothing moves as photos load or the script
  runs. Images are the same `<picture>` and variants as elsewhere. Decided:
  the first item counts as the post's next image (eager only when it is the
  post's first), every other item is lazy. A video plays in place with its
  controls; one swiped away pauses (a muted loop plays again when back). A
  video not converted yet is left out for readers.
- The feed shows the first item (a video's poster, linked) and "11 more
  photos on the site" linked to the post. The newsletter's email has no post
  body, only the summary, so it carries no gallery; the summary leaves a
  gallery's captions out.
- The large view (`src/lib/lightbox.ts`): no framework, loaded at the first
  tap. On a post a tap or click on any photo (not a linked one, not a widget's)
  opens it over the page at a size for the screen (the variants' `srcset`,
  sized to the window; a photo never measured is its 1920 copy, never the
  original); a swipe (the browser's own scroll snapping), the arrow keys or
  its buttons step through every photo of the post in order; a tap outside,
  Close, Escape or a swipe down closes it. Focus is kept inside and goes back
  after; the page behind does not scroll; pinch zoom is left to the browser
  (a swipe down while zoomed does not close). Videos are not opened on a
  post. A post with no photos loads neither script; one with photos loads
  the gallery's only if it has a gallery and the large view's only at a tap.
- In the editor a tap on a photo's or video's thumbnail opens the same view
  through the post's media in document order (videos play there), without
  focusing the editor, moving the cursor, scrolling or raising the keyboard
  (the thumbnail takes the press itself). On a computer, focus goes back to
  the body after if it was there; on a touch screen it does not, so the
  keyboard stays down. Replace and the rest of the row work as before.
- The media tray: `post_media` (post, key, position, when attached), and
  `media.taken_at`, read from the upload's metadata before it is stripped
  (EXIF DateTimeOriginal at its offset, else as UTC; a video's QuickTime
  creation date) and nothing else of it. Decided: the time taken is the
  file's, so it is on `media`, where any post that attaches the file finds
  it. Uploads from a post's editor (paste, drop, Replace, the tray, the
  social image) and the MCP's `upload_image` and `upload_video` with a post
  are attached. What the body shows is attached when the post is saved and
  when its tray is listed, so taking a line out leaves the item in the tray,
  with no backfill. Detaching deletes the link only, never a file, and one
  the body still shows is refused (it would be back at once). Deleting a post
  deletes its links. Order: the time taken, else when attached.
- A new post has no id: decided, its tray shows what its text shows and
  holds its own uploads in the page; the first save attaches both. Uploads
  held by a new post that is never saved are left in storage unattached.
- The editor: the Image button opens the tray (a sheet on one pane, a
  popover under the button on two); no new button. Upload takes several
  files, each with its progress, and keeps them in the tray (closing the
  tray does not stop them). Tiles in the order taken, a tick on what the
  text shows; a tap puts one at the cursor as an image line of its own (no
  keyboard on a phone); Select picks several, in order, for Insert gallery,
  or Remove (detach; not offered for what the text shows); a press held on a
  tile, or its small button, opens it large. Paste and drop into the text
  insert directly as before.
- A gallery fence is a card (block decoration, React portal, every edit a
  transaction on the fence, so undo works): its kind and count, Add (the
  tray, adding to this gallery), source (the fence as text), a strip of
  thumbnails, and under it the chosen item's caption, Move earlier, Move
  later, Open large and Take out (it stays in the tray). A mouse can drag a
  thumbnail to another place. One fixed height, 212px, so scrolling never
  moves the text.
- The MCP: `upload_image` and `upload_video` take an optional `post` (a
  video's upload address carries it, signed); `list_post_media` (path, kind,
  size, bytes, taken time, whether the post shows it, a video's status),
  `attach_media` (refuses a path the site has no file for) and
  `detach_media` (refuses one the content shows).
- Checked by `scripts/gallery-check.mjs` (Chromium and WebKit at 375, an
  upright iPad and a desktop), `editor-check.mjs` and `media-check.mjs`, and
  with real touches in a throwaway XCUITest on an iOS Simulator of its own:
  a gallery swiped, the large view opened, swiped, closed by a swipe down and
  by Close on a post, and opened from an editor thumbnail with no keyboard.
- Loading (2026-12-07): a photo of known size shows a shade off the page
  (`--gray-200`) while it loads, after 0.15s so a cached one never flashes,
  none for formats that may be transparent. With script, a gallery's photos
  load only the one shown and those either side once it is in view (the
  stylesheet holds the rest back); without script, lazy loading as before.
- Not in this round: a public strip of a post's unused media, widget
  posters, fonts, projects, series or post kinds, changes to existing posts.

## Newsletter protection (2026-12-08)

An audit found about 185 of 344 subscribed addresses were a bot's: it
posted strangers' real addresses to the signup form so the welcome email
would flood their inboxes (about one signup every 19 minutes, from
2026-09-30, still trying about nine times a day). The form took a bare
POST with anything containing `@`, had no rate limit or confirmation, and
re-subscribed people who had unsubscribed. Decided ("Sure do it"):

- Confirmed opt-in. A signup makes a pending subscriber and sends one
  short confirmation email (what it is, the link, that ignoring it does
  nothing; nothing from the form, not even a name). The link's page shows
  “Confirming your subscription…” and runs Turnstile on the active page
  (2026-12-15). Only a same-origin POST with a fresh, server-verified
  `newsletter-confirm` action subscribes the address. Fetching or preloading
  the link alone changes nothing. Verification needs JavaScript and can
  be retried. With both keys absent the manual Confirm button stays.
  The welcome email is gone (replacing "welcome on subscribe" above).
  The confirmed page is the welcome. Pending signups never get the
  newsletter and are deleted a week after their latest confirmation
  email, lazily whenever the list is
  read or written (there is no scheduler in the app). The form's answer is
  the same whatever the address's state.
- Everyone already on the list counts as confirmed: the migration adds
  `pending` defaulting to false and changes no existing row. Removing the
  spam addresses is Greg's separate decision.
- No silent re-subscribe: an address that unsubscribed is sent a
  confirmation like anyone else and returns only by confirming.
- Cloudflare Turnstile on the form, verified on the server, configured by
  `TURNSTILE_SITE_KEY` (public, given to the page by the root loader at
  run time, so no rebuild) and `TURNSTILE_SECRET_KEY`. Only omitting both
  skips the check (dev, tests). Either key alone blocks both forms.
  With both keys set a signup without a good token, or one Cloudflare
  cannot be asked about, is refused. On signup the script loads only when
  a subscription form is focused or comes within 200px of the screen.
  The widget is unseen unless Cloudflare wants a click. The site sends
  no Content-Security-Policy, so none needed changing. To check confirmation
  with test keys use `scripts/signup-check.mjs`. The dummy secret omits the
  action, so the check supplies it on its throwaway server only.
- The form needs a same-origin `Origin` (a missing one is refused), one
  plausible address (at most 254 characters, one `@`, no control
  characters, spaces, commas, semicolons, quotes or angle brackets, a
  dotted domain), and keeps the honeypot and case-insensitive matching.
- Throttles, in Postgres (`newsletter_signups`, a week of rows): one
  confirmation email per address per 24 hours, five per client IP per
  hour and twenty site-wide per hour. Signups are taken one at a time under
  an advisory lock so a burst cannot pass a cap. Held signups get the same
  answer, nothing sent, and a log line with the address masked. The client
  is `X-Real-IP`, else the last `X-Forwarded-For` entry.
- Unsubscribe links, old ones included, open a page with an Unsubscribe
  button; the change happens on its POST. Newsletter emails carry
  `List-Unsubscribe` (the same page's address) and
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click`; that page takes the
  one-click POST from the mail provider with no Origin.
- Resend's webhook at `/api/webhooks/resend`, signed as Svix signs
  (`RESEND_WEBHOOK_SECRET`; without it every call is refused, 503). A hard
  bounce (`email.bounced` whose bounce type is not Transient or
  Undetermined) or a complaint (`email.complained`) suppresses the
  address, keeping the first reason and time; a soft bounce is counted.
  Suppressed addresses get no newsletter and no confirmation email. A
  suppressed pending signup is not deleted after its week, and a bounce or
  complaint for an address with no row makes a suppressed one, so a
  reported confirmation is never sent again.
- No phantom sends: with no `RESEND_API_KEY` a send (test sends too) is
  refused with a plain reason in the editor and in `send_newsletter`, and
  nothing is recorded; dry runs work. `newsletter_status` reports
  `mail.configured` and counts confirmed, pending, unsubscribed and
  suppressed apart. A send goes to subscribers who are confirmed, not
  unsubscribed and not suppressed.
- Built 2026-12-08 (`src/server/newsletter.ts`, `turnstile.ts`,
  `resendWebhook.ts`, the routes under `src/routes/newsletter` and
  `src/routes/api/webhooks`, migration `20261208120000_newsletter_protection`,
  `test/newsletter.test.ts`, `test/signup.test.ts`, and
  `scripts/signup-check.mjs` as the browser check).

## OAuth for the MCP (2026-12-27)

So `https://schier.co/mcp` can be added to an app by signing in and
allowing it, with no token to copy, as on Yaak. This adds to the
2026-10-13 decision that `MCP_TOKEN` is the bearer for `/mcp`: it still is,
unchanged, beside this. README.md says how to connect an app and take its
access away.

- The one account there is is the owner, and there is no list to set up.
  The site had no admin distinction (anyone signed in is the admin), so
  `users.owner` is new: the migration marks the account when there is
  exactly one, and nothing in the app marks another. An account made later
  cannot give or use MCP access. It is checked when the consent page is
  drawn, when it is answered, at the exchange and on every MCP request.
- On by itself with an owner and a `BASE_URL` that is https (or localhost);
  `MCP_OAUTH=disable` (anything but `enable`) turns it off and ends every
  app's access. A fresh database has no owner, so it is off there. `/mcp` is
  a 503 only when both ways in are off.
- The flow is the MCP specification's: `/mcp`'s 401 names the protected
  resource metadata, that names the authorization server's, then
  `/oauth/register`, `/oauth/authorize`, `/oauth/token` and `/oauth/revoke`.
  One scope, `admin:mcp`, and one resource, `/mcp`. Every address comes from
  `BASE_URL`, never the request.
- Anyone can register an app, which gives it nothing: ten an hour per
  address and a hundred in all, and one nobody allowed is deleted after a
  week. Redirect URIs are https, or http on this computer, and must match to
  the letter (but for a local one's port, RFC 8252). Apps' own schemes
  (`cursor://`) are refused, as on Yaak.
- A request that is not in order is answered on the site and never sent on
  to the app's address, since anyone could register one and use the site to
  redirect people.
- The consent page names the app (which chose its own name), the account,
  what the app could do and the whole address it goes to. Allow and Deny are
  taken only from that page (its Origin and a token made from the session
  and the request), and no other site can frame it.
- A code lasts five minutes and works once, for the app, address and
  resource it was made for and with its PKCE verifier (S256 only); one that
  comes twice ends the access it gave. An access token lasts 30 days, with
  no refresh token: the app asks again. Both are kept as hashes only.
- `upload_video`'s address is signed for the app's access when it came by
  OAuth, so it needs no `MCP_TOKEN` and stops when the access does.
- Built 2026-12-27 (`src/server/oauth.ts`, `src/routes/oauth`,
  `src/routes/[.]well-known`, migration `20261227120000_mcp_oauth`,
  `test/oauth.test.ts`).

## The app (2026-12-28)

An app for writing posts on an iPhone, instead of the PWA imagined under
Later. In `native/`; `native/README.md` says how it is built and why.

- Quiet, after Bear and Things: the title and body are one page, controls
  are one bar over the keyboard, and publishing is behind one button. No
  Markdown to know, though typing `## ` or `- ` works and disappears.
- For new posts. Older ones, and any with something in it the app would
  change by saving, are read there and edited on the web. A simple draft
  from the web opens to be edited, since saving it changes nothing.
- Writing never needs a connection or a sign-in. Drafts save themselves to
  the site (until the same day; see Saves and versions); nothing readers see
  changes by itself, and the newsletter is a step apart from publishing.
- When a post changed in both places nothing is saved until the writer
  chooses; keeping both is the first choice.
- It signs in over the OAuth above, unchanged, coming back to a loopback
  address. The one addition to the MCP is `update_post`'s optional
  `expectedUpdatedAt`, which refuses to save over what was saved since.
- Widgets run in the page from their published files, set with native
  controls made from their schema, and stay on the version they were added
  at.
- Not in this round: galleries (they came on 2026-12-31; see below), the
  camera, social image picking outside the post, a send to one address, and
  the App Store.

## Saves and versions (2026-12-28)

"I think I want explicit save but also persist any edits locally so they
aren't lost. And then also want versioning of every post so I can go back."
This replaces "Drafts save themselves to the site" above.

- **Saving is asked for.** In the app a Save button and Cmd-S put a draft on
  the site or save over it; typing, leaving, opening and coming back online
  never do. One word in the bar says Unsaved. A published post asks first,
  since readers see it. Photos and videos go up with the save.
- **Every edit is kept on the device** within half a second, as before,
  through quitting, signing out and being offline. A save that fails says so
  and is safe to press again: a lost answer is looked up, not repeated.
- **Earlier copies on the device**, for what was never saved: what the last
  sitting left, one every five minutes while writing, and one before a good
  part is taken out or another version takes its place. Kept are the newest
  five whatever their age, all from the last hour, then one an hour for a
  day and one a day for thirty, with those from before a loss kept the
  thirty days; at most sixty a post. The photos they use stay with them.
- **Every save is a version** on the site, whole, whoever made it
  (`post_revisions`, `src/server/postHistory.ts`): the web editor, the app
  and the MCP save through `src/server/postActions.ts`, which writes the post
  and its version in one transaction with the post's row locked. Publishing,
  unpublishing and listing are versions too. None is ever deleted but with
  its post. The migration makes each post as it is its first version, and a
  post changed some other way is kept as found before the next save.
- **Restoring is a save of its own**, so it can be undone, and shows what it
  changes first. It brings back what a post says. It never publishes,
  unpublishes, dates or emails; a published post also keeps its address and
  who can find it, and is refused a version publishing would refuse. It needs
  the `updatedAt` it was compared with, and asked twice it happens once.
- **Saved in two places**, both are compared before anything is replaced, and
  keeping both is the first choice, in the web editor as in the app. The web
  editor used to save over what it had not seen.
- Versions are private: `/admin/versions/{id}`, the app, and the MCP's
  `list_revisions`, `get_revision` and `restore_revision`, which Claude Code
  asks about each time. A version the app cannot edit exactly is restored on
  the web page.
- To put it out: the site first (its migration only adds a table, and the
  old site runs on beside it), then the app. An app from before still saves
  by itself every few seconds of typing, and each of those is a version, so
  update it soon after. The new app on the old site saves as it should and
  says that versions are not there yet.

## Galleries in the app (2026-12-31)

"Should the gallery and single image be the same component in the app? Like
you should be able to add images to a single and remove images to make
single."

- A photo and a gallery are one thing. Several photos chosen together from
  the system's picker are a gallery to swipe through, in the order they were
  chosen; one is a photo. Nobody makes or converts a gallery.
- A tap or click on either opens its photos: captions, order, more, fewer.
  A second makes it a gallery, and the last one left is a photo again with its
  caption. On a Mac there are arrows over it too.
- On the site it is what it was: an image line, or the gallery fence. A post
  with a gallery is now edited in the app, and one with something in it the
  app would lose is still read.
- Taking a photo out never deletes a file on the site.
- Not in this round: a drawer of a post's photos in the app, or uploading now
  to use later ("Not even sure it's a good idea").

## Peek galleries (2026-12-31)

"Feels like we didn't style the gallery for the new theme? Ugly", then "Let's
try peek" and "then we need click to expand full". In place of the one-wide
strip with round buttons and "1 of 3" under it:

- **A slice of the next photo shows**, which says there is more without dots
  or a count. Photos hang from the left of the column with small gaps, each
  with its caption right under it as under any photo. On a phone the strip
  runs to the screen's edges. The last stops with a slice of the one before
  it showing.
- **A gallery's photos are all one height** (2027-01-01, "Gallery thumbs need
  to be the same height"; each was as tall as its shape made it, in a strip
  as tall as the tallest). It is the height the widest has with a slice of
  the next one beside it, at most 70% of the window's, and each is as wide as
  its own shape makes it, so an upright one is narrower. Two limits: with
  nothing as wide as 4:3 they are as tall as beside a photo that is, and a
  panorama wider than 2.4:1 shows its middle, so it does not make the rest
  tiny. Full screen, every photo is whole.
- **Arrows are for whoever does not swipe**: two scraps of the page's paper
  over the photos in the post's color, the next one on the slice it goes to,
  always in the same place. Where there is only a finger they are for a
  screen reader alone.
- **A tap, a click or Enter opens a photo full screen**, whole, with its
  caption. This replaces "through every photo of the post in order": a
  gallery's goes through its own gallery, and one by itself is alone. Closed,
  the page is where it was and the gallery at the photo last looked at. On a
  touch screen Previous and Next are beside Close, where before there were
  none. A photo that is a link stays a link.
- **The same everywhere a post is drawn**: its page, the web editor's preview
  (which had neither), and the app's reader and preview, which run the site's
  own code for it (`src/lib/postPhotos.ts`, `src/lib/appPage.ts`).
- **The app's preview shows what is not uploaded yet**, from the device, and
  still uploads only on Save. A file that is gone is a line in its place.
- To put it out: the site first, then the app. An app from before goes on
  working with the new site, without arrows. The new app on the old site
  has galleries in their old frame, with a second pair of arrows under it.

## Mono and post colors (2026-12-31)

The redesign that was left for after the port, approved over five rounds of
mockups ("Love it. Can barely see the grain which I think is good").

- **Mono.** IBM Plex Mono for everything on the public pages, two weights,
  served by the site (`src/assets/fonts`, with its license). Nearly one size,
  so weight does the work of scale. One column of text hung from the left,
  about 60 characters wide; dates, photos, galleries and widgets use the
  room to its right.
- **Color means it can be pressed.** Rust on warm white, or on warm
  charcoal, for links, the menu and buttons; what is only read stays in ink.
  A paper grain lies under everything, barely seen, and never moves.
- **Light and dark** follow the system until the switch in the header is
  pressed, and that choice is remembered. Choosing what the system shows
  goes back to following it.
- **The frame.** Header: the name, Writing, Projects, Search and the switch.
  Footer: Newsletter, RSS, GitHub, Mastodon and Twitter. The mockup's About
  waits until there is a page to link to; Search has its place.
- **Lists** are a title, what the post is about and its date (2026-12-31),
  the blog's by year. The titles are the links, so "Read Post" and "Continue
  Reading" are gone, and so is the photo on the home page, which the approved
  design does not have. The words are otherwise as they were: the home page's
  new story is a separate project.
- **A post can have a color of its own**, chosen by hand in the editor's
  Other Fields to go with its photos, with Reset to go back. Empty, as for
  every post before this, is the site's rust. From the one color
  `src/lib/palette.ts` makes the whole page's, light and dark: the same seven
  as rust's, each as light or dark as rust's is, with the paper only just
  tinted. The color is used as it was chosen where it reads well as a link,
  else darkened (or, on dark, lightened) until it is at least 5 to 1. Type,
  layout and grain never change.
- The color is that page's alone: it is on `<html>` in the first HTML the
  server sends, so no page shows another's and none changes as it loads.
  Lists show every post in rust.
- `blog_posts.accent` and `post_revisions.accent`: `#rrggbb` or empty, and
  anything else is refused. A save that leaves it out keeps it, so the app,
  the MCP and an editor tab from before this never clear it. It is in every
  version, and restoring one from before the color was chosen takes it off.
- To put it out: the migration only adds the two columns with a default, and
  the site before it runs on beside it.
- The admin's pages have the new colors and keep their own layout, size and
  sans type. Widgets keep the variables they were promised
  (`widgets/README.md`), which now follow the page's colors.
- Not in this round: suggesting colors from a photo, choosing one in the app
  or over the MCP, and an About page.
- Checked by `test/palette.test.ts`, `test/accent.test.ts` and
  `scripts/accent-check.mjs`.

## Things I've made (2026-12-31)

"None of my physical builds feel worthy" of being a project, and it "was
weird to post about something years ago" ("Yep go"). Writing is ordered by
when it was written; this by when it was made.

- **The page** is at `/projects`, Projects in the menu and Things I've Made as
  its heading: everything made, software and physical alike, newest first
  under the year it was made. It replaces the list written into the page.
  Above it, All and each category there is, as links (`?category=`); a thing
  can be in several. No cards, no curation, no featured set.
- **When it was made** is as exact as is known: `2022`, `2022-12` or
  `2022-12-24`, a range, or ongoing (`src/lib/made.ts`). A range goes under its
  start. In a year, those less exactly known come after the rest. One of no
  known date is under Date unknown, last, and no date is ever made up. When it
  was written down, published or edited is never shown and orders nothing.
- **Each has a page**, `/projects/{slug}`, whose address stays once it is
  published. Everything but the title is optional and what is not there is
  left out, so a photo and two sentences is a finished entry. Publishing asks
  for a title and one thing to see or read.
- **The usual build**, which nothing requires: a short intro, one main photo,
  a couple of paragraphs, and the rest of the photos in a gallery at the end.
- **The featured image is chosen, never taken.** It is the one posts had
  already (Social image is now called Featured image), and shows small and
  square at the right of a list's line, 72px on a phone and 96px on a
  computer, wherever posts and projects are listed: the timeline, the home
  page, Writing, tags, search, recommended and related. Without one the words
  have the whole width; no first photo, no placeholder. Both editors offer the
  text's own photos to press, so the main one is one file used twice. A
  project's page shows it once: where the text does, else at the top if it is
  a photo and beside the title if it is as small as an icon.
- Dates in lists are under the words at every width, as they were on a phone,
  since the right edge is the picture's now.
- **Posts and projects are linked** many to many, from either side. A
  project's page has the published posts about it from the first, as Related
  writing; a post names the published projects it is about under its text. A
  draft on either side, or an unlisted post, is not named on the other, to
  anyone. A save says only which links it adds and takes away, so one made
  from the other side meanwhile stays.
- **A project is never a post.** It is in tables of its own (`projects`,
  `project_posts`, `project_media`, `project_revisions`), so nothing that
  reads posts can come upon one: not the blog, the feed, search, tags or the
  newsletter. Publishing one dates and emails nothing.
- **The same editor, tray, renderer and versions.** The web editor and the app
  write a project as a post, with fields of its own where a post has a date,
  a stage, a listing and the newsletter; an id (`prj_`, `pst_`) says which is
  meant. Every save is a version, as a post's is; which posts it is linked to
  is not in one. The app edits a published project too, which it does not a
  post, and asks before readers see it.
- **The MCP is the main way in**, for a backlog of builds: `list_projects`,
  `get_project`, `create_project`, `update_project`, `publish_project`,
  `unpublish_project` and `delete_project`, with publishing and deleting asked
  about each time. The tools for media and versions take a `project` in place
  of a `post`. README.md has how to add a build. `upload_image` used to need
  a photo's bytes written out in the call, which no agent can do for one from
  a phone: without them it now gives an address to PUT the file to, signed as
  a video's is.
- **The software that was on the page** is moved by a migration
  (`20261231230100_projects_software`), word for word with its links, icons,
  revenue and order, Yaak at $5k a month. It only fills an empty table, so
  what is edited or deleted after stays so. The page had no dates: five are
  from what his own posts say (the migration quotes them), and Code Salad, To
  Read, Victoria Bus and Plans4Ramps are left unknown. Insomnia's revenue,
  which was struck out, is "$20k/month when acquired".
- To put it out: the migrations only add tables and run before the new site
  does, and the old site runs on beside them. Then the app: one from before
  works as it did and shows no projects, and a new one on an old site says
  that there are none there yet.
- Built 2026-12-31 (`src/server/projectActions.ts`, `projects.ts`,
  `projectLinks.ts`, `projectHistory.ts`, `uploadUrls.ts`,
  `src/routes/projects`, `src/components/editor/entryFields.tsx`,
  `native/SchierKit`'s `Project.swift`, `native/App/ProjectDetails.swift`),
  checked by `test/projects.test.ts`, `scripts/projects-check.mjs`,
  `ProjectTests.swift` and `ProjectsTests.swift`.
- Not in this round: projects on the home page, in search or in the feed, and
  choosing by hand the order of things made at the same time.

## Deploy

Push to `master` deploys, once the Web service points at `web/`. Pre-deploy
runs `npm run migrate`. Variables on the Web service after cutover:
`DATABASE_URL` (and `DIRECT_URL` only if a pooler is ever put in front of
it), `BASE_URL`, `MCP_TOKEN`, `AWS_ENDPOINT_URL`,
`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_S3_BUCKET_NAME`,
`AWS_DEFAULT_REGION`, `RESEND_API_KEY`, `MAIL_FROM`,
`RESEND_WEBHOOK_SECRET`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`
(2026-12-08, Newsletter protection), and optionally
`SENTRY_DSN`, `VITE_OPENPANEL_CLIENT_ID`, `VITE_OPENPANEL_API_URL`
(`https://op.mountainlooplabs.com/api`; both are baked in at build time).
The OpenPanel project is `Schier.co` in the Mountain Loop OpenPanel. The
DO_SPACES_*, MAILJET_* and CSRF_KEY variables are removed after the asset
migration has run.

## Cutover (done 2026-10-13, 18:55 UTC)

The planning session does these, in order, with Greg's go-ahead at each
step that touches production.

1. Done 2026-10-13: the Railway bucket `assets` (region sjc, id
   aa81abea-13de-4238-9953-8d3e895d7445) exists in the schier.co project
   and the Web service has `AWS_ENDPOINT_URL`, `AWS_ACCESS_KEY_ID`,
   `AWS_SECRET_ACCESS_KEY`, `AWS_S3_BUCKET_NAME` and `AWS_DEFAULT_REGION`
   as references to it. Still Greg's: a Resend API key with
   `mail.schier.co` verified, then `RESEND_API_KEY`, `MAIL_FROM` and
   `MCP_TOKEN` on the Web service.
2. Run `scripts/migrate-assets.mjs --dry-run` then for real against
   production (the Space credentials from the Web service, the bucket's
   AWS_* variables, production `DATABASE_URL` over the TCP proxy). This
   rewrites posts to `/media/`, which the Go site then serves as broken
   images until step 5, so do it just before cutover, or do the copy early
   and the rewrite at cutover (the script's two halves are idempotent).
3. Mark the Prisma baseline applied on production:
   `npx prisma migrate resolve --applied <baseline folder>` with BOTH
   `DIRECT_URL` and `DATABASE_URL` set to production on the command line.
   `prisma.config.ts` loads `.env` first and prefers `DIRECT_URL`, so with
   only `DATABASE_URL` overridden the command silently runs against the
   local database and reports success. That happened on 2026-10-13: the
   first deploy failed its pre-deploy migrate with P3005 (schema not
   empty) until the resolve was rerun with both set. No schema change
   happens.
4. Reconfigure the Web service before the push so the first build of the
   new code is right: builder Railpack (replacing the Heroku builder),
   pre-deploy command `npm run migrate` (a service setting; the CLI's
   dot-path edit reports "no changes" for it, so apply a JSON patch with
   `railway environment edit --json` and
   `{"services":{"<web id>":{"deploy":{"preDeployCommand":["npm run migrate"]}}}}`),
   start `npm start`, health check `/debug/health` kept, replicas as now.
5. Done: commit 570623a pushed; the first two deployments failed on the
   P3005 above, the third (816076c0) succeeded. Verified live: every
   public page and redirect, 20 RSS items, Shiki code blocks, images still
   from the old CDN, `/mcp` 401 without and initialised with the token,
   `/admin?token=` sets the cookie. Rollback would be `git revert` and
   push, with the builder set back to Heroku.
6. Asset migration run 2026-10-13 against production: 283 objects
   copied (265 MB), 0 failed, 42 posts rewritten to `/media/`; the live
   site serves them from the bucket. The Space stays up for inbound links
   for now. `DO_SPACES_*`, `MAILJET_*`, `CSRF_KEY`, `MIGRATE_ON_START` and
   `STATIC_URL` removed from the service the same day.
7. Register the admin MCP in Claude Code at user scope as `schier-co`,
   with the bearer token in `~/.schierco-mcp-token`, as Platform Pixels
   does with `platform-pixels` and `~/.platformpixels-mcp-token`.
8. Later: delete the Space once inbound links have had their grace period;
   drop `users` and `sessions`.

## Verification

- The Go site ran locally (`docker compose up` at the repo root, port
  8084) as the reference during the port; to run it again, check out a
  commit before 2026-10-13. Its database volume `schierco_postgres` (port
  5438) still exists on Greg's Mac. The port's database on 5439 holds a
  copy of production's data from 2026-10-13: 127 posts, 123 published,
  371 subscribers.
- The Go site's `POST /blog/render` (form fields content, slug, title,
  tags, date, partial=true) returns the post partial with the rendered
  markdown inside it, which is how the new renderer is compared.
- A render test runs every published post's markdown through the new
  renderer and compares the HTML to the Go renderer's output, normalised
  for whitespace. Differences are listed, not hidden; the brief records
  any accepted ones.
- Before cutover, a crawl of every URL in the RSS feed and the nav on both
  sites compares status codes and titles.

## Follow-ups noted at cutover

- A signed-out visit to `/admin` gets the 404 page with the title "Posts
  – Gregory Schier"; the title should be the plain 404's.
- Prisma prints an upgrade notice (7.10 to 8.0 rc) in the pre-deploy log;
  ignore until 8 is stable.
- Register the MCP in Claude Code (step 7) from Greg's own machine
  profile; this session's `claude` has no user-scope servers.

## Later, not in the port

- Visual redesign (done 2026-12-31; see Mono and post colors) and any
  restructure of pages.
- Mobile writing companion (likely a PWA of the editor first). Done as an
  app on 2026-12-28; see The app.
- Dropping `users` and `sessions`.
- Deleting the DigitalOcean Space.
