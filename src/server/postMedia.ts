// A post's media tray (BRIEF.md, Gallery, media tray and large view): the
// images and videos kept with a post, whether or not its body shows them,
// in the post_media table. A project has one too, in project_media, which is
// the same in every way; whose is meant is told by the id, pst_... or
// prj_....
//
// - Anything uploaded from the post's editor (the tray's Upload, paste, drop,
//   Replace, the featured image) or for the post through the MCP is attached.
// - Whatever the body shows counts as in the tray with no backfill: it is
//   attached when the post is saved and when its tray is listed, so taking
//   a line out of the body later leaves the item in the tray.
// - Detaching deletes the link only; no stored file is ever deleted.
// - A new post that has not been saved has no id and so no tray; its first
//   save attaches what its body shows.
//
// The tray is in the order the items were taken, from the time read from
// each upload's metadata (src/server/takenAt.ts), and where that is not
// known, the time it was attached, which for an upload is when it came.

import { isTrayKey } from '#/lib/gallery'
import { isVideoKey, mediaKey, mediaPath, type MediaInfo } from '#/lib/media'
import { isProjectId } from '#/lib/projectIds'
import { db } from '#/server/db'
import { mediaKeysIn } from '#/server/markdown'
import { mediaInfo } from '#/server/media'
import { PostActionError } from '#/server/postActions'
import type { Tx } from '#/server/postHistory'

/// One item of a post's tray.
export type TrayItem = {
  key: string
  /// Its site path, /media/{key}, as a post's markdown uses it.
  path: string
  kind: 'image' | 'video'
  width: number | null
  height: number | null
  bytes: number | null
  /// ISO 8601, when known.
  takenAt: string | null
  /// ISO 8601: when it was attached.
  attachedAt: string
  /// Whether the body shows it (in the content given, or the post's own).
  used: boolean
  /// What the site knows of the file, for its thumbnail; null when nothing
  /// is known yet.
  info: MediaInfo | null
}

/// The storage key of a /media/ path or a bare key, or null for anything a
/// tray cannot hold.
export function trayKey(pathOrKey: string): string | null {
  const s = pathOrKey.trim().replace(/^https?:\/\/[^/]+/, '')
  const key = s.startsWith('/media/') ? mediaKey(s) : mediaKey(`/media/${s.replace(/^\/+/, '')}`)
  return key && isTrayKey(key) ? key : null
}

/// The rows of the tray of the post or project [owner].
function tray(tx: Tx, owner: string) {
  type Items = { key: string; position: number }[]
  const select = { key: true, position: true, createdAt: true }
  const orderBy = { position: 'asc' } as const
  return isProjectId(owner)
    ? {
        rows: () => tx.projectMedia.findMany({ where: { projectId: owner }, select, orderBy }),
        add: (items: Items) => tx.projectMedia.createMany({ data: items.map((item) => ({ ...item, projectId: owner })), skipDuplicates: true }),
        remove: (keys: string[]) => tx.projectMedia.deleteMany({ where: { projectId: owner, key: { in: keys } } }),
      }
    : {
        rows: () => tx.postMedia.findMany({ where: { postId: owner }, select, orderBy }),
        add: (items: Items) => tx.postMedia.createMany({ data: items.map((item) => ({ ...item, postId: owner })), skipDuplicates: true }),
        remove: (keys: string[]) => tx.postMedia.deleteMany({ where: { postId: owner, key: { in: keys } } }),
      }
}

/// Attaches [keys] to the post [postId] after what it has, in their order;
/// one it has already keeps its place. Returns how many were new.
export async function attachMedia(postId: string, keys: string[]): Promise<number> {
  const wanted = [...new Set(keys.filter(isTrayKey))]
  if (!wanted.length) return 0
  return db.$transaction(async (tx) => {
    const { rows, add } = tray(tx, postId)
    const had = await rows()
    const have = new Set(had.map((r) => r.key))
    let next = had.reduce((n, r) => Math.max(n, r.position + 1), 0)
    const fresh = wanted.filter((k) => !have.has(k))
    if (!fresh.length) return 0
    return (await add(fresh.map((key) => ({ key, position: next++ })))).count
  })
}

/// Attaches what [content] shows to the post [postId].
export const attachBody = (postId: string, content: string) => attachMedia(postId, shownBy(content))

/// The files [content] shows that a tray can hold, as the post's page
/// reads it (src/server/markdown.ts).
const shownBy = (content: string) => mediaKeysIn(content).filter(isTrayKey)

/// Detaches [keys] from the post [postId]. A key [content] still shows is
/// refused, since it would be back in the tray at once; nothing is deleted
/// from storage. Returns how many were detached.
export async function detachMedia(postId: string, keys: string[], content: string): Promise<number> {
  const used = new Set(shownBy(content))
  const shown = keys.filter((k) => used.has(k))
  const noun = isProjectId(postId) ? 'project' : 'post'
  if (shown.length) throw new PostActionError(`The ${noun} shows ${shown.map(mediaPath).join(', ')}; take ${shown.length === 1 ? 'it' : 'them'} out of the ${noun} first`)
  return (await tray(db, postId).remove(keys)).count
}

/// The post's tray, attaching first what [content] (the post's own, or the
/// editor's text as it is now) shows.
export async function listPostMedia(post: { id: string; content: string }, content = post.content): Promise<TrayItem[]> {
  await attachBody(post.id, content)
  const rows = await tray(db, post.id).rows()
  const keys = rows.map((r) => r.key)
  const [infos, files] = await Promise.all([mediaInfo(keys), db.media.findMany({ where: { key: { in: keys } }, select: { key: true, takenAt: true, bytes: true } })])
  const facts = new Map(files.map((f) => [f.key, f]))
  const used = new Set(shownBy(content))
  const items = rows.map((row) => {
    const info = infos.get(row.key) ?? null
    const file = facts.get(row.key)
    return {
      order: (file?.takenAt ?? row.createdAt).getTime(),
      position: row.position,
      item: {
        key: row.key,
        path: mediaPath(row.key),
        kind: info?.kind ?? (isVideoKey(row.key) ? 'video' : 'image'),
        width: info?.width ?? null,
        height: info?.height ?? null,
        bytes: file?.bytes ?? null,
        takenAt: file?.takenAt?.toISOString() ?? null,
        attachedAt: row.createdAt.toISOString(),
        used: used.has(row.key),
        info,
      } satisfies TrayItem,
    }
  })
  items.sort((a, b) => a.order - b.order || a.position - b.position)
  return items.map((i) => i.item)
}

/// Whether the site has the file [key]: recorded in the media table, or in
/// storage.
export async function mediaExists(key: string): Promise<boolean> {
  if (await db.media.findUnique({ where: { key }, select: { key: true } })) return true
  const { storage } = await import('#/server/storage')
  return !!(await storage().head(key))
}
