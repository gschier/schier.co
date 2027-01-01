// The admin's pages on the server: the list of drafts and posts at /admin,
// and what the editor at /admin/new and /admin/edit/{id} asks for. Each is a
// plain function over the post actions (src/server/postActions.ts) and the
// newsletter (src/server/newsletter.ts); src/lib/adminFns.ts makes them the
// server functions the pages call. Projects are written in the same editor,
// over src/server/projectActions.ts: most of what takes an id takes either's.
//
// Every one checks for a signed-in session first (src/server/auth.ts). A
// page's data is null without one, so the page is the site's 404; an action
// throws, so its server function answers an error. A refusal (a taken slug,
// a post too old to send) comes back as { ok: false, error } for the editor
// to show beside its buttons; anything else is a fault and is thrown.

import { z } from 'zod'
import type { BlogPost, Project } from '#/generated/prisma/client'
import { isAdmin } from '#/server/admin'
import { db } from '#/server/db'
import { mailConfigured } from '#/server/mail'
import { MAIL_OFF, MAX_POST_AGE_MS, sendPost, sendStatus, subscriberCounts, testSendRefusal } from '#/server/newsletter'
import {
  createPost,
  deletePost,
  findPost,
  getPost,
  isRefusal,
  listPosts,
  PostActionError,
  publishPost,
  renderPreview,
  restorePost,
  setUnlisted,
  slugify,
  unpublishPost,
  updatePost,
  type PostSummary,
  type StalePostError,
} from '#/server/postActions'
import { getRevision, listRevisions, type By, type Revision, type RevisionSummary } from '#/server/postHistory'
import { readTime, tagCounts, wordCount } from '#/server/posts'
import {
  cleanCategories,
  createProject,
  deleteProject,
  findProject,
  getProject,
  listProjects,
  publishProject,
  restoreProject,
  unpublishProject,
  updateProject,
  type StaleProjectError,
} from '#/server/projectActions'
import { getProjectRevision, listProjectRevisions, type ProjectVersion } from '#/server/projectHistory'
import { postsOf, projectsOf, type Linked } from '#/server/projectLinks'
import { projectBody } from '#/server/projects'
import { goTime, isoDate } from '#/server/views'
import { catalog, dev, widgetsDir } from '#/server/widgets'
import { isProjectId, NEW_PROJECT } from '#/lib/projectIds'
import { compare, type Compared, type ProjectFacts } from '#/lib/versions'
import { WIDGET_NAME, type Catalog } from '#/lib/widgets'
import type { TrayItem } from '#/server/postMedia'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/// Thrown by an action asked for without a signed-in session. It says no more
/// than a 404 would.
export class NotAdmin extends Error {
  constructor() {
    super('Not found')
    this.name = 'NotAdmin'
  }
}

export async function requireAdmin() {
  if (!(await isAdmin())) throw new NotAdmin()
}

/// What an action gives the editor: its value, or a refusal's message, with
/// the post as it is now when it was saved somewhere else since.
export type Outcome<T> = { ok: true; value: T } | { ok: false; error: string; current?: EditorPost }

async function attempt<T>(action: () => Promise<T>): Promise<Outcome<T>> {
  await requireAdmin()
  try {
    return { ok: true, value: await action() }
  } catch (error) {
    if (!isRefusal(error)) throw error
    const { current, currentProject } = error as Partial<StalePostError & StaleProjectError>
    const now = current ? await editorPost(current) : currentProject && (await editorProject(currentProject))
    return { ok: false, error: error.message, ...(now && { current: now }) }
  }
}

/// How the versions these actions save say where they came from.
const WEB: By = { source: 'web' }

// ---------------------------------------------------------------------------
// The list

export type PostState = 'draft' | 'published' | 'unlisted'

export type ListRow = {
  id: string
  slug: string
  title: string
  /// ISO 8601.
  date: string
  state: PostState
  views: number
  stage: number
}

const stateOf = (post: Pick<BlogPost, 'published' | 'unlisted'>): PostState => (!post.published ? 'draft' : post.unlisted ? 'unlisted' : 'published')

const row = (post: PostSummary): ListRow => ({
  id: post.id,
  slug: post.slug,
  title: post.title,
  date: post.date.toISOString(),
  state: stateOf(post),
  views: post.views,
  stage: post.stage,
})

