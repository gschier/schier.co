import type { Media } from '#/generated/prisma/client'
import { isVideoKey, type MediaInfo } from '#/lib/media'
import { db } from '#/server/db'
import { imageFacts, type ImageFacts } from '#/server/images'
import { storage } from '#/server/storage'

// The media table (BRIEF.md, Responsive images and video): what the site
// knows about each stored image and video, by key. A new upload is recorded
// when it is stored. An image from before (the old site's) is probed the
// first time a post shows it, and the answer kept, so it is read once.

const info = (row: Media): MediaInfo => ({
  kind: row.kind === 'video' ? 'video' : 'image',
  format: row.format,
  width: row.width,
  height: row.height,
  animated: row.animated,
  status: (['ready', 'processing', 'failed', 'unreadable'] as const).find((s) => s === row.status) ?? 'ready',
  poster: row.poster,
  duration: row.duration,
  error: row.error,
  takenAt: row.takenAt?.toISOString() ?? null,
})

/// Records an image's facts under [key], and when it was taken if that is
/// known (an upload's, read before its metadata was stripped).
export async function recordImage(key: string, facts: ImageFacts | null, bytes?: number, takenAt?: Date | null) {
  const taken = takenAt ? { takenAt } : {}
  const data = facts
    ? { kind: 'image', format: facts.format, width: facts.width, height: facts.height, animated: facts.animated, status: 'ready', bytes: bytes ?? null, error: null, ...taken }
    : { kind: 'image', status: 'unreadable', bytes: bytes ?? null, ...taken }
  await db.media.upsert({ where: { key }, create: { key, ...data }, update: data })
}

/// How long a render waits for images it has never seen to be probed; the
/// rest finish in the background and the post shows them plainly until then.
const PROBE_WAIT_MS = 1500

/// How many probes run at once.
const PROBES = 3

/// Keys that could not be probed (missing, or storage failing), and when,
/// so a render does not ask again for a while.
const missed = new Map<string, number>()
const MISS_MS = 10 * 60 * 1000
const probing = new Map<string, Promise<MediaInfo | null>>()

/// What is known of each of [keys], probing images never seen before.
/// Never throws: a key with nothing known is left out, and its post shows
/// it plainly.
export async function mediaInfo(keys: string[], wait = PROBE_WAIT_MS): Promise<Map<string, MediaInfo>> {
  const found = new Map<string, MediaInfo>()
  const wanted = [...new Set(keys)]
  // A restart may have cut a video's conversion short. resumeVideos looks
  // once, and again only if looking failed.
  void import('#/server/video').then((video) => video.resumeVideos())
  if (!wanted.length) return found
  try {
    for (const row of await db.media.findMany({ where: { key: { in: wanted } } })) found.set(row.key, info(row))
  } catch (error) {
    console.error(`media: looking up ${wanted.length} keys failed:`, error)
    return found
  }
  const now = Date.now()
  const unknown = wanted.filter((k) => !found.has(k) && !isVideoKey(k) && !((missed.get(k) ?? 0) > now - MISS_MS))
  if (!unknown.length) return found
  const done = probeAll(unknown).then((all) => {
    for (const [k, v] of all) found.set(k, v)
  })
  await Promise.race([done, new Promise((r) => setTimeout(r, wait).unref?.())])
  return new Map(found)
}

async function probeAll(keys: string[]): Promise<Map<string, MediaInfo>> {
  const out = new Map<string, MediaInfo>()
  let i = 0
  const worker = async () => {
    while (i < keys.length) {
      const key = keys[i++]!
      const got = await probe(key)
      if (got) out.set(key, got)
    }
  }
  await Promise.all(Array.from({ length: Math.min(PROBES, keys.length) }, worker))
  return out
}

/// The first bytes are read first; most images say their size there.
const HEAD_BYTES = 256 * 1024
/// The largest image read whole to find its size.
const MAX_PROBE_BYTES = 60 * 1024 * 1024

/// Reads an image from storage once and records its facts, or that it
/// cannot be decoded. Null, and nothing recorded, when it is missing or
/// storage fails, so a later render tries again.
export function probe(key: string): Promise<MediaInfo | null> {
  let pending = probing.get(key)
  if (!pending) {
    pending = probeOnce(key).finally(() => probing.delete(key))
    probing.set(key, pending)
  }
  return pending
}

async function probeOnce(key: string): Promise<MediaInfo | null> {
  try {
    let facts: ImageFacts | null = null
    const head = await read(key, `bytes=0-${HEAD_BYTES - 1}`)
    if (!head) {
      missed.set(key, Date.now())
      return null
    }
    // A GIF or WebP is read whole to tell whether it moves.
    if (head.whole || !/^(GIF8|RIFF)/.test(Buffer.from(head.bytes.subarray(0, 4)).toString('latin1'))) {
      facts = await imageFacts(head.bytes).catch(() => null)
    }
    let size = head.size
    if (!facts && !head.whole) {
      const whole = await read(key)
      if (!whole) {
        missed.set(key, Date.now())
        return null
      }
      size = whole.size
      facts = await imageFacts(whole.bytes).catch(() => null)
    }
    await recordImage(key, facts, size)
    return facts
      ? { kind: 'image', ...facts, status: 'ready', poster: null, duration: null, error: null }
      : { kind: 'image', format: '', width: null, height: null, animated: false, status: 'unreadable', poster: null, duration: null, error: null }
  } catch (error) {
    console.error(`media: probing ${key} failed:`, error instanceof Error ? error.message : error)
    missed.set(key, Date.now())
    return null
  }
}

/// [key]'s bytes from storage, or the part [range] asks for, with its
/// whole size and whether they are all of it. Null when it is missing or
/// too large to read.
async function read(key: string, range?: string): Promise<{ bytes: Uint8Array; size: number; whole: boolean } | null> {
  const object = await storage().get(key, range)
  if (!object) return null
  if (object.size > MAX_PROBE_BYTES && !object.range) {
    await object.body.cancel()
    return null
  }
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer())
  return { bytes, size: object.size, whole: !object.range || object.range.end + 1 >= object.size }
}

/// Reads all of [key] from storage, up to [max] bytes. Null when it is
/// missing or larger.
export async function readWhole(key: string, max = MAX_PROBE_BYTES): Promise<Uint8Array | null> {
  const object = await storage().get(key)
  if (!object) return null
  if (object.size > max) {
    await object.body.cancel()
    return null
  }
  return new Uint8Array(await new Response(object.body).arrayBuffer())
}
