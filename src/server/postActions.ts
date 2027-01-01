// What the admin does to posts: create, edit, publish, unpublish, unlist,
// delete, list and preview. Plain functions over the database with no HTTP
// in them; the admin MCP (src/server/mcp/server.ts) and the editor are built
// on these.
//
// Saving follows the Go site's routeBlogPostCreateOrUpdate
// (internal/routes_blog.go): titles are capitalised as Go's CapitalizeTitle
// does, tags lowercased, Windows line endings dropped, and a draft saved
// with no slug gets one made from its title as gosimple/slug makes it. A
// published post keeps its slug, since links point at it. Unlike Go,
// publishing sets the post's date to now (BRIEF.md, Newsletter), so a new
// post can go to the newsletter, which only sends posts from the last day.
//
// Everything that changes a post does it through here, and says who is
// asking: each save and the version it makes (src/server/postHistory.ts) are
// one transaction.

import type { BlogPost, Prisma } from '#/generated/prisma/client'
import { cleanAccent } from '#/lib/palette'
import { db, newId } from '#/server/db'
import { renderMarkdown, summarize, widgetInfos } from '#/server/markdown'
import { mediaInfo } from '#/server/media'
import { captureBefore, planRestore, record, type By, type RevisionAction, type Tx } from '#/server/postHistory'
import { changeLinks, type LinkChange } from '#/server/projectLinks'
import { publishProblem } from '#/server/widgets'

/// A refusal meant for the person or agent asking: a duplicate slug, a post
/// that does not exist. Its message is plain and is shown as it is; it is
/// not a fault of the site's, so it is not reported to Sentry.
export class PostActionError extends Error {
  readonly refusal = true
  constructor(message: string) {
    super(message)
    this.name = 'PostActionError'
  }
}

/// Whether [error] is a refusal (PostActionError) rather than a fault.
export const isRefusal = (error: unknown): error is PostActionError => (error as { refusal?: unknown } | null)?.refusal === true

/// The refusal of a save made from a reading of the post that is no longer
/// how it is, with the post as it is now.
export class StalePostError extends PostActionError {
  readonly current: BlogPost
  constructor(current: BlogPost, seen: Date) {
    super(`"${current.slug}" has changed since ${seen.toISOString()}; get it again before saving`)
    this.current = current
  }
}

// ---------------------------------------------------------------------------
// Titles, slugs and tags as the Go site made them.

/// Words a title keeps in lower case unless one starts it.
const LOWER_WORDS = new Set(['a', 'an', 'the', 'at', 'by', 'for', 'in', 'of', 'on', 'to', 'up', 'and', 'as', 'but', 'or', 'nor'])

/// Go's CapitalizeTitle (internal/helpers.go): every word's first letter
/// upper-cased, except the small words above after the first word, and
/// runs of whitespace made one space. A word that starts with something
/// other than a letter, digit or underscore (an emoji, a quote) is left
/// alone and does not count as the first word.
export function capitalizeTitle(title: string): string {
  const words = title.split(/\s+/).filter(Boolean)
  let first = true
  return words
    .map((w) => {
      const lower = w.toLowerCase()
      if (!first && LOWER_WORDS.has(lower)) return lower
      const head = w[0]!
      if (/\w/.test(head)) {
        first = false
        return head.toUpperCase() + w.slice(1)
      }
      return w
    })
    .join(' ')
}

/// gosimple/slug v1.9.0's substitutions for English, applied before
/// transliteration.
const SLUG_SUBSTITUTIONS: Record<string, string> = {
  '"': '',
  "'": '',
  '’': '',
  '‒': '-',
  '–': '-',
  '—': '-',
  '―': '-',
  '&': 'and',
  '@': 'at',
}

/// Letters NFKD does not take apart, as unidecode spells them.
const TRANSLITERATIONS: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
  ø: 'o',
  Ø: 'O',
  đ: 'd',
  Đ: 'D',
  ł: 'l',
  Ł: 'L',
  þ: 'th',
  Þ: 'TH',
  ð: 'd',
  Ð: 'D',
}

/// A slug from [text] as gosimple/slug's Make does: quotes dropped, & and
/// @ spelled out, accents taken off, lower case, anything but letters,
/// digits, - and _ made a dash, dashes run together, and none at either end.
/// Go transliterates every script with unidecode; here only accented Latin
/// letters are, and anything else becomes a dash.
export function slugify(text: string): string {
  let slug = [...text.trim()].map((c) => SLUG_SUBSTITUTIONS[c] ?? c).join('')
  slug = slug
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\x00-\x7f]/g, (c) => TRANSLITERATIONS[c] ?? c)
  return slug
    .toLowerCase()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
}