/// Drafts, furthest along and then last edited first, as the Go site's
/// drafts page had them; then every published post, newest first. Null
/// without a signed-in session.
export async function adminList(): Promise<{ drafts: ListRow[]; posts: ListRow[] } | null> {
  if (!(await isAdmin())) return null
  const [drafts, posts] = await Promise.all([listPosts({ drafts: 'only', limit: 500 }), listPosts({ drafts: 'exclude', limit: 500 })])
  return { drafts: drafts.posts.map(row), posts: posts.posts.map(row) }
}

export type ProjectRow = { id: string; slug: string; title: string; made: string; published: boolean }

/// Every project, drafts first, each half the newest made first. Null
/// without a signed-in session.
export async function adminProjects(): Promise<{ drafts: ProjectRow[]; projects: ProjectRow[] } | null> {
  if (!(await isAdmin())) return null
  const { projects } = await listProjects({ limit: 500 })
  const rows = projects.map(({ id, slug, title, made, published }) => ({ id, slug, title, made, published }))
  return { drafts: rows.filter((r) => !r.published), projects: rows.filter((r) => r.published) }
}

// ---------------------------------------------------------------------------
// The editor

/// A post as the editor holds it, or a project (BRIEF.md, Things I've made),
/// which is written in the same one.
export type EditorPost = {
  id: string
  slug: string
  title: string
  content: string
  /// A project's categories.
  tags: string[]
  /// The projects a post is about, or the posts about a project.
  links: Linked[]
  /// What only a project says; none for a post, whose date, stage, listing
  /// and views a project has no use for.
  project?: ProjectFacts
  image: string
  summary: string
  /// ISO 8601.
  date: string
  stage: number
  unlisted: boolean
  /// The color its page is drawn in, #rrggbb; empty for the site's own.
  accent: string
  published: boolean
  views: number
  /// ISO 8601: when the row last changed, so the editor can tell whether a
  /// copy kept in the browser is newer.
  updatedAt: string
}

const editorPost = async (post: BlogPost): Promise<EditorPost> => ({
  id: post.id,
  slug: post.slug,
  title: post.title,
  content: post.content,
  tags: post.tags,
  links: await projectsOf(post.id),
  image: post.image,
  summary: post.summary,
  date: post.date.toISOString(),
  stage: post.stage,
  unlisted: post.unlisted,
  accent: post.accent,
  published: post.published,
  views: post.views,
  updatedAt: post.updatedAt.toISOString(),
})

const editorProject = async (project: Project): Promise<EditorPost> => ({
  id: project.id,
  slug: project.slug,
  title: project.title,
  content: project.content,
  tags: project.categories,
  links: await postsOf(project.id),
  project: {
    started: project.started,
    ended: project.ended,
    ongoing: project.ongoing,
    status: project.status,
    website: project.website,
    sourceUrl: project.sourceUrl,
    revenue: project.revenue,
  },
  image: project.image,
  summary: project.summary,
  date: project.createdAt.toISOString(),
  stage: 0,
  unlisted: false,
  accent: project.accent,
  published: project.published,
  views: 0,
  updatedAt: project.updatedAt.toISOString(),
})

/// Whether a post can go to the newsletter, as the editor's newsletter
/// section shows it.
export type NewsletterView = {
  canSend: boolean
  /// Why not, when it cannot.
  reason: string | null
  /// The send that took it out, if one did.
  sent: { at: string; recipients: number } | null
  /// Who a send would go to now: confirmed, not unsubscribed, not suppressed.
  subscribers: number
  /// Whether the post could go but for email not being set up (no
  /// RESEND_API_KEY): canSend is then false, with MAIL_OFF as the reason.
  mailOff: boolean
}

async function newsletterView(post: BlogPost): Promise<NewsletterView> {
  const [status, counts] = await Promise.all([sendStatus(post), subscriberCounts()])
  const mailOff = status.canSend && !mailConfigured()
  return {
    canSend: status.canSend && !mailOff,
    reason: mailOff ? MAIL_OFF : status.reason,
    sent: status.send ? { at: status.send.createdAt.toISOString(), recipients: status.send.recipients } : null,
    subscribers: counts.confirmed,
    mailOff,
  }
}

export type EditorData = {
  /// Whether it is a project that is written, rather than a post.
  isProject: boolean
  /// Null for a new one.
  post: EditorPost | null
  /// What it can be linked to: every project for a post, every post for a
  /// project.
  linkable: Linked[]
  /// The post's content rendered, so the page arrives with its preview.
  preview: Preview
  /// Tags to pick from: the most used ones, as Go's editor offered them, and
  /// the post's own.
  tags: string[]
  newsletter: NewsletterView | null
  /// The widgets the picker offers and the cards read their schemas from.
  widgets: Catalog
  /// Whether this is the dev server, where dev pins run and Prepare for
  /// publish is offered.
  dev: boolean
}

const LINKABLE = { id: true, slug: true, title: true, published: true } as const

/// What the editor opens with: the post or the project [id], or nothing for
/// a new post, or with [id] NEW_PROJECT a new project. Null without a
/// signed-in session, or for an id nothing has, so the page is a 404.
export async function editorData(id: string | null): Promise<EditorData | null> {
  if (!(await isAdmin())) return null
  const shared = { widgets: catalog(), dev: dev() }
  if (id !== null && isProjectId(id)) {
    const project = id === NEW_PROJECT ? null : await findProject(id)
    if (id !== NEW_PROJECT && project?.id !== id) return null
    const [preview, linkable, used] = await Promise.all([
      previewOf(project?.content ?? '', new Date(), project?.image ?? ''),
      db.blogPost.findMany({ select: LINKABLE, orderBy: { date: 'desc' } }),
      db.project.findMany({ select: { categories: true } }),
    ])
    const tags = cleanCategories([...used.flatMap((p) => p.categories), ...(project?.categories ?? [])]).sort((a, b) => a.localeCompare(b))
    return { ...shared, isProject: true, post: project && (await editorProject(project)), linkable, preview, tags, newsletter: null }
  }
  const post = id === null ? null : await findPost(id)
  if (id !== null && (!post || post.id !== id)) return null
  const counts = await tagCounts()
  const tags = [...new Set([...counts.slice(0, 16).map((t) => t.name), ...(post?.tags ?? [])])]
  const [preview, newsletter, linkable] = await Promise.all([
    previewOf(post?.content ?? '', post?.date ?? new Date()),
    post && newsletterView(post),
    db.project.findMany({ select: LINKABLE, orderBy: { title: 'asc' } }),
  ])
  return { ...shared, isProject: false, post: post && (await editorPost(post)), linkable, preview, tags, newsletter }
}

const saveInput = z.object({
  /// The post to save; none creates one.
  id: z.string().max(25).optional(),
  title: z.string().max(500),
  slug: z.string().max(300),
  content: z.string().max(5_000_000),
  tags: z.array(z.string().max(100)).max(100),
  image: z.string().max(2000),
  summary: z.string().max(5000),
  /// Only when the editor changed it; a draft saved without one is dated now.
  date: z.string().max(100).optional(),
  stage: z.number().int().min(-1000).max(1000),
  unlisted: z.boolean(),
  /// An editor opened before there were colors leaves it out, and the post
  /// keeps the one it has.
  accent: z.string().max(100).optional(),
  /// The post's updatedAt as the editor last had it: a post saved somewhere
  /// else since is left as it is, and comes back with the refusal.
  expectedUpdatedAt: z.string().max(100).optional(),
  /// The links changed here, by id; the rest stay as they are.
  link: z.array(z.string().max(25)).max(500).optional(),
  unlink: z.array(z.string().max(25)).max(500).optional(),
  /// Given for a project, which takes the tags as its categories.
  project: z
    .object({
      started: z.string().max(20),
      ended: z.string().max(20),
      ongoing: z.boolean(),
      status: z.string().max(60),
      website: z.string().max(2000),
      sourceUrl: z.string().max(2000),
      revenue: z.string().max(100),
    })
    .optional(),
})

export type SaveInput = z.input<typeof saveInput>

/// What a save says of a post, and of a project.
function fieldsOf({ id: _, expectedUpdatedAt: __, link, unlink, project, tags, date, stage, unlisted, ...fields }: z.output<typeof saveInput>) {
  return project
    ? { project: { ...fields, ...project, categories: tags, linkPosts: link, unlinkPosts: unlink } }
    : { post: { ...fields, tags, date, stage, unlisted, linkProjects: link, unlinkProjects: unlink } }
}

