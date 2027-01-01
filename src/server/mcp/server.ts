import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { captureException } from '@sentry/tanstackstart-react'
import { z } from 'zod'
import { db } from '#/server/db'
import { mailConfigured } from '#/server/mail'
import { MAIL_OFF, MAX_POST_AGE_MS, sendKey, sendPost, sendStatus, subscriberCounts, testSendRefusal } from '#/server/newsletter'
import {
  PostActionError,
  createPost,
  deletePost,
  getPost,
  isRefusal,
  listPosts,
  publishPost,
  renderPreview,
  restorePost,
  setUnlisted,
  unpublishPost,
  updatePost,
  type PostFields,
} from '#/server/postActions'
import { BusyError } from '#/server/images'
import type { Access } from '#/server/oauth'
import { getRevision, listRevisions, type By } from '#/server/postHistory'
import { createProject, deleteProject, getProject, listProjects, publishProject, readProject, restoreProject, unpublishProject, updateProject } from '#/server/projectActions'
import { getProjectRevision, listProjectRevisions } from '#/server/projectHistory'
import { projectsOf } from '#/server/projectLinks'
import { imageType, MAX_IMAGE_BYTES, uploadImage, UploadRefusal } from '#/server/uploads'
import { uploadUrl, type UploadKind } from '#/server/uploadUrls'
import type { BlogPost } from '#/generated/prisma/client'
import { fenceText, latest } from '#/lib/widgets'
import { catalog } from '#/server/widgets'

// The admin MCP (BRIEF.md, Admin and auth): drafting, editing and
// publishing posts, images and videos and the media kept with each post
// (BRIEF.md, Gallery, media tray and large view), the widgets a post can
// embed (BRIEF.md, Widgets), a post's saved versions (BRIEF.md, Saves and
// versions), sending a post to the newsletter, and the projects on
// /projects (BRIEF.md, Things I've made), for agents and the app. Served at
// /mcp (src/routes/mcp.ts) behind the MCP_TOKEN bearer or an app's access
// token. Every tool answers in JSON text; what it refuses (a duplicate slug,
// a post that does not exist, a second send) comes back as a tool error with
// a plain message.
//
// A project's tools are its own. Its media and versions are kept as a
// post's are, so the tools for those take either, `post` or `project`.

/// How every tool that takes one names a post.
const POST = z.string().min(1).max(200).describe('The post: its slug (as in /blog/{slug}) or its id (pst_...)')

/// How every tool that takes one names a project.
const PROJECT = z.string().min(1).max(200).describe('The project: its slug (as in /projects/{slug}) or its id (prj_...)')

/// For the tools that take a post or a project.
const WHOSE = { post: POST.optional(), project: PROJECT.optional().describe('Or a project, in place of post: its slug (as in /projects/{slug}) or its id (prj_...)') }

/// The one of the two that was named.
async function whose({ post, project }: { post?: string; project?: string }) {
  if (!post === !project) throw new PostActionError('Name one of the two: a post, or a project')
  return post ? { isProject: false as const, ...(await getPost(post)) } : { isProject: true as const, ...(await getProject(project!)) }
}

/// What an upload may be kept with.
const KEEP_WITH = {
  post: POST.optional().describe('A post to keep it with: it goes in that post\'s media tray (list_post_media) whether or not the post shows it'),
  project: PROJECT.optional().describe('Or a project to keep it with, in place of post'),
}

/// An address to send a file to, for a [kind] of upload named [name], to be
/// kept with the post or project [owner].
function uploadTo(kind: UploadKind, name: string, maxBytes: number, owner: string | undefined, access: Access | null) {
  const base = process.env.BASE_URL?.trim()
  if (!base) throw new Error('BASE_URL is not set, so there is no address to upload to')
  const upload = uploadUrl(kind, base, name, Date.now(), owner, access)
  if (!upload) throw new Error('MCP_TOKEN is not set')
  return { uploadUrl: upload.url, method: 'PUT', expires: upload.expires.toISOString(), maxBytes, example: `curl -T '${name.replace(/'/g, '')}' '${upload.url}'` }
}

/// [post] as its tools return it, with the projects it is about.
const withProjects = async (post: BlogPost) => ({ ...post, projects: await projectsOf(post.id) })

/// The fields a post is created or edited with. Each left out is left as it
/// is (or its default, on create).
const FIELDS = {
  title: z.string().max(500).optional().describe('The title. Capitalised as the site always has: each word, except small words (a, the, of, and...) after the first'),
  slug: z
    .string()
    .max(200)
    .optional()
    .describe(
      'Where the post lives, /blog/{slug}: lower-case letters, digits, - and _. Empty makes one from the title. A slug another post has is refused. A published post keeps its slug; unpublish it first to change it',
    ),
  content: z
    .string()
    .max(2_000_000)
    .optional()
    .describe(
      'The post in markdown (GitHub flavoured). <!--more--> marks where the summary ends. A ```gallery fenced block holding one ![caption](/media/...) line per photo or video is shown as a gallery a reader swipes through, and in the feed as its first item and how many more there are',
    ),
  tags: z.array(z.string().max(100)).max(50).optional().describe('Tags, saved in lower case, for example ["javascript", "career"]'),
  image: z.string().max(2000).optional().describe('An image for the post\'s social card and lists, usually a /media/... path from upload_image; empty for none'),
  summary: z.string().max(5000).optional().describe('A summary for lists, feeds and the newsletter; empty uses the post\'s opening paragraph'),
  date: z
    .string()
    .max(100)
    .optional()
    .describe('The post\'s date, ISO 8601 (2026-10-13T09:00:00Z). Without it a draft is dated now on each save; publish_post dates the post now'),
  stage: z.number().int().min(-1000).max(1000).optional().describe('How far along a draft is; drafts are listed furthest along first'),
  unlisted: z.boolean().optional().describe('Unlisted: published at its URL but left out of the blog\'s lists, tags, search and feed'),
  accent: z.string().max(100).optional().describe('The color the post\'s page is drawn in, light and dark, as #rrggbb (for example #3b6ea5); empty goes back to the site\'s own'),
  linkProjects: z.array(PROJECT).max(50).optional().describe('Projects (list_projects) this post is about, to link it to. Each published one is named on the post, and the post on its page. Links it has already stay'),
}

const DATE = 'as exactly as is known and no more: 2022, 2022-12 or 2022-12-24. Empty when it is not known; never guess one'

/// The fields a project is created or edited with.
const PROJECT_FIELDS = {
  title: z.string().max(500).optional().describe('What it is, kept as written: Triangle floor'),
  slug: z.string().max(200).optional().describe('Where its page is, /projects/{slug}: lower-case letters, digits, - and _. Empty makes one from the title. One another project has is refused. A published project keeps its slug'),
  content: z
    .string()
    .max(2_000_000)
    .optional()
    .describe(
      'Its page, in markdown as a post\'s. All of it is optional: a photo and two sentences is a finished entry, and so is text alone. A usual build is a short intro paragraph; its main photo alone on a line, ![caption](/media/...); a paragraph or two; and the other photos last as a ```gallery fenced block holding one ![caption](/media/...) line each',
    ),
  summary: z.string().max(5000).optional().describe('What the timeline says of it. Empty uses the first paragraph of the content, so leave it empty unless that does not do; a page with no content shows it'),
  image: z
    .string()
    .max(2000)
    .optional()
    .describe(
      'The featured image, small and square beside it in lists. There is one only when it is given here: none is taken from the content. To use the main photo, give the very /media/... path the content shows; it is not uploaded again, and the page shows it once, where the content does. One the content does not show goes at the top of the page. Empty for none',
    ),
  categories: z.array(z.string().max(60)).max(20).optional().describe('What kind of thing it is, for example ["Woodworking", "Electronics"]: all of them, in place of what it has. Use the ones list_projects shows where they fit'),
  started: z.string().max(100).optional().describe(`When it was made, or when work on it began, ${DATE}. It goes on the timeline under this year, whenever it is written down or published`),
  ended: z.string().max(100).optional().describe(`When it was finished, when that took a while, ${DATE}`),
  ongoing: z.boolean().optional().describe('Still being worked on or kept going, so it has no end'),
  status: z.string().max(60).optional().describe('Where it stands, in a word or two and only when it is worth saying: In progress, Acquired, Retired'),
  website: z.string().max(2000).optional().describe('Its own website, if it has one'),
  sourceUrl: z.string().max(2000).optional().describe('Where its source code or plans are, if anywhere'),
  revenue: z.string().max(100).optional().describe('What it earns, as it should be said, for example $5k/month; empty for nearly everything'),
  accent: z.string().max(100).optional().describe('The color its page is drawn in, as #rrggbb; empty for the site\'s own'),
  linkPosts: z.array(POST).max(100).optional().describe('Posts (list_posts) about it, to link to it. Links it has already stay. Readers see only the published ones, under Related writing'),
}

// Every tool says in its annotations what a call can do, for the client to
// decide what to ask about and what to repeat, judged by the worst its
// options allow. readOnlyHint is for one that writes nothing at all, not
// even tidying up on the way to an answer. Of the rest, destructiveHint is
// for one that can overwrite, hide or remove something rather than only
// add, and idempotentHint for one where the same call again changes
// nothing more. openWorldHint is for one that reaches past the site's own
// database and storage. A new tool needs its hints in test/mcp.test.ts too.