/// Tags as Go saved them: lower case. Also trimmed, with empty ones and
/// repeats dropped.
export function cleanTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean))]
}

/// A slug the site can serve at /blog/{slug}: what slugify makes, and what
/// every existing post has.
const SLUG = /^[a-z0-9][a-z0-9_-]*$/

export function checkSlug(slug: string) {
  if (slug.length > 200) throw new PostActionError('A slug is at most 200 characters')
  if (!SLUG.test(slug)) {
    throw new PostActionError(`"${slug}" is not a usable slug: use lower-case letters, digits, - and _ (for example "${slugify(slug) || 'my-post'}"), or leave it empty to make one from the title`)
  }
}

export const lineEndings = (content: string) => content.replace(/\r\n/g, '\n')

// ---------------------------------------------------------------------------
// Finding posts.

/// The post with the slug or id [slugOrId], or null.
export function findPost(slugOrId: string): Promise<BlogPost | null> {
  const key = slugOrId.trim()
  if (!key) return Promise.resolve(null)
  return db.blogPost.findFirst({ where: { OR: [{ slug: key }, { id: key }] } })
}

/// The post with the slug or id [slugOrId]; refuses when there is none.
export async function getPost(slugOrId: string): Promise<BlogPost> {
  const post = await findPost(slugOrId)
  if (!post) throw new PostActionError(`No post has the slug or id "${slugOrId}"`)
  return post
}

async function refuseTakenSlug(tx: Tx, slug: string, exceptId?: string) {
  const other = await tx.blogPost.findUnique({ where: { slug }, select: { id: true, title: true } })
  if (other && other.id !== exceptId) throw new PostActionError(`Another post already has the slug "${slug}" ("${other.title}", ${other.id}); choose another slug`)
}

/// Prisma's unique violation on the slug, from two saves at once.
function slugRace(error: unknown, slug: string): never {
  if ((error as { code?: string } | null)?.code === 'P2002') throw new PostActionError(`Another post already has the slug "${slug}"; choose another slug`)
  throw error
}

// ---------------------------------------------------------------------------
// Saving.

/// What a post can be given when it is created or edited. Fields left out
/// are left as they are (or as their defaults, on create).
export type PostFields = {
  title?: string
  /// Empty makes one from the title, on create and for a draft.
  slug?: string
  /// Markdown.
  content?: string
  tags?: string[]
  /// An image for previews and the page's social card, usually /media/...
  image?: string
  /// A summary for lists and the newsletter; empty uses the opening.
  summary?: string
  /// When the post is dated. A draft's date is set to now each time it is
  /// saved without one, as on the Go site, and publishing sets it to now.
  date?: Date | string
  /// How far along a draft is (the Go site's drafts page sorts by it).
  stage?: number
  /// An unlisted post is published at its URL but left out of lists, feeds
  /// and search.
  unlisted?: boolean
  /// The color its page is drawn in, #rrggbb; empty for the site's own.
  accent?: string
  /// Projects it is about, by slug or id, to link and to unlink; the rest
  /// stay as they are.
  linkProjects?: string[]
  unlinkProjects?: string[]
}

export function toAccent(value: string): string {
  const accent = cleanAccent(value)
  if (accent === null) throw new PostActionError(`"${value}" is not a color; use one such as #3b6ea5, or leave it empty for the site's own`)
  return accent
}

export function toDate(value: Date | string): Date {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw new PostActionError(`"${String(value)}" is not a date; use an ISO 8601 date such as 2026-10-13T09:00:00Z`)
  return date
}

function checkStage(stage: number) {
  if (!Number.isInteger(stage)) throw new PostActionError('The stage is a whole number')
}

/// The author every post has: Greg, the one user carried over from the Go
/// site (BRIEF.md, Admin and auth). Null on a database with no users.
async function author(): Promise<string | null> {
  const user = await db.user.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } })
  return user?.id ?? null
}

/// Room for a long post on a busy database; Prisma's own limits are shorter.
export const SAVING = { maxWait: 10_000, timeout: 20_000 }

