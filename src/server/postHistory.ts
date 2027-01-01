// A post's saved versions (BRIEF.md, Saves and versions), in the
// post_revisions table.
//
// - Every save makes one, whichever way it came: src/server/postActions.ts
//   does each save and record() in one transaction, so there is never one
//   without the other.
// - A version is the whole post as it was: its markdown to the letter (which
//   is where its photos, videos and widget pins are), its other fields, its
//   times, and what was in its media tray. No file is ever deleted from
//   storage, so an old version still shows what it showed.
// - Versions are only added. Restoring one is a save like any other, so what
//   it replaced is the version before it.
// - A post changed some other way (a script, or the old site in the moments
//   of a deploy) is kept as it was found before the next save changes it.
// - None of it is public: only the editor and the MCP read it, each behind
//   its own check.

import type { BlogPost, PostRevision, Prisma } from '#/generated/prisma/client'
import { isTrayKey } from '#/lib/gallery'
import { mediaPath } from '#/lib/media'
import { parsePin, pinText } from '#/lib/widgets'
import { db } from '#/server/db'
import { mediaKeysIn, widgetInfos } from '#/server/markdown'
import { publishProblem } from '#/server/widgets'

export type Tx = Prisma.TransactionClient

/// Who is saving: the web editor, or something over the MCP, by the name an
/// app gave itself when it was allowed in (none for MCP_TOKEN).
export type By = { source: 'web' | 'mcp'; client?: string }

export type RevisionAction = 'baseline' | 'create' | 'update' | 'publish' | 'unpublish' | 'unlist' | 'list' | 'restore'

/// What a version keeps of the post itself.
const KEPT = ['title', 'slug', 'content', 'summary', 'image', 'tags', 'date', 'editedAt', 'stage', 'published', 'unlisted', 'accent'] as const

/// What a person would say changed. editedAt follows the content, and a
/// draft's date moves with every save.
const SAID = ['title', 'slug', 'content', 'summary', 'image', 'tags', 'date', 'stage', 'published', 'unlisted', 'accent'] as const

type State = Pick<BlogPost, (typeof KEPT)[number]>

export const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => x === b[i]) : a === b)

const differences = (from: State, to: State): string[] => SAID.filter((field) => !same(from[field], to[field]) && (field !== 'date' || (from.published && to.published)))

/// Every file a version has: what was in the tray, and what its body shows.
const mediaOf = (tray: string[], content: string) => [...new Set([...tray, ...mediaKeysIn(content).filter(isTrayKey)])]

const latest = (tx: Tx, postId: string) => tx.postRevision.findFirst({ where: { postId }, orderBy: { number: 'desc' } })

async function add(tx: Tx, post: BlogPost, before: PostRevision | null, how: { action: RevisionAction; by?: By; restored?: number; also?: string[] }): Promise<PostRevision> {
  const tray = await tx.postMedia.findMany({ where: { postId: post.id }, orderBy: { position: 'asc' }, select: { key: true } })
  return tx.postRevision.create({
    data: {
      postId: post.id,
      number: (before?.number ?? 0) + 1,
      savedAt: post.updatedAt,
      action: how.action,
      source: how.by?.source ?? '',
      client: how.by?.client ?? '',
      restored: how.restored,
      changed: before ? [...differences(before, post), ...(how.also ?? [])] : [],
      ...(Object.fromEntries(KEPT.map((field) => [field, post[field]])) as State),
      media: mediaOf(tray.map((m) => m.key), post.content),
    },
  })
}

/// Keeps [post], about to be saved over, if its latest version is not what
/// it says. For a transaction that holds the post's row.
export async function captureBefore(tx: Tx, post: BlogPost): Promise<void> {
  const last = await latest(tx, post.id)
  if (!last || KEPT.some((field) => !same(last[field], post[field]))) await add(tx, post, last, { action: 'baseline' })
}

/// Keeps [post] as it has just been saved, in the save's own transaction.
/// [also] is what else the save changed that no version has: its projects.
export async function record(tx: Tx, post: BlogPost, action: RevisionAction, by: By, restored?: number, also?: string[]): Promise<void> {
  await add(tx, post, await latest(tx, post.id), { action, by, restored, also })
}

// ---------------------------------------------------------------------------
// Reading them

/// A version in a list, without its content.
export type RevisionSummary = {
  /// Its number: 1 is the post's first.
  revision: number
  /// ISO 8601.
  savedAt: string
  action: RevisionAction
  /// web, mcp, or empty when it is not known.
  source: string
  /// The app that saved it, by the name it gave itself.
  client: string
  /// The version a restore brought back.
  restored: number | null
  /// What it changed from the one before.
  changed: string[]
  title: string
  slug: string
  published: boolean
  unlisted: boolean
}

