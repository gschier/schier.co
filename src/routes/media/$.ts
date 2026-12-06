import { createFileRoute } from '@tanstack/react-router'
import { VARIANTS } from '#/lib/media'
import { servable, storage, type Meta, type StoredObject } from '#/server/storage'

/// The site's images and videos, served by the site because Railway buckets
/// are private: GET /media/{key} answers with the object as stored, and a
/// Range request with the part it asks for (which is how a browser seeks in
/// a video). Keys are what they were in the DigitalOcean Space
/// (images/..., avatar/..., other/...), published widgets
/// (widgets/{name}/{version}/...), converted videos and their posters
/// (video/...), and resized variants of images
/// (variants/{key}/{width}.{format}, src/lib/media.ts), checked by
/// src/server/storage.ts, which also picks the bucket or, without one, a
/// directory on disk. A variant not made yet is made on its first request
/// and kept (src/server/variants.ts). An object never changes once
/// uploaded (a widget's version is never overwritten, an upload never
/// takes a key in use), so browsers and CDNs may keep it for a year.
///
/// Not /assets/, where Vite puts the site's own build files. Under
/// `vite dev`, vite.config.ts makes sure these requests reach this route.
export const Route = createFileRoute('/media/$')({
  server: {
    handlers: {
      GET: ({ request, params }) => serve(request, params._splat, 'GET'),
      HEAD: ({ request, params }) => serve(request, params._splat, 'HEAD'),
    },
  },
})

const IMMUTABLE = 'public, max-age=31536000, immutable'

async function serve(request: Request, key: string | undefined, method: 'GET' | 'HEAD'): Promise<Response> {
  if (!servable(key)) return text(404, 'Not found')
  let object: (Meta & Partial<StoredObject>) | null
  try {
    object = method === 'HEAD' ? await storage().head(key) : await storage().get(key, request.headers.get('range') ?? undefined)
  } catch (error) {
    // The bucket (or the dev fallback) failed or could not be reached.
    console.error(`media: ${key}: ${error instanceof Error ? error.message : error}`)
    return text(503, 'Media is not available right now')
  }
  if (!object && key.startsWith(VARIANTS)) return variant(key, method)
  if (!object) return text(404, 'Not found')

  const range = object.range
  const headers = new Headers({
    'accept-ranges': 'bytes',
    'cache-control': IMMUTABLE,
    'content-type': object.contentType,
    'content-length': String(range ? range.end - range.start + 1 : object.size),
  })
  if (range) headers.set('content-range', `bytes ${range.start}-${range.end}/${object.size}`)
  if (object.etag) headers.set('etag', object.etag)
  if (object.lastModified) headers.set('last-modified', object.lastModified)
  return new Response(method === 'HEAD' ? null : (object.body ?? null), { status: range ? 206 : 200, headers })
}

/// A variant not in storage yet: made now, kept, and served; or where it
/// really is; or a 404 for a width or format the site does not make.
async function variant(key: string, method: 'GET' | 'HEAD'): Promise<Response> {
  const { makeStoredVariant } = await import('#/server/variants')
  let made
  try {
    made = await makeStoredVariant(key)
  } catch (error) {
    console.error(`media: ${key}: ${error instanceof Error ? error.message : error}`)
    return text(503, 'Media is not available right now')
  }
  switch (made.kind) {
    case 'missing':
      return text(404, 'Not found')
    case 'busy':
      return new Response('Busy making images; try again in a moment', { status: 503, headers: { 'retry-after': '5', 'content-type': 'text/plain; charset=utf-8' } })
    case 'redirect':
      return new Response(null, { status: made.permanent ? 301 : 302, headers: { location: made.location, 'cache-control': made.permanent ? IMMUTABLE : 'public, max-age=3600' } })
    case 'made':
      return new Response(method === 'HEAD' ? null : (made.bytes as Uint8Array<ArrayBuffer>), {
        headers: { 'accept-ranges': 'bytes', 'cache-control': IMMUTABLE, 'content-type': made.contentType, 'content-length': String(made.bytes.byteLength) },
      })
  }
}

const text = (status: number, body: string) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })
