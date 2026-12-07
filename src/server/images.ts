import sharp, { type OutputInfo } from 'sharp'
import { MAX_SOURCE_PIXELS, type VariantFormat } from '../lib/media.ts'
import { exifTakenAt } from './takenAt.ts'

// Image work with sharp (BRIEF.md, Responsive images and video): reading an
// image's size, cleaning an upload before it is stored, and making a
// resized variant. One job at a time (queue), so a post full of photos
// asked for at once cannot take the server's memory or every core.

// libvips keeps decoded images around for reuse; the site makes each
// variant once and stores it, so that cache only holds memory.
sharp.cache(false)
sharp.concurrency(2)

/// The longest edge an uploaded photo is kept at.
export const MAX_EDGE = 4000

/// The largest upload decoded, in pixels: a 48 megapixel phone photo or a
/// panorama, not a decompression bomb.
export const MAX_UPLOAD_PIXELS = 120_000_000

// ---------------------------------------------------------------------------
// One at a time

type Job<T> = { run: () => Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void }

/// How many jobs may wait before more are refused.
const MAX_WAITING = 200

const waiting: Job<unknown>[] = []
let running = false

export class BusyError extends Error {}

/// Runs [run] when every job queued before it is done, one at a time.
/// Throws BusyError at once when too many are waiting.
export function queued<T>(run: () => Promise<T>): Promise<T> {
  if (waiting.length >= MAX_WAITING) return Promise.reject(new BusyError('Too many images are being made right now'))
  return new Promise<T>((resolve, reject) => {
    waiting.push({ run, resolve, reject } as Job<unknown>)
    void next()
  })
}

async function next() {
  if (running) return
  const job = waiting.shift()
  if (!job) return
  running = true
  try {
    job.resolve(await job.run())
  } catch (error) {
    job.reject(error)
  } finally {
    running = false
    void next()
  }
}

// ---------------------------------------------------------------------------
// Reading

export type ImageFacts = { format: string; width: number; height: number; animated: boolean }

/// An image's format, its size as shown (EXIF rotation applied) and whether
/// it moves. Throws when sharp cannot read it.
export async function imageFacts(bytes: Uint8Array): Promise<ImageFacts> {
  const meta = await sharp(bytes, { limitInputPixels: false, failOn: 'none' }).metadata()
  if (!meta.format || !meta.width || !meta.height) throw new Error('not an image sharp can read')
  const turned = (meta.orientation ?? 1) >= 5
  return {
    format: meta.format === 'heif' && meta.compression === 'av1' ? 'avif' : meta.format,
    width: turned ? meta.height : meta.width,
    height: turned ? meta.width : meta.height,
    animated: (meta.pages ?? 1) > 1,
  }
}

/// What an upload is, from its first bytes: the formats taken apart, or
/// null for anything else (stored as it came).
export function sniff(bytes: Uint8Array): 'jpeg' | 'png' | 'gif' | 'webp' | 'heic' | 'avif' | 'tiff' | 'svg' | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 512))
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif'
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = b.subarray(8, 12).toString('latin1')
    if (brand === 'avif' || brand === 'avis') return 'avif'
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'heic'
  }
  const head = b.subarray(0, 4).toString('latin1')
  if (head === 'II*\0' || head === 'MM\0*') return 'tiff'
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(b.toString('utf8'))) return 'svg'
  return null
}

// ---------------------------------------------------------------------------
// Uploads

export type Cleaned = {
  bytes: Uint8Array
  contentType: string
  ext: string
  facts: ImageFacts | null
  /// When the photo was taken, from its metadata before that was stripped;
  /// the one thing read from it (src/server/takenAt.ts).
  takenAt: Date | null
}

/// An uploaded image made safe to store and serve to anyone:
/// - a photo (JPEG, PNG, still WebP, TIFF, AVIF, HEIC or HEIF) loses every
///   bit of metadata, GPS location above all, has its EXIF rotation baked
///   in, and is cut to MAX_EDGE on its longest side. HEIC and HEIF become
///   JPEG, so every browser shows them; so do TIFF and AVIF. JPEG, PNG and
///   WebP keep their format. When it was taken is read first and kept
///   apart, for the post's media tray; nothing else of the metadata is;
/// - an animated GIF or WebP, a still GIF and an SVG are kept as they came;
/// - anything else is kept as it came, with no size known.
/// Throws when a photo cannot be decoded.
export async function cleanUpload(bytes: Uint8Array, ext: string): Promise<Cleaned> {
  const kind = sniff(bytes)
  const takenAt = kind && kind !== 'svg' ? await photoTakenAt(bytes) : null
  return { ...(await clean(bytes, ext, kind)), takenAt }
}

/// When the photo in [bytes] was taken, from its EXIF block, read from the
/// file's header without decoding it. Null when it says nothing.
async function photoTakenAt(bytes: Uint8Array): Promise<Date | null> {
  const meta = await sharp(bytes, { limitInputPixels: false, failOn: 'none' })
    .metadata()
    .catch(() => null)
  return exifTakenAt(meta?.exif)
}