const summary = (r: Omit<PostRevision, 'content'>): RevisionSummary => ({
  revision: r.number,
  savedAt: r.savedAt.toISOString(),
  action: r.action as RevisionAction,
  source: r.source,
  client: r.client,
  restored: r.restored,
  changed: r.changed,
  title: r.title,
  slug: r.slug,
  published: r.published,
  unlisted: r.unlisted,
})

/// The versions of the post [postId], newest first: at most [limit], from
/// before the version numbered [before] when it is given.
export async function listRevisions(postId: string, { limit = 50, before }: { limit?: number; before?: number } = {}): Promise<{ total: number; revisions: RevisionSummary[] }> {
  const [total, rows] = await Promise.all([
    db.postRevision.count({ where: { postId } }),
    db.postRevision.findMany({ where: { postId, ...(before !== undefined && { number: { lt: before } }) }, orderBy: { number: 'desc' }, take: limit, omit: { content: true } }),
  ])
  return { total, revisions: rows.map(summary) }
}

/// What restoring a version would do to the post as it is now.
export type RestorePlan = {
  /// The post's updatedAt this was worked out from. Restoring asks for it
  /// back, so nothing saved since is replaced unseen.
  expectedUpdatedAt: string
  /// The fields that would change. None when the post says the same already.
  changes: string[]
  /// What stays as it is now although the version differs, and why.
  keeps: { field: string; why: string }[]
  /// Why it cannot be restored, or null.
  problem: string | null
}

export type Revision = RevisionSummary & {
  content: string
  summary: string
  image: string
  tags: string[]
  stage: number
  /// #rrggbb, or empty for the site's own color.
  accent: string
  /// ISO 8601.
  date: string
  editedAt: string
  /// Its photos and videos, /media/..., shown or only in the tray.
  media: string[]
  /// The widgets it embeds, as {name}@{version}.
  widgets: string[]
  /// Restoring it, as things are now.
  restore: RestorePlan
}

export const pins = (content: string) => [...new Set(widgetInfos(content).flatMap((info) => parsePin(info) ?? []).map(pinText))]

/// The version [number] of [post], or null when it has no such version.
export async function getRevision(post: BlogPost, number: number): Promise<Revision | null> {
  const r = await db.postRevision.findUnique({ where: { postId_number: { postId: post.id, number } } })
  if (!r) return null
  const { plan } = await planRestore(db, post, r)
  return {
    ...summary(r),
    content: r.content,
    summary: r.summary,
    image: r.image,
    tags: r.tags,
    stage: r.stage,
    accent: r.accent,
    date: r.date.toISOString(),
    editedAt: r.editedAt.toISOString(),
    media: r.media.map(mediaPath),
    widgets: pins(r.content),
    restore: plan,
  }
}

// ---------------------------------------------------------------------------
// Restoring

/// Works out what bringing [r] back changes in [post], and what it leaves
/// alone. What a post says comes back. Whether it is out, its date, and for
/// a published post its address and who can find it do not: those have
/// already happened to its readers, and each has a button of its own.
export async function planRestore(tx: Tx, post: BlogPost, r: PostRevision): Promise<{ plan: RestorePlan; data: Prisma.BlogPostUpdateInput }> {
  const data: Prisma.BlogPostUpdateInput = {}
  const keeps: RestorePlan['keeps'] = []
  if (r.title !== post.title) data.title = r.title
  if (r.content !== post.content) data.content = r.content
  if (r.summary !== post.summary) data.summary = r.summary
  if (r.image !== post.image) data.image = r.image
  if (!same(r.tags, post.tags)) data.tags = r.tags
  if (r.stage !== post.stage) data.stage = r.stage
  if (r.accent !== post.accent) data.accent = r.accent

  if (r.slug !== post.slug) {
    if (post.published) keeps.push({ field: 'slug', why: 'A published post keeps its address, since links point at it' })
    else if (await tx.blogPost.findUnique({ where: { slug: r.slug }, select: { id: true } })) keeps.push({ field: 'slug', why: `Another post has the address "${r.slug}" now` })
    else data.slug = r.slug
  }
  if (r.unlisted !== post.unlisted) {
    if (post.published) keeps.push({ field: 'unlisted', why: 'Who can find a published post does not change' })
    else data.unlisted = r.unlisted
  }
  if (r.published !== post.published) keeps.push({ field: 'published', why: post.published ? 'It stays published' : 'It stays a draft' })
  if (post.published && r.published && !same(r.date, post.date)) keeps.push({ field: 'date', why: 'A published post keeps its date' })

  return { plan: { expectedUpdatedAt: post.updatedAt.toISOString(), changes: Object.keys(data), keeps, problem: post.published ? readersProblem(r) : null }, data }
}

/// Why readers cannot be given [r], as publishing would refuse it.
function readersProblem(r: PostRevision): string | null {
  if (!r.title.trim()) return 'This version has no title, and the post is published'
  if (!r.content.trim()) return 'This version has no content, and the post is published'
  const widgets = publishProblem(widgetInfos(r.content))
  return widgets && `The post is published, and this version cannot be. ${widgets}`
}