/// Thrown for input no editor would send; a fault, not a refusal.
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success) throw new Error(`Invalid input: ${result.error.issues.map((i) => `${i.path.join('.') || 'input'} ${i.message}`).join('; ')}`)
  return result.data
}

/// Saves the editor's fields: creates the post when there is no id, else
/// updates it. Returns the post as saved (title capitalised, slug made).
export async function savePost(input: SaveInput): Promise<Outcome<EditorPost>> {
  await requireAdmin()
  const asked = parse(saveInput, input)
  const { id, expectedUpdatedAt } = asked
  const { post, project } = fieldsOf(asked)
  return attempt(async () =>
    project
      ? editorProject(id ? await updateProject(id, project, WEB, expectedUpdatedAt) : await createProject(project, WEB))
      : editorPost(id ? await updatePost(id, post, WEB, expectedUpdatedAt) : await createPost(post, WEB)),
  )
}

/// Saves the editor's fields as a new draft beside the post they were
/// written in, which is left alone: keeping both when it was saved somewhere
/// else meanwhile. Its slug is theirs with a number after it.
export async function saveCopy(input: SaveInput): Promise<Outcome<EditorPost>> {
  await requireAdmin()
  const asked = parse(saveInput, input)
  const { post, project } = fieldsOf(asked)
  return attempt(async () => {
    const wanted = slugify(asked.slug) || slugify(asked.title) || 'untitled'
    for (let n = 2; n <= 50; n++) {
      const slug = `${wanted.slice(0, 190)}-${n}`
      if (await (project ? findProject(slug) : findPost(slug))) continue
      return project ? editorProject(await createProject({ ...project, slug }, WEB)) : editorPost(await createPost({ ...post, slug }, WEB))
    }
    throw new PostActionError(`Every address like "${wanted}-2" is taken; give it another slug`)
  })
}

const idInput = z.string().min(1).max(25)

/// One action for the post or the project [id], whichever that is.
const either = (id: string, post: (id: string) => Promise<BlogPost>, project: (id: string) => Promise<Project>) =>
  attempt(async () => {
    const known = parse(idInput, id)
    return isProjectId(known) ? editorProject(await project(known)) : editorPost(await post(known))
  })

export const publish = (id: string) => either(id, (post) => publishPost(post, WEB), (project) => publishProject(project, WEB))
export const unpublish = (id: string) => either(id, (post) => unpublishPost(post, WEB), (project) => unpublishProject(project, WEB))
export const remove = (id: string) => either(id, deletePost, deleteProject)

const listedInput = z.object({ id: idInput, unlisted: z.boolean() })

export async function setListed(input: { id: string; unlisted: boolean }): Promise<Outcome<EditorPost>> {
  await requireAdmin()
  const { id, unlisted } = parse(listedInput, input)
  return attempt(async () => editorPost(await setUnlisted(id, unlisted, WEB)))
}

// ---------------------------------------------------------------------------
// The versions of a post (src/server/postHistory.ts) or a project
// (src/server/projectHistory.ts), at /admin/versions/{id}

const PER_PAGE = 50

export type VersionsData = {
  post: EditorPost
  total: number
  revisions: RevisionSummary[]
  /// The version asked for, against the post as it is now.
  shown: { revision: Revision | ProjectVersion; compared: Compared } | null
}

const versionsInput = z.object({ id: idInput, version: z.number().int().min(1).optional(), before: z.number().int().min(1).optional() })

export type VersionsInput = z.input<typeof versionsInput>