/// Makes [change] to the projects the post [postId] is about, and says
/// whether that changed anything.
async function link(tx: Tx, postId: string, change: LinkChange): Promise<boolean> {
  const { changed, missing } = await changeLinks(tx, { postId }, change)
  if (missing.length) throw new PostActionError(`No project has the slug or id "${missing.join('", "')}"`)
  return changed
}

/// Changes the post [slugOrId] as [edit] says and keeps the version that
/// makes, both or neither. One save at a time for each post, and [edit] is
/// given the post as the save before left it; it may refuse by throwing, or
/// give null to leave the post as it is. With [seen], a post saved since is
/// refused before anything else (StalePostError).
async function save(
  slugOrId: string,
  by: By,
  action: RevisionAction,
  edit: (post: BlogPost, tx: Tx) => Promise<Prisma.BlogPostUpdateInput | null> | Prisma.BlogPostUpdateInput | null,
  { seen, restored, links }: { seen?: Date; restored?: number; links?: LinkChange } = {},
): Promise<BlogPost> {
  const { id } = await getPost(slugOrId)
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM blog_posts WHERE id = ${id} FOR UPDATE`
    const post = await tx.blogPost.findUnique({ where: { id } })
    if (!post) throw new PostActionError(`No post has the slug or id "${slugOrId}"`)
    if (seen && seen.getTime() !== post.updatedAt.getTime()) throw new StalePostError(post, seen)
    const data = await edit(post, tx)
    if (!data) return post
    await captureBefore(tx, post)
    // Never the same moment as the save before, which is what tells two
    // readings of a post apart.
    const updatedAt = new Date(Math.max(Date.now(), post.updatedAt.getTime() + 1))
    const saved = await tx.blogPost.update({ where: { id }, data: { ...data, updatedAt } })
    const isLinked = links ? await link(tx, id, links) : false
    await record(tx, saved, action, by, restored, isLinked ? ['projects'] : [])
    return saved
  }, SAVING)
}

/// Creates a draft. Its slug is [fields.slug], or made from the title when
/// that is empty; a slug another post has is refused.
export async function createPost(fields: PostFields, by: By): Promise<BlogPost> {
  const title = capitalizeTitle(fields.title ?? '')
  const slug = fields.slug?.trim() || slugify(title)
  if (!slug) throw new PostActionError('A post needs a title or a slug')
  checkSlug(slug)
  if (fields.stage !== undefined) checkStage(fields.stage)
  const now = new Date()
  const data = {
    id: newId('pst_'),
    userId: await author(),
    slug,
    title,
    content: lineEndings(fields.content ?? ''),
    image: fields.image?.trim() ?? '',
    summary: fields.summary ?? '',
    tags: cleanTags(fields.tags ?? []),
    date: fields.date !== undefined ? toDate(fields.date) : now,
    editedAt: now,
    stage: fields.stage ?? 0,
    unlisted: fields.unlisted ?? false,
    accent: toAccent(fields.accent ?? ''),
    published: false,
  }
  let post: BlogPost
  try {
    post = await db.$transaction(async (tx) => {
      await refuseTakenSlug(tx, slug)
      const made = await tx.blogPost.create({ data })
      await link(tx, made.id, { link: fields.linkProjects })
      await record(tx, made, 'create', by)
      return made
    }, SAVING)
  } catch (error) {
    slugRace(error, slug)
  }
  return withTray(post)
}

/// [post], once what its body shows is in its media tray
/// (src/server/postMedia.ts), and what a restored version had ([more], by
/// storage key). The save is done by then, so a failure here is logged, not
/// the save's; the tray is filled again when it is next listed.
async function withTray(post: BlogPost, more: string[] = []): Promise<BlogPost> {
  try {
    const { attachBody, attachMedia } = await import('#/server/postMedia')
    await attachMedia(post.id, more)
    await attachBody(post.id, post.content)
  } catch (error) {
    console.error(`posts: attaching ${post.slug}'s media to its tray failed:`, error)
  }
  return post
}

