// Posts made into what the pages draw (src/lib/views.ts), with the Go
// templates' filters (internal/templates.go and pongo2's builtins) done the
// way Go did them.

import type { BlogPost } from '#/generated/prisma/client'
import type { ListedView, MetaView, PostView } from '#/lib/views'
import { isKnownAdmin } from '#/server/admin'
import { renderMarkdown, summarize } from '#/server/markdown'
import { mediaInfo } from '#/server/media'
import { fallbackFormat, mediaKey, resizable, sizedPath } from '#/lib/media'
import { readTime, wordCount } from '#/server/posts'

const DAY = 24 * 60 * 60 * 1000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const pad = (n: number, size = 2) => String(n).padStart(size, '0')

/// A time as Go's time.Time printed one read from the database
/// ("2024-05-09 20:18:12.498 +0000 +0000"): the timestamps are UTC with no
/// zone, which lib/pq read as a zone with no name.
export function goTime(date: Date): string {
  const ms = date.getUTCMilliseconds()
  const fraction = ms ? `.${pad(ms, 3)}`.replace(/0+$/, '') : ''
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}${fraction} +0000 +0000`
  )
}

/// The start of [date]'s day, as Go's filters took a time: by its
/// year-month-day only.
const dayOf = (date: Date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())

/// Go's "Jan _2, 2006": the day padded with a space, not a zero.
function longDate(day: number): string {
  const d = new Date(day)
  return `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, ' ')}, ${d.getUTCFullYear()}`
}

/// The isoformat filter: "Today" for today, "Jan  2" within 200 days, else
/// "Jan  2, 2006"; with [long], always the last.
export function isoformat(date: Date, long = false, now = Date.now()): string {
  const day = dayOf(date)
  const full = longDate(day)
  if (long) return full
  if (now - day < DAY) return 'Today'
  if (now - day < 200 * DAY) return full.slice(0, -6)
  return full
}

/// A date as the pages show it: 2026-01-02.
export const isoDate = (date: Date) => date.toISOString().slice(0, 10)

/// The isodateolderdays filter: whether [date]'s day began over [days] days ago.
export const olderThanDays = (date: Date, days: number, now = Date.now()) => dayOf(date) < now - days * DAY

/// pongo2's truncatechars: cut to [length] characters with "..." in the
/// last three when it is longer.
export function truncateChars(text: string, length: number): string {
  const chars = [...text]
  if (length >= chars.length) return text
  return length >= 3 ? chars.slice(0, length - 3).join('') + '...' : chars.slice(0, length).join('')
}

/// A post's summary for its page's description: its summary field, else
/// the opening of its content.
export const description = (post: Pick<BlogPost, 'summary' | 'content'>) => post.summary || summarize(post.content)

/// Whether this request is the admin's, as the request middleware found
/// (src/start.ts); false outside a request (tests).
const admin = (): boolean => isKnownAdmin()

/// The meta line's facts. Views and score are the admin's to see, so
/// nobody else's page carries them.
export function meta(post: BlogPost, now = Date.now()): MetaView {
  const words = wordCount(post.content)
  const own = admin()
  return {
    dateTime: goTime(post.date),
    dateLabel: isoDate(post.date),
    words,
    readMinutes: readTime(words),
    published: post.published,
    votesTotal: post.votesTotal,
    votesUsers: post.votesUsers,
    views: own ? post.views : 0,
    score: own ? post.score : 0,
    fresh7: !olderThanDays(post.date, 7, now),
    fresh30: !olderThanDays(post.date, 30, now),
  }
}

/// About two lines of words.
const PREVIEW_WORDS = 24

/// What a list says of a post, the same in every list: its summary in full,
/// else the first words of its content.
const listSummary = (post: Pick<BlogPost, 'summary' | 'content'>) => post.summary.trim() || summarize(post.content, PREVIEW_WORDS)

/// The width a small square picture is asked for at: enough for 96px on the
/// sharpest screens.
const THUMB_WIDTH = 320

/// The small picture of each featured image in [images], by the image: a
/// copy of one the site keeps, any other as it is. None for an empty one, or
/// one the site has no file for, rather than a broken picture.
export async function thumbs(images: string[]): Promise<Map<string, string>> {
  const keys = new Map(images.flatMap((image) => (image ? [[image, mediaKey(image)] as const] : [])))
  const infos = await mediaInfo([...keys.values()].filter((key) => key !== null))
  return new Map(
    [...keys].flatMap(([image, key]) => {
      if (!key) return [[image, image] as const]
      const info = infos.get(key)
      if (!info || info.kind === 'video') return []
      return [[image, resizable(info) ? sizedPath(key, info, THUMB_WIDTH, 'webp') : image] as const]
    }),
  )
}

/// Posts in a short list (home, a post's recommended ones, a project's, the
/// 404 page), each with its featured image if it has one.
export async function cards(posts: BlogPost[]): Promise<ListedView[]> {
  const images = await thumbs(posts.map((post) => post.image))
  return posts.map((post) => ({ slug: post.slug, title: post.title, meta: meta(post), thumb: images.get(post.image), summary: listSummary(post) }))
}

/// Posts in the blog's own lists: the same, with their tags.
export async function previews(posts: BlogPost[]): Promise<ListedView[]> {
  const list = await cards(posts)
  return list.map((view, i) => ({ ...view, tags: posts[i]!.tags }))
}

/// The width a social card's image is asked for at: near the 1200 that
/// Open Graph cards want.
const SOCIAL_WIDTH = 1280

/// A post's image for its social card: a copy of the stored image near 1200
/// wide (src/lib/media.ts) in its own format, which every card reader
/// takes; any other image as it is.
export async function socialImage(image: string): Promise<string> {
  const key = mediaKey(image)
  if (!key) return image
  const info = (await mediaInfo([key])).get(key)
  return resizable(info) ? sizedPath(key, info, SOCIAL_WIDTH, fallbackFormat(info.format)) : image
}

export async function postView(post: BlogPost, notified: number | null): Promise<PostView> {
  const edited = post.editedAt ?? post.date
  return {
    id: post.id,
    slug: post.slug,
    title: post.title,
    meta: meta(post),
    html: await renderMarkdown(post.content, { url: `/blog/${post.slug}`, media: mediaInfo, admin: admin() }),
    tags: post.tags,
    published: post.published,
    votesTotal: post.votesTotal,
    votesUsers: post.votesUsers,
    outOfDate: olderThanDays(edited, 365) ? isoDate(edited) : null,
    notified,
  }
}
