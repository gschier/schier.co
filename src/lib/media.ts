// Addresses of stored images, their resized variants and videos (BRIEF.md,
// Responsive images and video), shared by the server, the renderer and the
// editor. Pure: no storage, no sharp.
//
// A variant of the stored image {key} at a width from WIDTHS, in a format of
// FORMATS, is the storage key `variants/{key}/{width}.{format}`, served at
// /media/variants/{key}/{width}.{format}. The media route makes it on its
// first request and keeps it (src/server/variants.ts); any other width or
// format is refused, never made.

/// The widths a variant may have, in pixels.
export const WIDTHS = [320, 640, 960, 1280, 1920, 2560] as const

/// The formats a variant may have: WebP, and the original's own as the
/// fallback (src/server/variants.ts: fallbackFormat).
export const FORMATS = ['webp', 'jpg', 'png'] as const
export type VariantFormat = (typeof FORMATS)[number]

/// The largest source, in pixels, a variant is made from. A larger one is
/// served as it is.
export const MAX_SOURCE_PIXELS = 50_000_000

/// The storage key prefix of variants.
export const VARIANTS = 'variants/'

/// The event the editor's body sends up when a video it shows has finished
/// converting (or failed), so the preview is drawn again.
export const MEDIA_CHANGED = 'media-changed'

/// The storage key prefix of converted videos and their posters.
export const VIDEOS = 'video/'

/// What the site knows about a stored file (the media table, src/server/media.ts).
export type MediaInfo = {
  kind: 'image' | 'video'
  /// jpeg, png, gif, webp, svg, tiff, heif, avif; mp4 for a video.
  format: string
  width: number | null
  height: number | null
  animated: boolean
  /// ready; processing (a video being converted); failed (a video whose
  /// conversion failed); unreadable (an image that could not be decoded).
  status: 'ready' | 'processing' | 'failed' | 'unreadable'
  /// A video's poster frame, an image's key.
  poster: string | null
  /// A video's length, in seconds.
  duration: number | null
  error: string | null
  /// When it was taken (ISO 8601), from the upload's metadata, if known.
  takenAt?: string | null
}

/// The storage key a site path or address points at, `/media/{key}` (with
/// any query or hash dropped), or null for anything else, such as an image
/// hosted elsewhere.
export function mediaKey(url: string): string | null {
  if (!url.startsWith('/media/')) return null
  const path = url.slice('/media/'.length).split(/[?#]/)[0]!
  let key: string
  try {
    key = decodeURIComponent(path)
  } catch {
    return null
  }
  return key && !key.split('/').some((s) => s === '' || s === '.' || s === '..') ? key : null
}

const encodeKey = (key: string) => key.split('/').map(encodeURIComponent).join('/')

/// The site path of a stored key.
export const mediaPath = (key: string) => `/media/${encodeKey(key)}`

const VIDEO_EXT = /\.(mp4|m4v|mov|webm)$/i

/// Whether [key] names a video, by its extension.
export const isVideoKey = (key: string) => VIDEO_EXT.test(key)

/// Whether a file picked or dropped in the editor is a video the site takes
/// (src/server/video.ts): MP4, MOV or WebM, by its type or, without one,
/// its name.
export const isVideoFile = (file: { type: string; name: string }) =>
  ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v'].includes(file.type) || (!file.type && VIDEO_EXT.test(file.name))

/// The format a variant falls back to for browsers without WebP: the
/// original's, for JPEG and PNG; PNG for a still GIF; WebP alone for WebP;
/// JPEG for the rest (TIFF, AVIF).
export function fallbackFormat(format: string): VariantFormat {
  if (format === 'png' || format === 'gif') return 'png'
  if (format === 'webp') return 'webp'
  return 'jpg'
}

/// Whether variants are made of an image: one decoded, still, not SVG, of a
/// size known and within MAX_SOURCE_PIXELS.
export function resizable(info: MediaInfo | undefined): info is MediaInfo & { width: number; height: number } {
  return (
    !!info &&
    info.kind === 'image' &&
    info.status === 'ready' &&
    !info.animated &&
    info.format !== 'svg' &&
    !!info.width &&
    !!info.height &&
    info.width * info.height <= MAX_SOURCE_PIXELS
  )
}

/// The width a variant of an image [natural] pixels wide is made and kept
/// at, for a request of [width]: [width] itself when the image is at least
/// that wide, else the smallest allowed width that holds the whole image,
/// which is then made at the image's own width. Nothing is made larger.
export function canonicalWidth(width: number, natural: number): number {
  if (natural >= width) return width
  return WIDTHS.find((w) => w >= natural) ?? width
}

/// The storage key of a variant.
export const variantKey = (key: string, width: number, format: VariantFormat) => `${VARIANTS}${key}/${width}.${format}`

/// The site path of a variant.
export const variantPath = (key: string, width: number, format: VariantFormat) => mediaPath(variantKey(key, width, format))

/// A variant's storage key read back: its source's key, width and format,
/// or null when it is not one the site makes (a width or format not in the
/// lists, or a source that is itself a variant or not an image's).
export function parseVariantKey(key: string): { source: string; width: number; format: VariantFormat } | null {
  if (!key.startsWith(VARIANTS)) return null
  const slash = key.lastIndexOf('/')
  const m = /^(\d+)\.(webp|jpg|png)$/.exec(key.slice(slash + 1))
  const source = key.slice(VARIANTS.length, slash)
  if (!m || !source) return null
  const width = Number(m[1])
  if (!(WIDTHS as readonly number[]).includes(width) || String(width) !== m[1]) return null
  if (!/^(images|avatar|other|video)\//.test(source) || isVideoKey(source)) return null
  return { source, width, format: m[2] as VariantFormat }
}

/// A `srcset` of [key]'s variants in [format] for an image [width] pixels
/// wide: every allowed width below its own, then the one that holds it
/// whole, described by the width it is really made at.
export function srcset(key: string, width: number, format: VariantFormat): string {
  const entries = WIDTHS.filter((w) => w < width).map((w) => `${variantPath(key, w, format)} ${w}w`)
  const holding = WIDTHS.find((w) => w >= width)
  if (holding) entries.push(`${variantPath(key, holding, format)} ${width}w`)
  return entries.join(', ')
}

/// The address of [key]'s variant nearest [width] without being made
/// larger than the image: for one fixed size (a feed, a poster, a social
/// card, a thumbnail).
export function sizedPath(key: string, info: { width: number }, width: number, format: VariantFormat): string {
  return variantPath(key, canonicalWidth(width, info.width), format)
}