/// Edits the post [slugOrId] with [fields]. A draft given an empty slug
/// gets one from its title; a published post's slug cannot change, since
/// links point at it (unpublish it first). editedAt moves when the content
/// changes. A published post's new content is refused when its widgets
/// would be (see publishPost). With [expectedUpdatedAt], the post's
/// updatedAt as the caller last saw it, a post saved by anyone since is
/// refused and left as it is.
export async function updatePost(slugOrId: string, fields: PostFields, by: By, expectedUpdatedAt?: string): Promise<BlogPost> {
  const seen = expectedUpdatedAt === undefined ? undefined : toDate(expectedUpdatedAt)
  let wanted = ''
  let hasNewContent = false
  const edit = async (post: BlogPost, tx: Tx) => {
    const data: Prisma.BlogPostUpdateInput = {}

    const title = fields.title !== undefined ? capitalizeTitle(fields.title) : post.title
    if (fields.title !== undefined) data.title = title

    if (fields.slug !== undefined) {
      const slug = fields.slug.trim() || (post.published ? post.slug : slugify(title))
      if (!slug) throw new PostActionError('A post needs a title or a slug')
      if (slug !== post.slug) {
        if (post.published) throw new PostActionError(`"${post.slug}" is published, so its slug cannot change; unpublish it first`)
        checkSlug(slug)
        await refuseTakenSlug(tx, slug, post.id)
        data.slug = wanted = slug
      }
    }

    if (fields.content !== undefined) {
      const content = lineEndings(fields.content)
      if (content !== post.content) {
        // A published post's readers get what is saved, so its widgets are
        // held to what publishing asks of them; a draft's are not, yet.
        const widgets = post.published ? publishProblem(widgetInfos(content)) : null
        if (widgets) throw new PostActionError(`"${post.slug}" is published, so this cannot be saved yet. ${widgets}`)
        data.content = content
        data.editedAt = new Date()
        hasNewContent = true
      }
    }
    if (fields.tags !== undefined) data.tags = cleanTags(fields.tags)
    if (fields.image !== undefined) data.image = fields.image.trim()
    if (fields.summary !== undefined) data.summary = fields.summary
    if (fields.stage !== undefined) {
      checkStage(fields.stage)
      data.stage = fields.stage
    }
    if (fields.unlisted !== undefined) data.unlisted = fields.unlisted
    if (fields.accent !== undefined) data.accent = toAccent(fields.accent)
    if (fields.date !== undefined) data.date = toDate(fields.date)
    else if (!post.published) data.date = new Date()
    return data
  }

  let saved: BlogPost
  try {
    saved = await save(slugOrId, by, 'update', edit, { seen, links: { link: fields.linkProjects, unlink: fields.unlinkProjects } })
  } catch (error) {
    slugRace(error, wanted)
  }
  return hasNewContent ? withTray(saved) : saved
}

/// Brings the version [number] of the post [slugOrId] back, as a save of its
/// own, so what it replaces is the version before it. What comes back and
/// what stays as it is now are planRestore's to say; it never publishes,
/// unpublishes, moves a published post or emails anyone. Refused when the
/// post has been saved since [expectedUpdatedAt], unless it already says
/// what was asked for: that is this same call, asked again.
export async function restorePost(slugOrId: string, number: number, by: By, expectedUpdatedAt: string): Promise<BlogPost> {
  const seen = toDate(expectedUpdatedAt)
  let slug = ''
  let media: string[] = []
  const edit = async (post: BlogPost, tx: Tx) => {
    const revision = await tx.postRevision.findUnique({ where: { postId_number: { postId: post.id, number } } })
    if (!revision) throw new PostActionError(`"${post.slug}" has no version ${number}`)
    const { plan, data } = await planRestore(tx, post, revision)
    if (!plan.changes.length) return null
    if (seen.getTime() !== post.updatedAt.getTime()) throw new StalePostError(post, seen)
    if (plan.problem) throw new PostActionError(plan.problem)
    slug = revision.slug
    media = revision.media
    const now = new Date()
    if (data.content !== undefined) data.editedAt = now
    if (!post.published) data.date = now
    return data
  }
  let saved: BlogPost
  try {
    saved = await save(slugOrId, by, 'restore', edit, { restored: number })
  } catch (error) {
    slugRace(error, slug)
  }
  return withTray(saved, media)
}

/// Publishes the post [slugOrId] and dates it now, so it is new on the blog
/// and can go to the newsletter. A post that is already published is left
/// as it is, date included. A post pinning a widget production does not
/// have (a local {name}@dev build, or a version not in
/// widgets/manifest.json) is refused, so readers never get a broken widget.
export function publishPost(slugOrId: string, by: By): Promise<BlogPost> {
  return save(slugOrId, by, 'publish', (post) => {
    if (post.published) return null
    if (!post.title.trim()) throw new PostActionError(`"${post.slug}" has no title; give it one before publishing`)
    if (!post.content.trim()) throw new PostActionError(`"${post.slug}" has no content; write something before publishing`)
    const widgets = publishProblem(widgetInfos(post.content))
    if (widgets) throw new PostActionError(`"${post.slug}" cannot be published yet. ${widgets}`)
    return { published: true, date: new Date() }
  })
}