/// The post's saved versions, newest first, and the one asked for. Null
/// without a signed-in session, or for a post or a version there is not.
export async function versionsData(input: VersionsInput): Promise<VersionsData | null> {
  if (!(await isAdmin())) return null
  const asked = versionsInput.safeParse(input)
  if (!asked.success) return null
  const { id, version, before } = asked.data
  if (isProjectId(id)) {
    const project = await findProject(id)
    if (project?.id !== id) return null
    const [list, revision] = await Promise.all([listProjectRevisions(id, { limit: PER_PAGE, before }), version === undefined ? null : getProjectRevision(project, version)])
    if (version !== undefined && !revision) return null
    return { post: await editorProject(project), ...list, shown: revision && { revision, compared: compare(project, revision, revision.restore.changes) } }
  }
  const post = await findPost(id)
  if (!post || post.id !== id) return null
  const [list, revision] = await Promise.all([listRevisions(id, { limit: PER_PAGE, before }), version === undefined ? null : getRevision(post, version)])
  if (version !== undefined && !revision) return null
  return { post: await editorPost(post), ...list, shown: revision && { revision, compared: compare(post, revision, revision.restore.changes) } }
}

const restoreInput = z.object({ id: idInput, version: z.number().int().min(1), expectedUpdatedAt: z.string().max(100) })

/// Brings a version back as a save of its own (restorePost).
export async function restoreVersion(input: z.input<typeof restoreInput>): Promise<Outcome<EditorPost>> {
  await requireAdmin()
  const { id, version, expectedUpdatedAt } = parse(restoreInput, input)
  return either(id, (post) => restorePost(post, version, WEB, expectedUpdatedAt), (project) => restoreProject(project, version, WEB, expectedUpdatedAt))
}

export type Preview = {
  html: string
  /// A project's small featured image, as projectBody gives it.
  thumb?: string
  words: number
  readMinutes: number
  /// The date as the post's meta line shows it.
  dateTime: string
  dateLabel: string
}

const previewInput = z.object({ markdown: z.string().max(5_000_000), date: z.string().max(100).optional(), image: z.string().max(2000).optional() })

/// [markdown] as the post page renders it, and the meta line's word count
/// and date, for the editor's live preview; with [image], its featured one,
/// as a project's page does.
export async function preview(input: { markdown: string; date?: string; image?: string }): Promise<Preview> {
  await requireAdmin()
  const { markdown, date, image } = parse(previewInput, input)
  return previewOf(markdown, date && !Number.isNaN(new Date(date).getTime()) ? new Date(date) : new Date(), image)
}

async function previewOf(markdown: string, date: Date, image?: string): Promise<Preview> {
  const body = image === undefined ? { html: (await renderPreview(markdown)).html } : await projectBody(markdown, image)
  const words = wordCount(markdown)
  return { ...body, words, readMinutes: readTime(words), dateTime: goTime(date), dateLabel: isoDate(date) }
}

// ---------------------------------------------------------------------------
// The media tray (src/server/postMedia.ts)

const trayInput = z.object({ id: idInput, content: z.string().max(5_000_000) })

/// The post or the project [id], whose tray it is.
const whose = (id: string): Promise<BlogPost | Project> => (isProjectId(id) ? getProject(id) : getPost(id))

/// The post [id]'s media tray, with what the editor's text [content] shows
/// attached first and marked as used.
export async function postTray(input: { id: string; content: string }): Promise<Outcome<TrayItem[]>> {
  await requireAdmin()
  const { id, content } = parse(trayInput, input)
  return attempt(async () => {
    const { listPostMedia } = await import('#/server/postMedia')
    return listPostMedia(await whose(id), content)
  })
}

const attachInput = z.object({ id: idInput, paths: z.array(z.string().max(500)).min(1).max(200) })

/// Puts [paths] in the post [id]'s tray: what a new post's tray took in
/// before its first save gave it an id.
export async function attachToTray(input: { id: string; paths: string[] }): Promise<Outcome<number>> {
  await requireAdmin()
  const { id, paths } = parse(attachInput, input)
  return attempt(async () => {
    const { attachMedia, trayKey } = await import('#/server/postMedia')
    const post = await whose(id)
    return attachMedia(post.id, paths.flatMap((p) => trayKey(p) ?? []))
  })
}

const detachInput = trayInput.extend({ paths: z.array(z.string().max(500)).min(1).max(200) })

/// Takes [paths] out of the post [id]'s tray; one the editor's text
/// [content] shows is refused. No file is deleted. Returns the tray.
export async function detachFromTray(input: { id: string; content: string; paths: string[] }): Promise<Outcome<TrayItem[]>> {
  await requireAdmin()
  const { id, content, paths } = parse(detachInput, input)
  return attempt(async () => {
    const { detachMedia, listPostMedia, trayKey } = await import('#/server/postMedia')
    const post = await whose(id)
    await detachMedia(post.id, paths.flatMap((p) => trayKey(p) ?? []), content)
    return listPostMedia(post, content)
  })
}

