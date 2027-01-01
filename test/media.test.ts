// Responsive images and video (BRIEF.md, Responsive images and video):
//   node --test test/media.test.ts
//
// Over a scratch database it makes and drops, with storage() in a scratch
// directory (no bucket, no fallback). The addresses of variants
// (src/lib/media.ts); the media route making, keeping and refusing them; the
// renderer's markup for the site's own images and videos and for others;
// uploads losing their metadata, turned upright, cut down, and HEIC made
// JPEG; old images probed once; and a video uploaded, converted by ffmpeg
// (a one-second clip made here) and drawn.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { canonicalWidth, mediaKey, parseVariantKey, srcset, type MediaInfo } from '../src/lib/media.ts'
import { renderMarkdown } from '../src/server/markdown.ts'
import { handler, scratch, signedIn, site, type Handler } from './help.ts'

type Storage = typeof import('../src/server/storage.ts')
type Uploads = typeof import('../src/server/uploads.ts')
type Media = typeof import('../src/server/media.ts')
type Video = typeof import('../src/server/video.ts')

const run = promisify(execFile)
const AWS = ['AWS_ENDPOINT_URL', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_S3_BUCKET_NAME', 'AWS_DEFAULT_REGION'] as const

let s: Awaited<ReturnType<typeof scratch>>
let app: Awaited<ReturnType<typeof site>>
let assets: string
let work: string
let store: Storage
let uploads: Uploads
let media: Media
let video: Video
let get: Handler
let upload: Handler
let cookie: string

before(async () => {
  for (const k of AWS) delete process.env[k]
  delete process.env.ASSETS_FALLBACK_URL
  assets = await mkdtemp(join(tmpdir(), 'sc-media-'))
  work = await mkdtemp(join(tmpdir(), 'sc-media-work-'))
  process.env.ASSETS_DIR = assets
  process.env.MCP_TOKEN = 'the-token'
  s = await scratch('media')
  app = await site(s.url)
  store = await app.load<Storage>('/src/server/storage.ts')
  uploads = await app.load<Uploads>('/src/server/uploads.ts')
  media = await app.load<Media>('/src/server/media.ts')
  video = await app.load<Video>('/src/server/video.ts')
  get = await handler(app.load, '/src/routes/media/$.ts', 'GET')
  upload = await handler(app.load, '/src/routes/api/admin/upload.ts', 'POST')
  cookie = (await signedIn(s)).cookie
})

after(async () => {
  await video?.videosIdle()
  await app?.close()
  await s?.drop()
  for (const dir of [assets, work]) if (dir) await rm(dir, { recursive: true, force: true })
})

const ask = (key: string, init: RequestInit = {}) => get({ request: new Request(`http://localhost/media/${key}`, init), params: { _splat: key } })
const bytes = async (res: Response) => Buffer.from(await res.arrayBuffer())

/// A JPEG [width] × [height] of a gradient, so it compresses like a photo.
async function photo(width: number, height: number, options: { orientation?: number; gps?: boolean } = {}) {
  const raw = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) raw.set([(x * 255) / width, (y * 255) / height, 120], (y * width + x) * 3)
  let image = sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 })
  if (options.orientation) image = image.withMetadata({ orientation: options.orientation })
  if (options.gps) image = image.withExif({ IFD0: { Make: 'TestPhone', Model: 'Model 15' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 46/1 2999/100', GPSLongitudeRef: 'W', GPSLongitude: '122/1 25/1 999/100' } })
  return image.toBuffer()
}

/// Whether [jpeg] carries EXIF's GPS block (its 0x8825 pointer).
const hasGps = async (jpeg: Buffer) => {
  const exif = (await sharp(jpeg).metadata()).exif
  return !!exif && (exif.includes(Buffer.from([0x25, 0x88])) || exif.includes(Buffer.from([0x88, 0x25])))
}

// ---------------------------------------------------------------------------

describe('variant addresses', () => {
  test('only the listed widths and formats are variants, of images only', () => {
    assert.deepEqual(parseVariantKey('variants/images/a/1.jpg/640.webp'), { source: 'images/a/1.jpg', width: 640, format: 'webp' })
    assert.deepEqual(parseVariantKey('variants/video/12-ab.jpg/320.jpg'), { source: 'video/12-ab.jpg', width: 320, format: 'jpg' })
    for (const refused of [
      'variants/images/a/1.jpg/700.webp',
      'variants/images/a/1.jpg/0640.webp',
      'variants/images/a/1.jpg/640.gif',
      'variants/images/a/1.jpg/640.avif',
      'variants/images/a/1.jpg/640',
      'variants/640.webp',
      'variants/widgets/hello/1/index.js/640.webp',
      'variants/variants/images/a/1.jpg/640.webp/640.webp',
      'variants/video-sources/1.mov/640.webp',
      'variants/video/1.mp4/640.webp',
      'images/a/1.jpg',
    ]) {
      assert.equal(parseVariantKey(refused), null, refused)
    }
  })

  test('nothing is made larger than it is: a wider ask is the smallest width that holds it', () => {
    assert.equal(canonicalWidth(640, 3000), 640)
    assert.equal(canonicalWidth(2560, 3000), 2560)
    assert.equal(canonicalWidth(1920, 1000), 1280)
    assert.equal(canonicalWidth(1280, 1000), 1280)
    assert.equal(canonicalWidth(320, 200), 320)
    assert.equal(canonicalWidth(640, 640), 640)
  })

  test('a srcset lists the widths below the image, then the one that holds it at its own width', () => {
    assert.equal(
      srcset('images/a/1.jpg', 1000, 'webp'),
      '/media/variants/images/a/1.jpg/320.webp 320w, /media/variants/images/a/1.jpg/640.webp 640w, /media/variants/images/a/1.jpg/960.webp 960w, /media/variants/images/a/1.jpg/1280.webp 1000w',
    )
    assert.equal(srcset('images/a/1.jpg', 640, 'jpg'), '/media/variants/images/a/1.jpg/320.jpg 320w, /media/variants/images/a/1.jpg/640.jpg 640w')
    assert.equal(srcset('images/a/1.jpg', 4000, 'jpg').split(', ').length, 6)
    assert.match(srcset('images/a/1.jpg', 4000, 'jpg'), /2560\.jpg 2560w$/)
  })

  test('a /media/ path is a key; anything else is not', () => {
    assert.equal(mediaKey('/media/images/a/1.jpg'), 'images/a/1.jpg')
    assert.equal(mediaKey('/media/images/a/My%20Photo.jpg?x=1'), 'images/a/My Photo.jpg')
    assert.equal(mediaKey('https://example.com/media/images/a/1.jpg'), null)
    assert.equal(mediaKey('/media/images/../secret'), null)
    assert.equal(mediaKey('/static/images/x.png'), null)
  })
})

// ---------------------------------------------------------------------------

describe('the media route makes variants', () => {
  const key = 'images/old/wide.jpg'
  before(async () => {
    // An image from before, never recorded: the first variant probes it.
    const jpeg = await photo(1000, 750)
    await store.storage().put(key, jpeg, jpeg.length, 'image/jpeg')
  })

  test('a listed width is made once, kept, and served immutable', async () => {
    const res = await ask(`variants/${key}/640.webp`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/webp')
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable')
    const made = await sharp(await bytes(res)).metadata()
    assert.deepEqual([made.format, made.width, made.height], ['webp', 640, 480])
    // Kept under variants/, and served from there next time.
    assert.ok(await store.storage().head(`variants/${key}/640.webp`))
    const again = await ask(`variants/${key}/640.webp`)
    assert.equal(again.status, 200)
    assert.ok(again.headers.get('etag'), 'served from storage this time')
    // The probe was kept.
    const [row] = await s.rows<{ width: number; height: number; format: string }>('SELECT width, height, format FROM media WHERE key = $1', [key])
    assert.deepEqual(row, { width: 1000, height: 750, format: 'jpeg' })
  })

  test('its own format is the fallback; another is refused', async () => {
    const res = await ask(`variants/${key}/320.jpg`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/jpeg')
    assert.equal((await sharp(await bytes(res)).metadata()).width, 320)
    assert.equal((await ask(`variants/${key}/320.png`)).status, 404)
  })

  test('a width not listed is refused, never made', async () => {
    assert.equal((await ask(`variants/${key}/700.webp`)).status, 404)
    assert.equal((await ask(`variants/${key}/100.webp`)).status, 404)
    assert.equal(await store.storage().head(`variants/${key}/700.webp`), null)
  })

  test('nothing is made larger: the width that holds the image is made at its own size, and wider asks go there', async () => {
    const holding = await ask(`variants/${key}/1280.webp`)
    assert.equal(holding.status, 200)
    assert.equal((await sharp(await bytes(holding)).metadata()).width, 1000)
    for (const wider of [1920, 2560]) {
      const res = await ask(`variants/${key}/${wider}.webp`)
      assert.equal(res.status, 301)
      assert.equal(res.headers.get('location'), `/media/variants/${key}/1280.webp`)
    }
  })

  test('two asks for one variant at once share the work and get the same image', async () => {
    const [a, b] = await Promise.all([ask(`variants/${key}/960.webp`), ask(`variants/${key}/960.webp`)])
    assert.equal(a.status, 200)
    assert.equal(b.status, 200)
    assert.deepEqual(await bytes(a), await bytes(b))
  })

  test('an animated GIF or an SVG is served as it is; a missing image is a 404', async () => {
    const file = join(work, 'moving.gif')
    await run(video.ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=16x16:rate=5:duration=0.6', '-y', file])
    const animated = await readFile(file)
    assert.ok(((await sharp(animated).metadata()).pages ?? 1) > 1, 'the fixture moves')
    await store.storage().put('images/old/moving.gif', animated, animated.length, 'image/gif')
    const res = await ask('variants/images/old/moving.gif/320.webp')
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/media/images/old/moving.gif')
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')
    await store.storage().put('images/old/mark.svg', svg, svg.length, 'image/svg+xml')
    assert.equal((await ask('variants/images/old/mark.svg/320.webp')).status, 302)
    assert.equal((await ask('variants/images/old/missing.jpg/320.webp')).status, 404)
  })

  test('a video\'s uploaded file is never served', async () => {
    await store.storage().put('video-sources/1-ab.mov', Buffer.from('secret'), 6, 'video/quicktime')
    assert.equal((await ask('video-sources/1-ab.mov')).status, 404)
  })
})

// ---------------------------------------------------------------------------

describe('the renderer', () => {
  const image = (width: number, height: number, more: Partial<MediaInfo> = {}): MediaInfo => ({
    kind: 'image',
    format: 'jpeg',
    width,
    height,
    animated: false,
    status: 'ready',
    poster: null,
    duration: null,
    error: null,
    ...more,
  })
  const known = new Map<string, MediaInfo>([
    ['images/a/1.jpg', image(4000, 3000)],
    ['images/a/2.png', image(800, 600, { format: 'png' })],
    ['images/a/3.gif', image(200, 100, { format: 'gif', animated: true })],
    ['video/1-ab.mp4', { ...image(1920, 1080, { kind: 'video', format: 'mp4', poster: 'video/1-ab.jpg', duration: 3 }) }],
    ['video/2-ab.mp4', { ...image(0, 0, { kind: 'video', format: 'mp4', width: null, height: null, status: 'processing' }) }],
    ['video/3-ab.mp4', { ...image(0, 0, { kind: 'video', format: 'mp4', width: null, height: null, status: 'failed', error: 'ffmpeg failed' }) }],
  ])
  const lookup = async (keys: string[]) => new Map(keys.flatMap((k) => (known.has(k) ? [[k, known.get(k)!] as const] : [])))

  test('without what is known of the media, images are as the Go site drew them', async () => {
    assert.equal(await renderMarkdown('![A photo](/media/images/a/1.jpg)'), '<p><img src="/media/images/a/1.jpg" alt="A photo" /></p>')
  })

  test('a stored image is a picture of WebP and its own format in every size that fits, sized, lazy after the first', async () => {
    const html = await renderMarkdown('![First](/media/images/a/1.jpg)\n\n![Second](/media/images/a/2.png "A title")', { media: lookup })
    const [first, second] = html.split('</picture>')
    assert.match(first!, /^<p><picture><source type="image\/webp" srcset="\/media\/variants\/images\/a\/1\.jpg\/320\.webp 320w, [^"]*2560\.webp 2560w" sizes="\(max-width: 776px\) calc\(100vw - 40px\), [^"]*782px" \/>/)
    assert.match(first!, /<img src="\/media\/variants\/images\/a\/1\.jpg\/1280\.jpg" srcset="[^"]*320\.jpg 320w[^"]*" sizes="[^"]+" alt="First" width="4000" height="3000" class="sized" style="--ar:1\.3333" decoding="async" \/>/)
    assert.doesNotMatch(first!, /loading=/, 'the first image is not lazy')
    assert.match(second!, /<img src="\/media\/variants\/images\/a\/2\.png\/960\.png" srcset="[^"]*640\.png 640w, \/media\/variants\/images\/a\/2\.png\/960\.png 800w"/)
    assert.match(second!, /alt="Second" title="A title" width="800" height="600" class="sized" style="--ar:1\.3333" loading="lazy" decoding="async"/)
  })

  test('an image hosted elsewhere, or one never read, stays as it was; a moving GIF keeps its size', async () => {
    const html = await renderMarkdown('![Far](https://example.com/a.jpg)\n\n![Unknown](/media/images/a/9.jpg)\n\n![Moving](/media/images/a/3.gif)', { media: lookup })
    assert.match(html, /<p><img src="https:\/\/example\.com\/a\.jpg" alt="Far" \/><\/p>/)
    assert.match(html, /<p><img src="\/media\/images\/a\/9\.jpg" alt="Unknown" loading="lazy" \/><\/p>/, 'the first image was the far one')
    assert.match(html, /<p><img src="\/media\/images\/a\/3\.gif" alt="Moving" width="200" height="100" class="sized" style="--ar:2\.0000" loading="lazy" \/><\/p>/)
  })

  test('a feed gets one mid-size image, no srcset', async () => {
    const html = await renderMarkdown('![First](/media/images/a/1.jpg)', { media: lookup, target: 'feed' })
    assert.equal(html, '<p><img src="/media/variants/images/a/1.jpg/960.jpg" alt="First" width="960" height="720" /></p>')
  })

  test('a converted video is a player with its poster and size; "loop" makes it a muted looping clip', async () => {
    const html = await renderMarkdown('![The build](/media/video/1-ab.mp4)', { media: lookup })
    assert.equal(
      html,
      '<p><video controls playsinline preload="metadata" poster="/media/variants/video/1-ab.jpg/1280.jpg" width="1920" height="1080" class="sized" style="--ar:1.7778" data-caption="The build" aria-label="The build"><source src="/media/video/1-ab.mp4" type="video/mp4" /></video></p>',
    )
    const loop = await renderMarkdown('![Gluing](/media/video/1-ab.mp4 "loop")', { media: lookup })
    assert.match(loop, /^<p><video autoplay muted loop playsinline poster="[^"]+" width="1920"/)
    assert.doesNotMatch(loop, /controls|title=/)
  })

  test('a video not ready is nothing to a reader, and says so to the admin', async () => {
    const md = '![Processing](/media/video/2-ab.mp4)\n\n![Failed](/media/video/3-ab.mp4)'
    const reader = await renderMarkdown(md, { media: lookup })
    assert.doesNotMatch(reader, /video|Processing|Failed/)
    const admin = await renderMarkdown(md, { media: lookup, admin: true })
    assert.match(admin, /<span class="video-pending" data-video-status="processing">Video processing\./)
    assert.match(admin, /<span class="video-pending" data-video-status="failed">Video conversion failed: ffmpeg failed\./)
  })

  test('in a feed, a video is its poster linked to the post', async () => {
    const html = await renderMarkdown('![The build](/media/video/1-ab.mp4)\n\n![Processing](/media/video/2-ab.mp4)', { media: lookup, target: 'feed', url: 'https://schier.test/blog/a-post' })
    assert.equal(html, '<p><a href="https://schier.test/blog/a-post"><img src="/media/variants/video/1-ab.jpg/960.jpg" alt="The build" width="960" height="540" /></a></p>\n<p></p>')
  })
})

// ---------------------------------------------------------------------------

describe('uploads', () => {
  test('a photo loses its metadata, GPS above all, and is turned upright', async () => {
    const original = await photo(60, 40, { orientation: 6, gps: true })
    assert.ok(await hasGps(original), 'the fixture has GPS')
    assert.ok(original.includes('TestPhone'))
    const path = await uploads.uploadImage(original, 'image/jpeg', 'IMG_0001.JPG')
    assert.match(path, /^\/media\/images\/a\/\d+(-\d+)?\.JPG$/)
    const key = path.slice('/media/'.length)
    const stored = Buffer.from(await new Response((await store.storage().get(key))!.body).arrayBuffer())
    const meta = await sharp(stored).metadata()
    assert.equal(meta.exif, undefined, 'no EXIF at all')
    assert.equal(await hasGps(stored), false)
    assert.ok(!stored.includes('TestPhone'), 'no camera make')
    assert.equal(meta.orientation, undefined)
    // Upright: the 60 × 40 sensor image turned a quarter.
    assert.deepEqual([meta.width, meta.height], [40, 60])
    const [row] = await s.rows<{ kind: string; width: number; height: number; status: string }>('SELECT kind, width, height, status FROM media WHERE key = $1', [key])
    assert.deepEqual(row, { kind: 'image', width: 40, height: 60, status: 'ready' })
  })

  test('when a photo was taken is kept, and nothing else of its metadata, its place above all', async () => {
    const original = await sharp(await photo(30, 20, { gps: true }))
      .withExif({
        IFD0: { Make: 'TestPhone' },
        IFD2: { DateTimeOriginal: '2026:12:01 09:30:00', OffsetTimeOriginal: '+01:00' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 46/1 2999/100', GPSLongitudeRef: 'W', GPSLongitude: '122/1 25/1 999/100' },
      })
      .toBuffer()
    assert.ok(await hasGps(original), 'the fixture has GPS')
    const path = await uploads.uploadImage(original, 'image/jpeg', 'IMG_0002.jpg')
    const key = path.slice('/media/'.length)
    const stored = Buffer.from(await new Response((await store.storage().get(key))!.body).arrayBuffer())
    assert.equal((await sharp(stored).metadata()).exif, undefined, 'no EXIF stored')
    assert.equal(await hasGps(stored), false)
    const [row] = await s.rows<{ taken: string }>('SELECT taken_at::text AS taken FROM media WHERE key = $1', [key])
    assert.equal(row!.taken, '2026-12-01 08:30:00', 'the time, at its offset, in UTC')
    const plain = (await uploads.uploadImage(await photo(10, 10), 'image/jpeg', 'plain.jpg')).slice('/media/'.length)
    const [none] = await s.rows<{ taken: string | null }>('SELECT taken_at AS taken FROM media WHERE key = $1', [plain])
    assert.equal(none!.taken, null)
  })

  test('a photo larger than 4000 pixels on its long side is cut down to it', async () => {
    const path = await uploads.uploadImage(await photo(4400, 300), 'image/jpeg', 'pano.jpg')
    const key = path.slice('/media/'.length)
    const stored = Buffer.from(await new Response((await store.storage().get(key))!.body).arrayBuffer())
    const meta = await sharp(stored).metadata()
    assert.deepEqual([meta.width, meta.height], [4000, 273])
  })

  test('a HEIC photo becomes a JPEG', async () => {
    const heic = readFileSync(new URL('./fixtures/photo.heic', import.meta.url))
    const path = await uploads.uploadImage(heic, 'image/heic', 'IMG_0002.HEIC')
    assert.match(path, /^\/media\/images\/a\/\d+(-\d+)?\.jpg$/)
    const stored = await store.storage().get(path.slice('/media/'.length))
    assert.ok(stored)
    assert.equal(stored.contentType, 'image/jpeg')
    const meta = await sharp(Buffer.from(await new Response(stored.body).arrayBuffer())).metadata()
    assert.deepEqual([meta.format, meta.width, meta.height, meta.exif], ['jpeg', 64, 48, undefined])
  })

  test('a HEIC too large to decode is refused from its header, before it is decoded', async () => {
    // 12000 × 11000 of one grey: 64 KB on disk, 528 MB decoded.
    const heic = readFileSync(new URL('./fixtures/huge.heic', import.meta.url))
    const started = Date.now()
    await assert.rejects(uploads.uploadImage(heic, 'image/heic', 'huge.heic'), (error: Error) => error instanceof uploads.UploadRefusal && /12000 × 11000, larger than the 120 megapixels/.test(error.message))
    assert.ok(Date.now() - started < 2000, 'refused without decoding')
    // One claiming more than sharp reads by default (30000 × 30000) too.
    const vast = Buffer.from(heic)
    for (let i = 0; i < vast.length - 16; i++) {
      if (vast.toString('latin1', i, i + 4) === 'ispe' && vast.readUInt32BE(i + 8) === 12000) {
        vast.writeUInt32BE(30000, i + 8)
        vast.writeUInt32BE(30000, i + 12)
      }
    }
    await assert.rejects(uploads.uploadImage(vast, 'image/heic', 'vast.heic'), /30000 × 30000, larger than the 120 megapixels/)
  })

  test('a TIFF of several pages becomes a JPEG of its first, not kept as it came', async () => {
    const tiff = await sharp(Buffer.alloc(20 * 20 * 3, 90), { raw: { width: 20, height: 20, channels: 3, pageHeight: 10 } })
      .tiff()
      .toBuffer()
    assert.equal((await sharp(tiff).metadata()).pages, 2)
    const path = await uploads.uploadImage(tiff, 'image/tiff', 'scan.tiff')
    assert.match(path, /\.jpg$/)
    const stored = await store.storage().get(path.slice('/media/'.length))
    assert.equal(stored?.contentType, 'image/jpeg')
  })

  test('the upload route takes a HEIC from the editor', async () => {
    const body = new FormData()
    body.append('file', new File([readFileSync(new URL('./fixtures/photo.heic', import.meta.url))], 'IMG_0003.HEIC', { type: 'image/heic' }))
    const res = await upload({ request: new Request('http://localhost/api/admin/upload', { method: 'POST', body, headers: { cookie } }), params: {} })
    assert.equal(res.status, 200)
    assert.match(((await res.json()) as { url: string }).url, /\.jpg$/)
  })

  test('two uploads in the same second get keys of their own', async () => {
    const [a, b] = await Promise.all([uploads.uploadImage(await photo(10, 10), 'image/jpeg', 'a.jpg'), uploads.uploadImage(await photo(12, 12), 'image/jpeg', 'b.jpg')])
    assert.notEqual(a, b)
  })
})

// ---------------------------------------------------------------------------

describe('old images', () => {
  test('are probed once and the answer kept; one that cannot be read is kept as such; a missing one is no error', async () => {
    const jpeg = await photo(300, 200, { orientation: 8 })
    await store.storage().put('images/old/turned.jpg', jpeg, jpeg.length, 'image/jpeg')
    await store.storage().put('images/old/broken.jpg', Buffer.from('not a jpeg'), 10, 'image/jpeg')
    const found = await media.mediaInfo(['images/old/turned.jpg', 'images/old/broken.jpg', 'images/old/nowhere.jpg'])
    // As shown: EXIF rotation swaps the sides.
    assert.deepEqual([found.get('images/old/turned.jpg')?.width, found.get('images/old/turned.jpg')?.height], [200, 300])
    assert.equal(found.get('images/old/broken.jpg')?.status, 'unreadable')
    assert.equal(found.has('images/old/nowhere.jpg'), false)
    const rows = await s.rows<{ key: string; status: string }>("SELECT key, status FROM media WHERE key LIKE 'images/old/%' ORDER BY key")
    assert.deepEqual(
      rows.filter((r) => ['images/old/broken.jpg', 'images/old/turned.jpg'].includes(r.key)),
      [
        { key: 'images/old/broken.jpg', status: 'unreadable' },
        { key: 'images/old/turned.jpg', status: 'ready' },
      ],
    )
  })

  test('a post renders with them, sized, and a probe that fails leaves the plain image', async () => {
    const { postView } = await app.load<typeof import('../src/server/views.ts')>('/src/server/views.ts')
    const post = { id: 'pst_media', slug: 'media', title: 'Media', content: '![Turned](/media/images/old/turned.jpg)\n\n![Broken](/media/images/old/broken.jpg)', date: new Date(), editedAt: null, updatedAt: new Date(), tags: [], published: true, votesTotal: 0, votesUsers: 0, views: 0, score: 0, summary: '' }
    const view = await postView(post as never, null)
    // Upright, as its EXIF rotation shows it: 200 wide.
    assert.match(view.html, /<picture><source type="image\/webp" srcset="\/media\/variants\/images\/old\/turned\.jpg\/320\.webp 200w"[^>]*\/><img src="\/media\/variants\/images\/old\/turned\.jpg\/320\.jpg"[^>]* width="200" height="300"/)
    assert.match(view.html, /<img src="\/media\/images\/old\/broken\.jpg" alt="Broken" loading="lazy" \/>/)
  })
})

// ---------------------------------------------------------------------------

describe('video', () => {
  let clip: Buffer

  before(async () => {
    // A second of picture and sound, as a phone's MOV with its location.
    const file = join(work, 'clip.mov')
    await run(
      video.ffmpegPath(),
      [
        ...['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1'],
        ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-metadata', 'location=+37.7749-122.4194/', '-metadata', 'com.apple.quicktime.location.ISO6709=+37.7749-122.4194/'],
        ...['-movflags', 'use_metadata_tags', '-f', 'mov', '-y', file],
      ],
      { timeout: 60000 },
    )
    clip = await readFile(file)
    assert.ok(clip.includes('37.7749'), 'the fixture carries a location')
  })

  const send = (body: BodyInit, name: string, type = 'video/quicktime', headers: Record<string, string> = {}) =>
    upload({
      request: new Request(`http://localhost/api/admin/upload?name=${encodeURIComponent(name)}`, { method: 'POST', body, headers: { cookie, 'content-type': type, ...headers }, duplex: 'half' } as RequestInit),
      params: {},
    })

  test('an upload is streamed in, kept privately, and converted to a 1080p-at-most MP4 with no metadata, moov first, and a poster', async () => {
    const res = await send(new Blob([new Uint8Array(clip)]).stream(), 'clip.mov')
    assert.equal(res.status, 200)
    const { url } = (await res.json()) as { url: string }
    assert.match(url, /^\/media\/video\/\d+-[0-9a-f]{8}\.mp4$/)
    const key = url.slice('/media/'.length)

    // Processing: a reader sees nothing, the admin a line.
    const md = `![The build](${url})`
    assert.doesNotMatch(await renderMarkdown(md, { media: media.mediaInfo }), /video/)
    assert.match(await renderMarkdown(md, { media: media.mediaInfo, admin: true }), /Video processing/)

    await video.videosIdle()
    const [row] = await s.rows<{ status: string; width: number; height: number; poster: string; source: string; duration: number; error: string | null }>(
      'SELECT status, width, height, poster, source, duration, error FROM media WHERE key = $1',
      [key],
    )
    assert.equal(row?.error, null)
    assert.equal(row?.status, 'ready')
    assert.deepEqual([row.width, row.height], [320, 240])
    assert.ok(row.duration > 0.9 && row.duration < 1.2, String(row.duration))
    assert.match(row.source, /^video-sources\/\d+-[0-9a-f]{8}\.mov$/)

    // The MP4: H.264 and AAC, no location, moov before mdat; seekable by range.
    const mp4 = await bytes(await ask(key))
    assert.ok(!mp4.includes('37.7749'), 'no location')
    assert.ok(mp4.indexOf('moov') < mp4.indexOf('mdat'), 'faststart')
    // ffmpeg with no output says what the file is, and exits 1.
    const probe = await new Promise<string>((resolve) => execFile(video.ffmpegPath(), ['-hide_banner', '-i', join(assets, ...key.split('/'))], (_e, _o, stderr) => resolve(String(stderr))))
    assert.match(probe, /Video: h264 \(High\)/)
    assert.match(probe, /Audio: aac/)
    assert.doesNotMatch(probe, /location/i)
    const part = await ask(key, { headers: { range: 'bytes=100-199' } })
    assert.equal(part.status, 206)
    assert.equal(part.headers.get('content-range'), `bytes 100-199/${mp4.length}`)

    // The poster, an image with variants.
    assert.equal(row.poster, key.replace(/\.mp4$/, '.jpg'))
    const poster = await ask(`variants/${row.poster}/320.webp`)
    assert.equal(poster.status, 200)
    assert.equal((await sharp(await bytes(poster)).metadata()).width, 320)

    // Drawn as a player, and its upload never served.
    assert.match(await renderMarkdown(md, { media: media.mediaInfo }), /<video controls playsinline preload="metadata" poster="\/media\/variants\/video\/[^"]+\.jpg\/320\.jpg" width="320" height="240"/)
    assert.equal((await ask(row.source)).status, 404)
  })

  test('a file that is not a video, or is too large, is refused; one ffmpeg cannot read fails and says why', async () => {
    const notVideo = await send(new Blob(['hello, not a video at all']).stream(), 'clip.mov')
    assert.equal(notVideo.status, 415)
    assert.equal((await send(new Blob([new Uint8Array(clip)]).stream(), 'notes.txt', 'text/plain')).status, 415)
    assert.equal((await send(new Blob([new Uint8Array(clip)]).stream(), 'big.mov', 'video/quicktime', { 'content-length': String(600 * 1024 * 1024) })).status, 413)

    const junk = Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from('ftypqt  '), Buffer.alloc(2000, 7)])
    const res = await send(new Blob([new Uint8Array(junk)]).stream(), 'broken.mov')
    assert.equal(res.status, 200)
    const key = ((await res.json()) as { url: string }).url.slice('/media/'.length)
    await video.videosIdle()
    const [row] = await s.rows<{ status: string; error: string }>('SELECT status, error FROM media WHERE key = $1', [key])
    assert.equal(row?.status, 'failed')
    assert.ok(row.error.length > 10, row.error)
  })

  test('the MCP\'s upload address takes a PUT within the hour, and nothing unsigned', async () => {
    const put = await handler(app.load, '/src/routes/api/upload/video.ts', 'PUT')
    const { uploadUrl } = await app.load<typeof import('../src/server/uploadUrls.ts')>('/src/server/uploadUrls.ts')
    const made = uploadUrl('video', 'https://schier.test', 'clip.mov')
    assert.ok(made)
    const send = (url: string) => put({ request: new Request(url, { method: 'PUT', body: new Blob([new Uint8Array(clip)]).stream(), duplex: 'half' } as RequestInit), params: {} })
    const res = await send(made.url)
    assert.equal(res.status, 200)
    assert.match(((await res.json()) as { path: string }).path, /^\/media\/video\/.+\.mp4$/)
    assert.equal((await send(made.url.replace('clip.mov', 'other.mov'))).status, 404)
    const old = uploadUrl('video', 'https://schier.test', 'clip.mov', Date.now() - 2 * 60 * 60 * 1000)!
    assert.equal((await send(old.url)).status, 404)
    await video.videosIdle()
  })
})

test('the transcode keeps to 1080p, drops metadata, and maps HDR to SDR', () => {
  const plain = video.transcodeArgs('in.mov', 'out.mp4', false)
  const hdr = video.transcodeArgs('in.mov', 'out.mp4', true)
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1]!
  assert.equal(after(plain, '-movflags'), '+faststart')
  assert.equal(after(plain, '-map_metadata'), '-1')
  assert.match(after(plain, '-vf'), /min\(iw,if\(gte\(iw,ih\),1920,1080\)\)/)
  assert.doesNotMatch(after(plain, '-vf'), /tonemap/)
  assert.match(after(hdr, '-vf'), /tonemap=tonemap=hable/)
})
