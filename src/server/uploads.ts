import { BusyError, cleanUpload } from '#/server/images'
import { recordImage } from '#/server/media'
import { storage } from '#/server/storage'

// Images for posts, put in storage (the Railway bucket, or a directory on
// disk without one) where the Go site put them in the DigitalOcean Space
// (internal/upload.go): images/a/{unix seconds}{ext}, referenced from posts
// by the site path that serves them (/media/...). Each is cleaned first
// (src/server/images.ts: no metadata, rotation baked in, HEIC made JPEG, at
// most 4000 pixels on its long side) and its size recorded in the media
// table. Videos are src/server/video.ts's.
//
// A key is never reused: its variants are kept by its key and served as
// immutable, so a second upload in the same second as another with the same
// extension gets images/a/{unix}-2{ext}, and so on.

/// The extension of [name] as Go's path.Ext gives it (from the last dot of
/// the last segment), kept only when it is a plain one like `.png`.
export function extension(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  const ext = dot >= 0 ? base.slice(dot) : ''
  return /^\.[A-Za-z0-9]{1,10}$/.test(ext) ? ext : ''
}

/// Keys handed out by this process and not yet stored.
const claimed = new Set<string>()

/// A key under [prefix] from the time, `{prefix}{unix}{ext}`, or with -2,
/// -3... when that one is taken, held until [use] is done with it.
export async function freshKey<T>(prefix: string, ext: string, use: (key: string) => Promise<T>): Promise<T> {
  const unix = Math.floor(Date.now() / 1000)
  for (let n = 1; ; n++) {
    const key = `${prefix}${unix}${n === 1 ? '' : `-${n}`}${ext}`
    if (claimed.has(key)) continue
    claimed.add(key)
    try {
      if (await storage().head(key)) continue
      return await use(key)
    } finally {
      claimed.delete(key)
    }
  }
}

/// The largest image taken.
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024

const IMAGE_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.svg': 'image/svg+xml',
}

/// The type of the image named [name], by its extension, or null when that
/// is not one the site takes.
export const imageType = (name: string): string | null => IMAGE_TYPES[extension(name).toLowerCase()] ?? null

/// An upload refused for what it is, with a reason to show.
export class UploadRefusal extends Error {}

/// Clean an image, put it in storage, record its size and when it was
/// taken, attach it to the post [post] (an id) when given, and return the
/// path a post uses for it, `/media/images/a/{unix}{ext}`. Throws
/// UploadRefusal when a photo cannot be decoded.
export async function uploadImage(bytes: Uint8Array, contentType: string, originalName: string, post?: string): Promise<string> {
  let cleaned
  try {
    cleaned = await cleanUpload(bytes, extension(originalName))
  } catch (error) {
    // Too busy is not a bad image: the caller says to try again.
    if (error instanceof BusyError) throw error
    throw new UploadRefusal(`${originalName || 'The image'} could not be read (${error instanceof Error ? error.message : error})`)
  }
  return freshKey('images/a/', cleaned.ext, async (key) => {
    await storage().put(key, cleaned.bytes, cleaned.bytes.byteLength, cleaned.contentType || contentType || 'application/octet-stream')
    await recordImage(key, cleaned.facts, cleaned.bytes.byteLength, cleaned.takenAt)
    if (post) await attachUpload(post, key)
    return `/media/${key}`
  })
}

/// Puts a new upload [key] in the post [post]'s tray (src/server/postMedia.ts).
/// The file is stored by then, so a post gone meanwhile is logged, not an
/// error to the upload.
export async function attachUpload(post: string, key: string) {
  try {
    const { attachMedia } = await import('#/server/postMedia')
    await attachMedia(post, [key])
  } catch (error) {
    console.error(`uploads: attaching ${key} to ${post} failed:`, error instanceof Error ? error.message : error)
  }
}