/// On a tool a person must agree to each time: Claude Code asks on every
/// call, whatever it has been allowed to do
/// (https://code.claude.com/docs/en/mcp). Other clients may ignore it.
const ASK_FIRST = { 'anthropic/requiresUserInteraction': true }

const INCLUDING = z.enum(['include', 'exclude', 'only'])

/// The server for one caller: [access] is the app's, when it came with an
/// access token rather than MCP_TOKEN.
export function createAdminServer(access: Access | null = null): McpServer {
  const server = reported(new McpServer({ name: 'schier-co-admin', version: '0.1.0' }))
  const by: By = { source: 'mcp', client: access?.client }

  server.registerTool(
    'list_posts',
    {
      title: 'List posts',
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'Posts as summaries without their content, newest first by date: id, slug, title, published, unlisted, stage, date, editedAt, tags, image, accent, views and summary (its own, else the opening of the content). Drafts and unlisted posts are included unless asked otherwise; drafts alone (drafts "only") are sorted furthest along (stage), then last edited, first. total counts every match before limit and offset. Use get_post for a post\'s markdown.',
      inputSchema: {
        drafts: INCLUDING.default('include').describe('Unpublished posts: include, exclude, or only them'),
        unlisted: INCLUDING.default('include').describe('Unlisted posts: include, exclude, or only them'),
        query: z.string().max(200).optional().describe('Words to find in the title, slug or content (case-insensitive), or a tag'),
        limit: z.number().int().min(1).max(500).default(50),
        offset: z.number().int().min(0).default(0),
      },
    },
    async (options) => text(await listPosts(options)),
  )

  server.registerTool(
    'get_post',
    {
      title: 'Get a post',
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'One post in full, with its markdown content: id, slug, title, content, summary, tags, image, date, editedAt, published, unlisted, stage, accent (the color its page is drawn in, #rrggbb; empty for the site\'s own), its counters (views, shares, votes, donations) and the projects it is about. Its page is /blog/{slug} once published.',
      inputSchema: { post: POST },
    },
    async ({ post }) => text(await withProjects(await getPost(post))),
  )

  server.registerTool(
    'create_post',
    {
      title: 'Create a draft',
      // The same call again is refused: its slug is taken.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        'Create a post as an unpublished draft. Give a title (the slug is made from it, as in "My New Post" to my-new-post) or a slug. A slug another post has is refused. Returns the new post; publish it with publish_post.',
      inputSchema: FIELDS,
    },
    async (fields) => text(await withProjects(await createPost(fields as PostFields, by))),
  )

  server.registerTool(
    'update_post',
    {
      title: 'Edit a post',
      // Not idempotent: a draft saved without a date is dated now each time.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description:
        'Edit a draft or a published post. Only the fields given change. An empty slug on a draft makes one from the title; a slug another post has is refused, and a published post\'s slug cannot change (unpublish it first). A published post\'s content is refused when publish_post would refuse its widget fences. A draft saved without a date is dated now, as the site always did; a published post keeps its date unless one is given. editedAt moves when the content changes. With expectedUpdatedAt, a post saved by anyone since then is refused and left as it is. Returns the post as saved.',
      inputSchema: {
        post: POST,
        ...FIELDS,
        unlinkProjects: z.array(PROJECT).max(50).optional().describe('Projects to take this post\'s link to away'),
        expectedUpdatedAt: z.string().max(100).optional().describe('The post\'s updatedAt as you last read it, exactly as get_post or a save returned it, so that nothing written since is overwritten'),
      },
    },
    async ({ post, expectedUpdatedAt, ...fields }) => text(await withProjects(await updatePost(post, fields as PostFields, by, expectedUpdatedAt))),
  )

  server.registerTool(
    'publish_post',
    {
      title: 'Publish a post',
      // Destructive: the draft's own date is overwritten.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: ASK_FIRST,
      description:
        'Publish a draft: it appears on the blog at /blog/{slug}, in lists and the feed (unless unlisted), dated now so it is new and can go to the newsletter with send_newsletter (which only sends posts dated in the last day). A post with no title or no content is refused, and so is one whose widget fences pin a local {name}@dev build or a version list_widgets does not have. A post already published is left as it is, date included. Does not email anyone.',
      inputSchema: { post: POST },
    },
    async ({ post }) => text(await withProjects(await publishPost(post, by))),
  )

  server.registerTool(
    'unpublish_post',
    {
      title: 'Unpublish a post',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: 'Make a published post a draft again: gone from the site, its lists and feed until it is published again. Its date and content are kept.',
      inputSchema: { post: POST },
    },
    async ({ post }) => text(await withProjects(await unpublishPost(post, by))),
  )

  server.registerTool(
    'unlist_post',
    {
      title: 'Unlist a post',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        'Unlist a post (unlisted true, the default): still at /blog/{slug} for whoever has the link, but left out of the blog\'s lists, tags, search and feed. unlisted false lists it again.',
      inputSchema: { post: POST, unlisted: z.boolean().default(true) },
    },
    async ({ post, unlisted }) => text(await withProjects(await setUnlisted(post, unlisted, by))),
  )

  const VERSION = z.number().int().min(1).describe('The version\'s number (revision), from list_revisions')

  server.registerTool(
    'list_revisions',
    {
      title: 'List the versions of a post or project',
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'The saved versions of a post or a project, newest first, without their content. Every save makes one, from the web editor, an app or this MCP: revision (its number, 1 being the first), savedAt, action (create, update, publish, unpublish, unlist, list or restore; baseline for a post as it was found, saved before versions were kept or past them), source (web or mcp) and client (the app\'s own name for itself), restored (the version a restore brought back), changed (the fields it changed), and its title, slug, published and unlisted. total counts them all. The newest is the post as it is now. Use get_revision for one\'s content.',
      inputSchema: {
        ...WHOSE,
        limit: z.number().int().min(1).max(200).default(50),
        before: z.number().int().min(1).optional().describe('Only versions numbered below this, for the next page'),
      },
    },
    async ({ limit, before, ...named }) => {
      const { isProject, id } = await whose(named)
      return text(await (isProject ? listProjectRevisions : listRevisions)(id, { limit, before }))
    },
  )

  server.registerTool(
    'get_revision',
    {
      title: 'Get a version of a post or project',
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'One saved version of a post or a project in full: what list_revisions gives, its markdown content exactly as it was, its other fields as get_post or get_project gives them, the media it had (paths) and the widgets it embeds ({name}@{version}). restore says what restore_revision would do now: changes (the fields that would change), keeps (what would stay as it is, and why), problem (why it would be refused, or null) and the expectedUpdatedAt to give it.',
      inputSchema: { ...WHOSE, revision: VERSION },
    },
    async ({ revision, ...named }) => {
      const one = await whose(named)
      const found = one.isProject ? await getProjectRevision(one, revision) : await getRevision(one, revision)
      if (!found) throw new PostActionError(`"${one.slug}" has no version ${revision}`)
      return text(found)
    },
  )

  server.registerTool(
    'restore_revision',
    {
      title: 'Restore a version of a post or project',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: ASK_FIRST,
      description:
        'Make a post say what a saved version of it said: title, content, summary, tags, image, stage and accent, and for a draft its slug (unless another post has it now) and unlisted too. A project\'s likewise, with every field of its own; the posts it is linked to stay as they are. Look at get_revision first for what would change. It is saved as a new version, so nothing is lost and it can be undone by restoring the one before. Once published, readers see it at once; it never publishes, unpublishes, dates, moves or emails anything. Refused when it was saved since expectedUpdatedAt, and for a published one when publishing would refuse the version. Returns it as saved.',
      inputSchema: {
        ...WHOSE,
        revision: VERSION,
        expectedUpdatedAt: z.string().max(100).describe('Its updatedAt as you last read it, from get_revision\'s restore, get_post or get_project, so that nothing written since is replaced unseen'),
      },
    },
    async ({ revision, expectedUpdatedAt, ...named }) => {
      const { isProject, id } = await whose(named)
      return text(isProject ? await readProject(await restoreProject(id, revision, by, expectedUpdatedAt)) : await withProjects(await restorePost(id, revision, by, expectedUpdatedAt)))
    },
  )

  server.registerTool(
    'delete_post',
    {
      title: 'Delete a post',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: ASK_FIRST,
      description:
        'Delete a post for good, draft or published, with its counters and every saved version. There is no undo: to take a post off the site and keep it, use unpublish_post. Returns the post as it was, content included.',
      inputSchema: { post: POST },
    },
    async ({ post }) => text({ deleted: await deletePost(post) }),
  )

  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'The things made, on the timeline at /projects: software and physical builds alike, drafts included, without their content, newest made first and those of no known date last. Each: id, slug, title, published, categories, started, ended, ongoing, made (the three in words, as in 2014–2019), status, website, sourceUrl, revenue, summary (its own, else its first paragraph), image (the featured image), accent, updatedAt and posts (the posts about it, drafts too). Look here before create_project, by name with query, so nothing is added twice. total counts every match before limit and offset.',
      inputSchema: {
        query: z.string().max(200).optional().describe('Words to find, every one of them in any order, in the title, slug, summary, content and categories (case-insensitive)'),
        category: z.string().max(60).optional().describe('Only those in this category'),
        drafts: INCLUDING.default('include').describe('Unpublished projects: include, exclude, or only them'),
        limit: z.number().int().min(1).max(500).default(100),
        offset: z.number().int().min(0).default(0),
      },
    },
    async (options) => text(await listProjects(options)),
  )

  server.registerTool(
    'get_project',
    {
      title: 'Get a project',
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: 'One project in full: what list_projects gives of it, its summary only if it has one of its own, and its markdown content. Its page is /projects/{slug}, for readers once it is published.',
      inputSchema: { project: PROJECT },
    },
    async ({ project }) => text(await readProject(await getProject(project))),
  )

  server.registerTool(
    'create_project',
    {
      title: 'Create a project as a draft',
      // The same call again is refused: its slug is taken.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        'Add something made to the timeline at /projects, as an unpublished draft. Only a title is needed. It is a project, not a blog post: it goes under the year it was made, and never in Writing, the feed or the newsletter, so an old build can be added at any time. To add one with photos: list_projects to see that it is not there; create_project with what is known, and no dates or words made up; upload_image with this project for each photo; then update_project with the content showing them, and image set to the main one. Photos the site has already (list_post_media) can be used from the start. Returns the project as get_project does. Publish it, when its owner asks, with publish_project.',
      inputSchema: PROJECT_FIELDS,
    },
    async (fields) => text(await readProject(await createProject(fields, by))),
  )

  server.registerTool(
    'update_project',
    {
      title: 'Edit a project',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        'Edit a project, draft or published. Only the fields given change; an empty one is emptied. For a published one readers see it at once. content and categories are replaced whole, so start from what get_project gives. Links to posts are added with linkPosts and taken away with unlinkPosts, and the rest stay. With expectedUpdatedAt, one saved by anyone since then is refused and left as it is. Returns the project as saved; every save is kept as a version (list_revisions).',
      inputSchema: {
        project: PROJECT,
        ...PROJECT_FIELDS,
        unlinkPosts: z.array(POST).max(100).optional().describe('Posts to take this project\'s link to away'),
        expectedUpdatedAt: z.string().max(100).optional().describe('The project\'s updatedAt as you last read it, so that nothing written since is overwritten'),
      },
    },
    async ({ project, expectedUpdatedAt, ...fields }) => text(await readProject(await updateProject(project, fields, by, expectedUpdatedAt))),
  )

  server.registerTool(
    'publish_project',
    {
      title: 'Publish a project',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: ASK_FIRST,
      description:
        'Show a draft project to readers: its page at /projects/{slug}, its place on the timeline under the year it was made, and its name on the published posts about it. It needs a title and a photo or some words. Nothing is dated, emailed or put in the blog or its feed. One published already is left as it is.',
      inputSchema: { project: PROJECT },
    },
    async ({ project }) => text(await readProject(await publishProject(project, by))),
  )

  server.registerTool(
    'unpublish_project',
    {
      title: 'Unpublish a project',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: 'Make a published project a draft again: gone from the timeline, its address and the posts about it, until it is published again. Nothing of it is lost.',
      inputSchema: { project: PROJECT },
    },
    async ({ project }) => text(await readProject(await unpublishProject(project, by))),
  )

  server.registerTool(
    'delete_project',
    {
      title: 'Delete a project',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: ASK_FIRST,
      description:
        'Delete a project for good, with every saved version of it. There is no undo: to take one off the site and keep it, use unpublish_project. The posts about it and its photos stay. Returns it as it was, content included.',
      inputSchema: { project: PROJECT },
    },
    async ({ project }) => text({ deleted: await deleteProject(project) }),
  )

  server.registerTool(
    'render_preview',
    {
      title: 'Preview markdown',
      // Not read-only: an image not seen before has its size recorded in the
      // media table (src/server/media.ts).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        'Render markdown as the post page renders a post\'s content, without saving anything: html, and summary, the plain-text opening a post gets when it has no summary of its own (the part before <!--more-->, else the first paragraph).',
      inputSchema: { markdown: z.string().max(2_000_000).describe('The markdown to render') },
    },
    async ({ markdown }) => text(await renderPreview(markdown)),
  )

  server.registerTool(
    'list_widgets',
    {
      title: 'List widgets',
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'The interactive widgets a post can embed, with what a fence for each needs: name (the id fences use), title, description, versions (every published version, oldest first), latest, props (the latest version\'s settings: key, label, help, type enum/number/boolean/string, default, and options for an enum or min, max, step and unit for a number) and fence, an example with every default. A post embeds one as a fenced block: ```widget {name}@{version} on the first line, then one `key: value` line per setting it changes, then ```. Pin a published version: publish_post refuses one that is not listed here.',
      inputSchema: {},
    },
    async () =>
      text(
        catalog()
          .filter((w) => w.versions.length)
          .map((w) => {
            const newest = latest(w)!
            return {
              name: w.name,
              title: w.title,
              description: w.description,
              versions: w.versions.map((v) => v.version),
              latest: newest.version,
              props: newest.widget.props,
              fence: fenceText({ name: w.name, version: newest.version }, newest.widget.props),
            }
          }),
      ),
  )

  server.registerTool(
    'upload_image',
    {
      title: 'Upload an image',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        'Store an image for posts and projects and get its path, /media/images/a/{unix}{ext}, to use in markdown (![alt](/media/...)) or as a post\'s or project\'s image, or both. For a photo on disk give only its fileName (and what to keep it with): the answer is uploadUrl, an address good for an hour to PUT the file to, as in curl -T photo.jpg \'<uploadUrl>\', which answers with JSON holding the path. With data, a small image\'s bytes, the path is in this answer. A photo is cleaned first: its metadata (GPS location included) is removed, its EXIF rotation applied, and it is cut to 4000 pixels on its longest side; HEIC, HEIF, TIFF and AVIF become JPEG (.jpg). Posts show it in sizes to fit the reader\'s screen. The extension comes from fileName otherwise. A path is never reused: a second upload in the same second gets {unix}-2{ext}. When the photo was taken is read from its metadata before that is removed, and kept. With post or project, it goes in its media tray (list_post_media) without being put in its content. For a video, use upload_video.',
      inputSchema: {
        fileName: z.string().max(300).describe('Its file name, for the extension, as in photo.jpg'),
        data: z.string().min(1).max(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4).optional().describe('The image\'s bytes, base64, for a small one. Leave it out for a photo, to be given an address to send the file to'),
        contentType: z.string().max(100).optional().describe('With data, its type: image/png, image/jpeg, image/gif, image/webp, image/svg+xml...'),
        ...KEEP_WITH,
      },
    },
    async ({ data, contentType = '', fileName, ...named }) => {
      const owner = named.post || named.project ? await whose(named) : null
      if (data === undefined) {
        if (!imageType(fileName)) throw new PostActionError(`${fileName} is not an image the site takes: name a .jpg, .png, .heic, .webp, .gif, .avif, .tiff or .svg file`)
        return text(uploadTo('image', fileName, MAX_IMAGE_BYTES, owner?.id, access))
      }
      const type = contentType.trim().toLowerCase()
      if (!/^image\/[a-z0-9.+-]+$/.test(type)) throw new PostActionError(`"${contentType}" is not an image type; give one such as image/png`)
      const base64 = data.replace(/^data:[^,]*;base64,/, '').replace(/\s+/g, '')
      if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(base64) || base64.length % 4 === 1) throw new PostActionError('data is not base64')
      const bytes = Buffer.from(base64, 'base64')
      if (!bytes.byteLength) throw new PostActionError('data is empty')
      if (bytes.byteLength > MAX_IMAGE_BYTES) throw new PostActionError(`The image is ${bytes.byteLength} bytes; at most ${MAX_IMAGE_BYTES} are taken`)
      let path: string
      try {
        path = await uploadImage(new Uint8Array(bytes), type, fileName, owner?.id)
      } catch (error) {
        if (error instanceof UploadRefusal) throw new PostActionError(error.message)
        if (error instanceof BusyError) throw new PostActionError('The server is busy with other images; try again in a moment')
        throw error
      }
      return text({ path, bytes: bytes.byteLength, contentType: type, ...(owner && { [owner.isProject ? 'project' : 'post']: owner.slug }) })
    },
  )

  server.registerTool(
    'upload_video',
    {
      title: 'Upload a video',
      // The call only signs an address, but it is judged by the upload that
      // address allows.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        'Get an address to upload a video (MP4, MOV or WebM, up to 500 MB) to, good for an hour: PUT the file there as the request body, as in curl -T clip.mov \'<uploadUrl>\'. The answer is JSON with its path, /media/video/{id}.mp4, to write in markdown as an image: ![caption](/media/video/{id}.mp4), or ![caption](/media/video/{id}.mp4 "loop") for a short clip that plays muted on a loop. It is then converted in the background to a 1080p MP4 with no metadata (location removed) and a poster frame; until that is done the post shows it to the admin as processing and to readers not at all. video_status says how it is going. With post or project, the video goes in its media tray (list_post_media) once uploaded.',
      inputSchema: {
        fileName: z.string().min(1).max(300).describe('Its file name, as in clip.mov'),
        ...KEEP_WITH,
      },
    },
    async ({ fileName, ...named }) => {
      const { isVideoUpload, MAX_VIDEO_BYTES } = await import('#/server/video')
      if (!isVideoUpload('', fileName)) throw new PostActionError(`${fileName} is not a video the site takes: name an .mp4, .mov or .webm file`)
      const owner = named.post || named.project ? await whose(named) : null
      return text(uploadTo('video', fileName, MAX_VIDEO_BYTES, owner?.id, access))
    },
  )

  server.registerTool(
    'video_status',
    {
      title: 'How an uploaded video is doing',
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'Whether a video from upload_video plays yet: status processing, ready or failed (with error), its poster image path, its size in pixels, its length in seconds and its bytes.',
      inputSchema: {
        path: z.string().min(1).max(300).describe('Its path, /media/video/{id}.mp4'),
      },
    },
    async ({ path }) => {
      const { videoStatus } = await import('#/server/video')
      const status = await videoStatus(path.replace(/^https?:\/\/[^/]+/, '').replace(/^\/media\//, ''))
      if (!status) throw new PostActionError(`${path} is not an uploaded video`)
      return text(status)
    },
  )

  server.registerTool(
    'list_post_media',
    {
      title: 'List the media of a post or project',
      // Not read-only: what the content shows is added to the tray first.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        'The images and videos kept with a post or a project (its media tray), whether or not its content shows them: everything uploaded for it from the editor or with upload_image and upload_video, what attach_media added, and whatever its content shows (added to the tray when listed or saved, so taking a line out of the content leaves it here). In the order taken (from the photo\'s own metadata), else the order added. Each: path (/media/...), kind (image or video), width and height in pixels, bytes, takenAt (ISO 8601, or null when not known), used (whether the content shows it), and for a video its status (processing, ready or failed). To show some as a gallery, put them in a ```gallery fence in the content, one ![caption](path) line each. Any path can be used again, in another post or project or as a featured image, with no second upload.',
      inputSchema: WHOSE,
    },
    async (named) => {
      const post = await whose(named)
      const { listPostMedia } = await import('#/server/postMedia')
      const items = await listPostMedia(post)
      return text(
        items.map((item) => ({
          path: item.path,
          kind: item.kind,
          width: item.width,
          height: item.height,
          bytes: item.bytes,
          takenAt: item.takenAt,
          used: item.used,
          ...(item.kind === 'video' ? { status: item.info?.status ?? 'unknown' } : {}),
        })),
      )
    },
  )

  server.registerTool(
    'attach_media',
    {
      title: 'Keep media with a post or project',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        'Put images or videos the site already has into a post\'s or a project\'s media tray, after what is there, without changing its content. Give each as its /media/... path. One already in the tray stays where it is; a path the site has no file for is refused. Returns the tray as list_post_media does.',
      inputSchema: {
        ...WHOSE,
        paths: z.array(z.string().min(1).max(500)).min(1).max(200).describe('The files\' paths, as in /media/images/a/1733500000.jpg'),
      },
    },
    async ({ paths, ...named }) => {
      const post = await whose(named)
      const { attachMedia, listPostMedia, mediaExists, trayKey } = await import('#/server/postMedia')
      const keys: string[] = []
      for (const path of paths) {
        const key = trayKey(path)
        if (!key) throw new PostActionError(`${path} is not an image or video the site keeps: give a /media/images/... or /media/video/... path`)
        if (!(await mediaExists(key))) throw new PostActionError(`The site has no file at ${path}`)
        keys.push(key)
      }
      await attachMedia(post.id, keys)
      return text((await listPostMedia(post)).map(({ path, kind, takenAt, used }) => ({ path, kind, takenAt, used })))
    },
  )

  server.registerTool(
    'detach_media',
    {
      title: 'Take media out of a tray',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        'Take images or videos out of a post\'s or a project\'s media tray. Only the link goes: the files stay on the site, and anything else that uses them is untouched. One the content still shows is refused, since the tray always holds what the content shows; take it out of the content with update_post or update_project first. Returns the tray as list_post_media does.',
      inputSchema: {
        ...WHOSE,
        paths: z.array(z.string().min(1).max(500)).min(1).max(200).describe('The files\' paths, as in /media/images/a/1733500000.jpg'),
      },
    },
    async ({ paths, ...named }) => {
      const post = await whose(named)
      const { detachMedia, listPostMedia, trayKey } = await import('#/server/postMedia')
      const keys = paths.map((path) => {
        const key = trayKey(path)
        if (!key) throw new PostActionError(`${path} is not an image or video the site keeps`)
        return key
      })
      await detachMedia(post.id, keys, post.content)
      return text((await listPostMedia(post)).map(({ path, kind, takenAt, used }) => ({ path, kind, takenAt, used })))
    },
  )

  server.registerTool(
    'send_newsletter',
    {
      title: 'Send a post to the newsletter',
      // Judged by a real send, though a dry run is the default. A second real
      // send is refused, but a test send goes out again each time.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      _meta: ASK_FIRST,
      description:
        'Email a published post to every confirmed subscriber (not pending, unsubscribed or suppressed by a bounce or complaint). dryRun (the default) sends and records nothing and returns who would get it (recipients) and the email the first of them would get (email: to, subject, text, html, headers): look at that first, then send with dryRun false. A post goes out once: a second send is refused. Only a published post dated in the last day can be sent (publish_post dates it now). A real send, test sends included, is refused while email is not set up on the site (newsletter_status says mail.configured); a dry run still works. to sends it to that one confirmed subscriber\'s address only, as a test, which does not stop the real send later. Returns recipients (sent, or that would be), failed, dryRun and email.',
      inputSchema: {
        post: POST,
        dryRun: z.boolean().default(true).describe('Send nothing; return the rendered email. Default true'),
        to: z.string().max(320).optional().describe('A test send to this one subscriber\'s address only'),
      },
    },
    async ({ post: slugOrId, dryRun, to }) => {
      const post = await getPost(slugOrId)
      // Refuse here what sendPost would refuse, so a refusal is told as one
      // and what sendPost still throws is a fault.
      if (to?.trim()) {
        if (!post.published) throw new PostActionError(`"${post.slug}" is not published`)
        if (Date.now() - post.date.getTime() > MAX_POST_AGE_MS) throw new PostActionError(`"${post.slug}" is dated more than a day ago (${post.date.toISOString()}); only a new post goes to the newsletter`)
        const why = await testSendRefusal(to)
        if (why) throw new PostActionError(why)
      } else {
        const status = await sendStatus(post)
        if (!status.canSend) throw new PostActionError(status.reason ?? `"${post.slug}" cannot be sent`)
      }
      if (!dryRun && !mailConfigured()) throw new PostActionError(MAIL_OFF)
      const result = await sendPost(post.slug, { dryRun, to: to?.trim() || undefined })
      return text({ recipients: result.recipients, failed: result.failed, dryRun: result.dryRun, email: result.sample })
    },
  )

  server.registerTool(
    'newsletter_status',
    {
      title: 'Newsletter status',
      // Not read-only: counting the list first deletes signups left
      // unconfirmed for a week (expire in src/server/newsletter.ts).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        'Whether email is set up (mail.configured: false means RESEND_API_KEY is not set, so real sends are refused and only dry runs work), subscribers counted by state (confirmed, who a send goes to; pending, signed up and not yet confirmed; unsubscribed; suppressed by a hard bounce or spam complaint) and, for a post, whether it can be sent (canSend, and reason when not; email not being set up is not counted here) and its sends: the real one (key post:{slug}, or the post\'s id for one the old site made) and test sends (keys starting TEST:), each with when and how many recipients. Without a post, the ten latest sends.',
      inputSchema: { post: POST.optional() },
    },
    async ({ post: slugOrId }) => {
      const subscribers = await subscriberCounts()
      const mail = { configured: mailConfigured() }
      if (!slugOrId) {
        const recent = await db.newsletterSend.findMany({ orderBy: { createdAt: 'desc' }, take: 10 })
        return text({ mail, subscribers, recentSends: recent })
      }
      const post = await getPost(slugOrId)
      const [status, sends] = await Promise.all([
        sendStatus(post),
        db.newsletterSend.findMany({
          where: {
            OR: [
              { key: { in: [sendKey(post.slug), post.id] } },
              { key: { startsWith: 'TEST:', endsWith: `:${sendKey(post.slug)}` } },
              { key: { startsWith: 'TEST:', endsWith: `:${post.id}` } },
            ],
          },
          orderBy: { createdAt: 'asc' },
        }),
      ])
      return text({
        mail,
        subscribers,
        post: { id: post.id, slug: post.slug, title: post.title, published: post.published, date: post.date },
        canSend: status.canSend,
        reason: status.reason,
        sends,
      })
    },
  )

  return server
}

type Handler = (...args: unknown[]) => unknown

/// [server], with every tool's failure turned into a tool error with a
/// plain message: a refusal (PostActionError) as it is, anything else
/// reported to Sentry (src/server/sentry.ts) first. Nothing is thrown on, so
/// no stack reaches the caller.
function reported(server: McpServer): McpServer {
  const register = server.registerTool.bind(server) as (name: string, config: unknown, handler: Handler) => unknown
  server.registerTool = ((name: string, config: unknown, handler: Handler) =>
    register(name, config, async (...args: unknown[]) => {
      try {
        return await handler(...args)
      } catch (error) {
        if (isRefusal(error)) return failure(error.message)
        captureException(error, { tags: { mcp_tool: name } })
        console.error(`mcp: ${name} failed:`, error)
        return failure(error instanceof Error ? error.message : String(error))
      }
    })) as typeof server.registerTool
  return server
}

function failure(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true }
}

function text(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] }
}