/// Makes the post [slugOrId] a draft again: gone from the site until it is
/// published once more.
export function unpublishPost(slugOrId: string, by: By): Promise<BlogPost> {
  return save(slugOrId, by, 'unpublish', (post) => (post.published ? { published: false } : null))
}

/// Unlists the post [slugOrId] (still at its URL, out of lists, feeds and
/// search), or lists it again with [unlisted] false.
export function setUnlisted(slugOrId: string, unlisted: boolean, by: By): Promise<BlogPost> {
  return save(slugOrId, by, unlisted ? 'unlist' : 'list', (post) => (post.unlisted === unlisted ? null : { unlisted }))
}

/// Deletes the post [slugOrId] for good, its versions with it, returning it
/// as it was.
export async function deletePost(slugOrId: string): Promise<BlogPost> {
  const post = await getPost(slugOrId)
  await db.blogPost.delete({ where: { id: post.id } })
  return post
}

// ---------------------------------------------------------------------------
// Listing and previewing.

/// Whether a list has some kind of post in it, alone, or not at all.
export type Including = 'include' | 'exclude' | 'only'

export type ListOptions = {
  /// Drafts (unpublished posts). Default include.
  drafts?: Including
  /// Unlisted posts. Default include.
  unlisted?: Including
  /// Words to find in the title, slug or content, or a tag.
  query?: string
  /// At most this many (default 50, at most 500).
  limit?: number
  offset?: number
}

/// A post without its content, for lists.
export type PostSummary = Pick<BlogPost, 'id' | 'slug' | 'title' | 'published' | 'unlisted' | 'stage' | 'date' | 'editedAt' | 'tags' | 'image' | 'accent' | 'views'> & {
  /// The post's summary, else the opening of its content.
  summary: string
}

const SUMMARY_WORDS = 50

export function summaryOf(post: BlogPost): PostSummary {
  return {
    id: post.id,
    slug: post.slug,
    title: post.title,
    published: post.published,
    unlisted: post.unlisted,
    stage: post.stage,
    date: post.date,
    editedAt: post.editedAt,
    tags: post.tags,
    image: post.image,
    accent: post.accent,
    views: post.views,
    summary: post.summary.trim() || summarize(post.content, SUMMARY_WORDS),
  }
}

/// Posts newest first, as summaries: drafts alone are sorted as the Go
/// site's drafts page sorts them, furthest along and then last edited
/// first. [total] counts every post that matched, before limit and offset.
export async function listPosts(options: ListOptions = {}): Promise<{ total: number; posts: PostSummary[] }> {
  const drafts = options.drafts ?? 'include'
  const unlisted = options.unlisted ?? 'include'
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 50), 1), 500)
  const offset = Math.max(Math.floor(options.offset ?? 0), 0)

  const and: Prisma.BlogPostWhereInput[] = []
  if (drafts === 'exclude') and.push({ published: true })
  if (drafts === 'only') and.push({ published: false })
  if (unlisted === 'exclude') and.push({ unlisted: false })
  if (unlisted === 'only') and.push({ unlisted: true })
  const query = options.query?.trim()
  if (query) {
    and.push({
      OR: [
        { title: { contains: query, mode: 'insensitive' } },
        { slug: { contains: query, mode: 'insensitive' } },
        { content: { contains: query, mode: 'insensitive' } },
        { tags: { has: query.toLowerCase() } },
      ],
    })
  }
  const where: Prisma.BlogPostWhereInput = { AND: and }
  const orderBy: Prisma.BlogPostOrderByWithRelationInput[] =
    drafts === 'only' ? [{ stage: 'desc' }, { editedAt: 'desc' }, { id: 'asc' }] : [{ date: 'desc' }, { id: 'asc' }]

  const [total, posts] = await Promise.all([db.blogPost.count({ where }), db.blogPost.findMany({ where, orderBy, take: limit, skip: offset })])
  return { total, posts: posts.map(summaryOf) }
}

/// [markdown] as the post page renders it for the admin, and the summary it
/// would get without one of its own.
export async function renderPreview(markdown: string): Promise<{ html: string; summary: string }> {
  return { html: await renderMarkdown(markdown, { media: mediaInfo, admin: true }), summary: summarize(markdown) }
}