async function clean(bytes: Uint8Array, ext: string, kind: ReturnType<typeof sniff>): Promise<Omit<Cleaned, 'takenAt'>> {
  if (kind === null) return { bytes, contentType: '', ext, facts: null }
  if (kind === 'svg') return { bytes, contentType: 'image/svg+xml', ext: '.svg', facts: await imageFacts(bytes).catch(() => null) }
  if (kind === 'heic') return queued(() => fromHeic(bytes))

  const facts = await imageFacts(bytes)
  // Only a GIF and a moving WebP are kept as they came; a TIFF of several
  // pages is made a JPEG of its first, below.
  if (kind === 'gif' || (kind === 'webp' && facts.animated)) return { bytes, contentType: `image/${kind}`, ext: kind === 'gif' ? '.gif' : '.webp', facts }

  return queued(async () => {
    const image = sharp(bytes, { limitInputPixels: MAX_UPLOAD_PIXELS, failOn: 'truncated' })
      .autoOrient()
      .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
    let out: { data: Buffer; info: OutputInfo }
    let contentType: string
    let newExt: string
    if (kind === 'png') {
      out = await image.png().toBuffer({ resolveWithObject: true })
      ;[contentType, newExt] = ['image/png', '.png']
    } else if (kind === 'webp') {
      out = await image.webp({ quality: 90 }).toBuffer({ resolveWithObject: true })
      ;[contentType, newExt] = ['image/webp', '.webp']
    } else {
      out = await image.jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true })
      ;[contentType, newExt] = ['image/jpeg', kind === 'jpeg' && /^\.jpe?g$/i.test(ext) ? ext : '.jpg']
    }
    return { bytes: out.data, contentType, ext: newExt, facts: { format: kind === 'png' || kind === 'webp' ? kind : 'jpeg', width: out.info.width, height: out.info.height, animated: false } }
  })
}

/// A HEIC or HEIF photo as a JPEG. sharp's own build cannot decode HEVC, so
/// the picture is decoded by libheif compiled to WebAssembly (heic-decode),
/// which needs nothing installed on the server, and encoded by sharp. The
/// container's rotation is applied by libheif; nothing else of its metadata
/// is carried over.
async function fromHeic(bytes: Uint8Array): Promise<Omit<Cleaned, 'takenAt'>> {
  // The size is read from the file's header first, so a small file that
  // decodes to something enormous is refused before it takes the memory.
  // One whose size cannot be read is not decoded either.
  const header = await sharp(bytes, { limitInputPixels: false }).metadata().catch(() => null)
  if (!header?.width || !header.height) throw new Error('the HEIC photo\'s size could not be read')
  if (header.width * header.height > MAX_UPLOAD_PIXELS) {
    throw new Error(`the photo is ${header.width} × ${header.height}, larger than the ${MAX_UPLOAD_PIXELS / 1e6} megapixels taken`)
  }
  const { default: decode } = await import('heic-decode')
  let image: { width: number; height: number; data: Uint8ClampedArray | ArrayBuffer }
  try {
    image = await decode({ buffer: bytes })
  } catch (error) {
    throw new Error(`the HEIC photo could not be decoded (${error instanceof Error ? error.message : error})`)
  }
  if (image.width * image.height > MAX_UPLOAD_PIXELS) throw new Error(`the photo is ${image.width} × ${image.height}, larger than the ${MAX_UPLOAD_PIXELS / 1e6} megapixels taken`)
  const data = image.data instanceof ArrayBuffer ? new Uint8Array(image.data) : new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength)
  const out = await sharp(data, { raw: { width: image.width, height: image.height, channels: 4 } })
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90 })
    .toBuffer({ resolveWithObject: true })
  return { bytes: out.data, contentType: 'image/jpeg', ext: '.jpg', facts: { format: 'jpeg', width: out.info.width, height: out.info.height, animated: false } }
}

// ---------------------------------------------------------------------------
// Variants

const TYPES: Record<VariantFormat, string> = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' }

/// [source] [width] pixels wide (never wider than it is) in [format],
/// rotated as its EXIF says, with no metadata. A PNG source keeps more
/// detail in WebP, as it is usually a screenshot.
export async function makeVariant(source: Uint8Array, width: number, format: VariantFormat, sourceFormat: string): Promise<{ bytes: Buffer; contentType: string }> {
  const image = sharp(source, { limitInputPixels: MAX_SOURCE_PIXELS, failOn: 'none' }).autoOrient().resize({ width, withoutEnlargement: true })
  const bytes =
    format === 'webp'
      ? await image.webp(sourceFormat === 'png' ? { quality: 90, smartSubsample: true } : { quality: 80 }).toBuffer()
      : format === 'png'
        ? await image.png({ compressionLevel: 9 }).toBuffer()
        : await image.jpeg({ quality: 80, mozjpeg: true }).toBuffer()
  return { bytes, contentType: TYPES[format] }
}

/// A video's poster frame, as ffmpeg wrote it, made into a stored image:
/// no metadata, at most MAX_EDGE.
export async function cleanPoster(bytes: Uint8Array): Promise<{ bytes: Buffer; facts: ImageFacts }> {
  const out = await sharp(bytes, { limitInputPixels: MAX_UPLOAD_PIXELS })
    .autoOrient()
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toBuffer({ resolveWithObject: true })
  return { bytes: out.data, facts: { format: 'jpeg', width: out.info.width, height: out.info.height, animated: false } }
}
