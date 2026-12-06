import { canonicalWidth, fallbackFormat, mediaPath, parseVariantKey, resizable, variantPath } from '#/lib/media'
import { BusyError, makeVariant, queued } from '#/server/images'
import { mediaInfo, readWhole } from '#/server/media'
import { storage } from '#/server/storage'

// Resized variants of stored images (BRIEF.md, Responsive images and video),
// made the first time one is asked for and kept in storage under variants/,
// so each is made once (src/lib/media.ts has the addresses).

export type Made =
  | { kind: 'made'; bytes: Uint8Array; contentType: string }
  /// Another address serves it: the variant the image really is at that
  /// width (permanent), or the original, which is served as it is (a GIF,
  /// an SVG, one too large or unreadable; not permanent).
  | { kind: 'redirect'; location: string; permanent: boolean }
  | { kind: 'missing' }
  | { kind: 'busy' }

const making = new Map<string, Promise<Made>>()

/// How long making a variant waits for its source to be probed.
const PROBE_WAIT_MS = 60_000

/// Makes the variant at storage key [key] and keeps it, unless it is not
/// one the site makes. Two requests for the same variant at once share the
/// work.
export function makeStoredVariant(key: string): Promise<Made> {
  let pending = making.get(key)
  if (!pending) {
    pending = make(key).finally(() => making.delete(key))
    making.set(key, pending)
  }
  return pending
}

async function make(key: string): Promise<Made> {
  const wanted = parseVariantKey(key)
  if (!wanted) return { kind: 'missing' }
  // A page may not wait long for a probe; a variant waits for it.
  const info = (await mediaInfo([wanted.source], PROBE_WAIT_MS)).get(wanted.source)
  if (!info || info.kind !== 'image') return { kind: 'missing' }
  if (!resizable(info)) return { kind: 'redirect', location: mediaPath(wanted.source), permanent: false }
  if (wanted.format !== 'webp' && wanted.format !== fallbackFormat(info.format)) return { kind: 'missing' }
  const width = canonicalWidth(wanted.width, info.width)
  if (width !== wanted.width) return { kind: 'redirect', location: variantPath(wanted.source, width, wanted.format), permanent: true }
  try {
    return await queued(async () => {
      const source = await readWhole(wanted.source)
      if (!source) return { kind: 'missing' } as const
      const made = await makeVariant(source, Math.min(wanted.width, info.width), wanted.format, info.format)
      try {
        await storage().put(key, made.bytes, made.bytes.byteLength, made.contentType)
      } catch (error) {
        // Served all the same; the next request makes it again.
        console.error(`media: keeping ${key} failed:`, error instanceof Error ? error.message : error)
      }
      return { kind: 'made', ...made } as const
    })
  } catch (error) {
    if (error instanceof BusyError) return { kind: 'busy' }
    // The image read but would not resize: the original still shows.
    console.error(`media: making ${key} failed:`, error instanceof Error ? error.message : error)
    return { kind: 'redirect', location: mediaPath(wanted.source), permanent: false }
  }
}