// ---------------------------------------------------------------------------
// Widgets

export type Prepared = {
  /// The version each widget was published as.
  versions: Record<string, number>
  /// The first one that could not be, and why; those after it were not tried.
  failed: string | null
  /// The widgets as they are now, with the new versions.
  widgets: Catalog
}

const prepareInput = z.object({ names: z.array(z.string().regex(WIDGET_NAME)).min(1).max(20) })

/// Publishes the local builds [names] (scripts/widget-publish.mjs, to the
/// storage the dev server uses), for the editor's Prepare for publish, which
/// then pins the post to the new versions. Dev server only.
export async function prepareWidgets(input: { names: string[] }): Promise<Outcome<Prepared>> {
  await requireAdmin()
  const { names } = parse(prepareInput, input)
  return attempt(async () => {
    if (!dev()) throw new PostActionError('Prepare for publish works on the dev server only')
    // Node's own import, not Vite's: the script is plain ESM run as it is,
    // and never part of the server's build.
    const nativeImport = new Function('url', 'return import(url)') as (url: string) => Promise<typeof import('../../scripts/widget-publish.mjs')>
    const { publishWidget } = await nativeImport(pathToFileURL(join(process.cwd(), 'scripts/widget-publish.mjs')).href)
    const versions: Record<string, number> = {}
    let failed: string | null = null
    for (const name of [...new Set(names)]) {
      try {
        versions[name] = (await publishWidget(name, { widgetsDir: widgetsDir(), log: (line: string) => console.log(`widget:publish ${name}: ${line}`) })).version
      } catch (error) {
        failed = `${name} was not published: ${error instanceof Error ? error.message : String(error)}`
        break
      }
    }
    return { versions, failed, widgets: catalog() }
  })
}

// ---------------------------------------------------------------------------
// The newsletter

export async function newsletterStatus(id: string): Promise<NewsletterView> {
  await requireAdmin()
  return newsletterView(await getPost(parse(idInput, id)))
}

const sendInput = z.object({
  id: idInput,
  /// A test send to this one subscriber.
  to: z.string().max(320).optional(),
  /// Render and count, sending and recording nothing.
  dryRun: z.boolean().optional(),
})

export type Sent = {
  recipients: number
  failed: number
  dryRun: boolean
  /// The email the first recipient gets.
  email: { to: string; subject: string; text: string; html: string } | null
  newsletter: NewsletterView
}

/// Sends the post [id] to the newsletter, or with [to] to one subscriber as
/// a test. What sendPost would refuse is checked first, as the MCP tool does,
/// so a refusal is shown in the editor and what sendPost still throws is a
/// fault.
export async function sendNewsletter(input: { id: string; to?: string; dryRun?: boolean }): Promise<Outcome<Sent>> {
  await requireAdmin()
  const { id, to, dryRun } = parse(sendInput, input)
  return attempt(async () => {
    const post = await getPost(id)
    const address = to?.trim()
    if (address) {
      if (!post.published) throw new PostActionError(`"${post.slug}" is not published`)
      if (Date.now() - post.date.getTime() > MAX_POST_AGE_MS) throw new PostActionError(`"${post.slug}" is dated more than a day ago; only a new post goes to the newsletter`)
      const why = await testSendRefusal(address)
      if (why) throw new PostActionError(why.startsWith('No subscriber') ? `${why}; subscribe it first at /newsletter` : why)
    } else {
      const status = await sendStatus(post)
      if (!status.canSend) throw new PostActionError(status.reason ?? `"${post.slug}" cannot be sent`)
    }
    if (!dryRun && !mailConfigured()) throw new PostActionError(MAIL_OFF)
    const result = await sendPost(post.slug, { to: address || undefined, dryRun: !!dryRun })
    const sample = result.sample
    return {
      recipients: result.recipients,
      failed: result.failed,
      dryRun: result.dryRun,
      email: sample ? { to: sample.to, subject: sample.subject, text: sample.text, html: sample.html } : null,
      newsletter: await newsletterView(post),
    }
  })
}
