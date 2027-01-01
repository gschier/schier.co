// Galleries (BRIEF.md, Gallery, media tray and large view):
//   node --test test/gallery.test.ts
//
// No database: the gallery fence read and edited (src/lib/gallery.ts), drawn
// by the renderer for a page, for the admin and for the feed, with lines that
// are not images; the newsletter's email and a post's summary with a gallery
// in them; and the time a photo or video was taken, read from its metadata
// (src/server/takenAt.ts).

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import sharp from 'sharp'
import { addItems, bodyKeys, findGalleries, galleryFence, itemLine, mediaInDoc, moreLine, moveItem, parseGallery, removeItem, setCaption, stripShape } from '../src/lib/gallery.ts'
import { mediaKey, type MediaInfo } from '../src/lib/media.ts'
import { mediaKeysIn, renderMarkdown, summarize } from '../src/server/markdown.ts'
import { exifTakenAt, videoTakenAt } from '../src/server/takenAt.ts'

const BODY = ['![The rows in clamps](/media/images/a/1.jpg)', '', '![Gluing \\[up\\]](/media/video/1-ab.mp4 "loop")', 'a stray line', '![one](/a.jpg) ![two](/b.jpg)', '![Wheels](/media/images/a/2.jpg)'].join('\n')

describe('the fence', () => {
  test('is read line by line: images in order, blank lines nothing, anything else a problem', () => {
    const { items, problems } = parseGallery(BODY)
    assert.deepEqual(
      items.map((i) => [i.alt, i.url, i.title, i.line]),
      [
        ['The rows in clamps', '/media/images/a/1.jpg', null, 0],
        ['Gluing [up]', '/media/video/1-ab.mp4', 'loop', 2],
        ['Wheels', '/media/images/a/2.jpg', null, 5],
      ],
    )
    assert.deepEqual(
      problems.map((p) => [p.line, p.reason]),
      [
        [3, 'is not an image'],
        [4, 'is not one image alone on its line'],
      ],
    )
  })

  test('is edited line by line, leaving the lines that are not items where they are', () => {
    // The first to the last place: the others move up one.
    assert.deepEqual(parseGallery(moveItem(BODY, 0, 2)).items.map((i) => i.alt), ['Gluing [up]', 'Wheels', 'The rows in clamps'])
    assert.equal(moveItem(BODY, 0, 2).split('\n')[3], 'a stray line')
    assert.deepEqual(parseGallery(moveItem(BODY, 2, 1)).items.map((i) => i.alt), ['The rows in clamps', 'Wheels', 'Gluing [up]'])
    assert.equal(moveItem(BODY, 0, 9), BODY, 'a place that is not there changes nothing')
    assert.deepEqual(parseGallery(removeItem(BODY, 1)).items.map((i) => i.alt), ['The rows in clamps', 'Wheels'])
    assert.equal(setCaption(BODY, 0, 'Clamped [tight]\nall day').split('\n')[0], '![Clamped \\[tight\\] all day](/media/images/a/1.jpg)')
    assert.equal(setCaption(BODY, 1, 'Glue').split('\n')[2], '![Glue](/media/video/1-ab.mp4 "loop")', 'the title is kept')
    const added = addItems(BODY, [{ alt: 'New', url: '/media/images/a/3.jpg' }])
    assert.equal(added.split('\n')[6], '![New](/media/images/a/3.jpg)')
    assert.equal(addItems('', [{ alt: 'A', url: '/a.jpg' }]), '![A](/a.jpg)')
    assert.equal(galleryFence([{ alt: 'A', url: '/a.jpg' }, { alt: '', url: '/b.jpg' }]), '```gallery\n![A](/a.jpg)\n![](/b.jpg)\n```')
    assert.equal(itemLine({ alt: 'x', url: '/v.mp4', title: 'loop' }), '![x](/v.mp4 "loop")')
  })

  test('is found in a post, as the editor draws its cards; other fences are not galleries', () => {
    const md = 'Hi\n\n```gallery\n![A](/a.jpg)\n```\n\n```js\n```gallery\n```\n\n~~~~gallery\n![B](/b.jpg)\n~~~~'
    const found = findGalleries(md)
    assert.equal(found.length, 2)
    assert.equal(md.slice(found[0]!.from, found[0]!.to), '```gallery\n![A](/a.jpg)\n```')
    assert.equal(found[1]!.body, '![B](/b.jpg)')
  })

  test("a post's media in order: on their own lines, in paragraphs and in galleries, not in code", () => {
    const md = '![One](/media/images/a/1.jpg)\n\nText ![Two](/media/images/a/2.jpg) more.\n\n```gallery\n![Three](/media/video/3-ab.mp4)\n```\n\n```md\n![Not](/media/images/a/9.jpg)\n```'
    assert.deepEqual(mediaInDoc(md).map((m) => m.alt), ['One', 'Two', 'Three'])
    assert.deepEqual(mediaInDoc(md).map((m) => md.slice(m.from, m.from + 2)), ['![', '![', '!['])
    assert.deepEqual(bodyKeys(md + '\n\n![Far](https://example.com/x.jpg) ![Poster](/media/video/3-ab.jpg) ![Again](/media/images/a/1.jpg)', mediaKey), ['images/a/1.jpg', 'images/a/2.jpg', 'video/3-ab.mp4'])
  })

  test('what a post shows is read on the server as its page reads it: by reference too, not in code or a comment', () => {
    const md = '![A][a]\n\nSee `![Not](/media/images/a/8.jpg)`.\n\n<!-- ![Hidden](/media/images/a/7.jpg) -->\n\n```gallery\n![B](/media/images/a/2.jpg) ![C](/media/images/a/3.jpg)\n![D](/media/video/4-ab.mp4)\n```\n\n[a]: /media/images/a/1.jpg'
    assert.deepEqual(mediaKeysIn(md), ['images/a/1.jpg', 'video/4-ab.mp4'])
    assert.deepEqual(mediaKeysIn('No image now.\n\n[a]: /media/images/a/1.jpg'), [], 'a reference no image uses is nothing')
    assert.deepEqual(
      mediaInDoc(md).map((m) => [m.alt, m.url]),
      [
        ['A', '/media/images/a/1.jpg'],
        ['D', '/media/video/4-ab.mp4'],
      ],
      'the editor reads them the same',
    )
  })

  test("has the shape of its tallest item, within reason, and its widest item's", () => {
    assert.deepEqual(stripShape([1.5, 0.8, 1.9]), { tall: 0.8, wide: 1.9 })
    assert.deepEqual(stripShape([0.4, 1]), { tall: 0.75, wide: 1 }, 'a very tall one does not make the strip taller than 3:4')
    assert.deepEqual(stripShape([3, 4]), { tall: 2, wide: 4 })
    assert.deepEqual(stripShape([0.5]), { tall: 0.75, wide: 0.75 })
    assert.deepEqual(stripShape([]), { tall: 4 / 3, wide: 4 / 3 })
  })

  test('says how many more there are', () => {
    assert.equal(moreLine([{ video: false }]), '1 more photo on the site')
    assert.equal(moreLine([{ video: false }, { video: false }]), '2 more photos on the site')
    assert.equal(moreLine([{ video: true }]), '1 more video on the site')
    assert.equal(moreLine([{ video: true }, { video: false }]), '2 more photos and videos on the site')
  })
})

describe('the renderer', () => {
  const image = (width: number, height: number, more: Partial<MediaInfo> = {}): MediaInfo => ({ kind: 'image', format: 'jpeg', width, height, animated: false, status: 'ready', poster: null, duration: null, error: null, ...more })
  const known = new Map<string, MediaInfo>([
    ['images/a/1.jpg', image(4000, 3000)],
    ['images/a/2.jpg', image(3000, 4000)],
    ['video/1-ab.mp4', image(1920, 1080, { kind: 'video', format: 'mp4', poster: 'video/1-ab.jpg', duration: 3 })],
    ['video/2-ab.mp4', image(0, 0, { kind: 'video', format: 'mp4', width: null, height: null, status: 'processing' })],
  ])
  const lookup = async (keys: string[]) => new Map(keys.flatMap((k) => (known.has(k) ? [[k, known.get(k)!] as const] : [])))
  const POST = ['Before.', '', '```gallery', '![Wide "one"](/media/images/a/1.jpg)', '![The clip](/media/video/1-ab.mp4)', 'not an image', '![Upright](/media/images/a/2.jpg)', '![Still converting](/media/video/2-ab.mp4)', '```', '', 'After.'].join('\n')

  test('on a page: one strip shaped by its tallest and widest, each item its own shape with its caption, sized, lazy after the first', async () => {
    const html = await renderMarkdown(POST, { media: lookup, url: '/blog/a-post' })
    assert.match(html, /^<p>Before\.<\/p>\n<div class="gallery" style="--gallery-ar:0\.7500;--gallery-wide:1\.7778"><div class="gallery__track" tabindex="0" role="group" aria-label="Gallery, 3 photos and videos">/)
    const items = html.split('<figure class="gallery__item"').slice(1)
    assert.equal(items.length, 3, 'the converting video is left out for a reader')
    assert.match(items[0]!, /^ aria-label="1 of 3" style="--ar:1\.3333"><div class="gallery__frame"><picture><source type="image\/webp" srcset="[^"]+320\.webp 320w/)
    assert.match(items[0]!, /alt="Wide &ldquo;one&rdquo;" width="4000" height="3000" class="sized" style="--ar:1\.3333" decoding="async" \/><\/picture><\/div><figcaption>Wide &ldquo;one&rdquo;<\/figcaption><\/figure>/)
    assert.doesNotMatch(items[0]!, /loading=/, 'the first image of the post is not lazy')
    assert.match(items[1]!, /<video controls playsinline preload="metadata" poster="\/media\/variants\/video\/1-ab\.jpg\/1280\.jpg" width="1920" height="1080" class="sized"/)
    assert.match(items[2]!, /alt="Upright" width="3000" height="4000" class="sized" style="--ar:0\.7500" loading="lazy"/)
    assert.match(items[1]!, /^ aria-label="2 of 3" style="--ar:1\.7778">/)
    // Its arrows are its script's to add, and nothing counts.
    assert.match(items[2]!, /<figcaption>Upright<\/figcaption><\/figure><\/div><\/div>\n<p>After\.<\/p>$/)
    assert.doesNotMatch(html, /<button|3 of 3<\//)
    assert.doesNotMatch(html, /gallery__notice|not an image|Still converting/, 'a reader is told nothing of the bad line')
  })

  test('the admin is told which lines are left out, and sees the video still converting', async () => {
    const html = await renderMarkdown(POST, { media: lookup, admin: true })
    assert.match(html, /<ul class="gallery__notice"><li>Line 3 of the gallery is not an image, so it is left out: <code>not an image<\/code><\/li><\/ul>/)
    assert.match(html, /<span class="video-pending" data-video-status="processing">/)
    assert.equal(html.split('<figure class="gallery__item"').length - 1, 4)
  })

  test('a gallery of nothing but bad lines is nothing to a reader and a notice to the admin; nothing throws', async () => {
    const md = '```gallery\n<script>alert(1)</script>\n![x](\n```'
    assert.equal(await renderMarkdown(md, { media: lookup }), '')
    const admin = await renderMarkdown(md, { media: lookup, admin: true })
    assert.match(admin, /<div class="gallery gallery--empty"><ul class="gallery__notice"><li>Line 1 of the gallery is not an image, so it is left out: <code>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/code><\/li><li>Line 2 of the gallery is not one image alone on its line/)
    assert.equal(await renderMarkdown('```gallery\n```', { media: lookup }), '')
    assert.match(await renderMarkdown('```gallery extra\n![A](/a.jpg)\n```'), /<pre class="shiki/, 'with more after the word it is code')
  })

  test('in a feed: the first item and how many more, linked to the post; a video first is its poster', async () => {
    const feed = await renderMarkdown(POST, { media: lookup, target: 'feed', url: 'https://schier.test/blog/a-post' })
    assert.equal(
      feed,
      '<p>Before.</p>\n<p><img src="/media/variants/images/a/1.jpg/960.jpg" alt="Wide &ldquo;one&rdquo;" width="960" height="720" /></p><p><a href="https://schier.test/blog/a-post">2 more photos and videos on the site</a></p>\n<p>After.</p>',
    )
    const video = await renderMarkdown('```gallery\n![Clip](/media/video/1-ab.mp4)\n![Upright](/media/images/a/2.jpg)\n```', { media: lookup, target: 'feed', url: 'https://schier.test/blog/b' })
    assert.equal(video, '<p><a href="https://schier.test/blog/b"><img src="/media/variants/video/1-ab.jpg/960.jpg" alt="Clip" width="960" height="540" /></a></p><p><a href="https://schier.test/blog/b">1 more photo on the site</a></p>')
    const one = await renderMarkdown('```gallery\n![Only](/media/images/a/2.jpg)\n```', { media: lookup, target: 'feed', url: 'https://schier.test/blog/c' })
    assert.doesNotMatch(one, /more/)
  })

  test('without what is known of the media, the items are plain images in the same strip', async () => {
    const html = await renderMarkdown('```gallery\n![A](/media/images/a/1.jpg)\n![B](https://example.com/b.jpg)\n```')
    assert.match(html, /<div class="gallery" style="--gallery-ar:1\.3333;--gallery-wide:1\.3333">.*<figure class="gallery__item" aria-label="1 of 2"><div class="gallery__frame"><img src="\/media\/images\/a\/1\.jpg" alt="A" \/><\/div><figcaption>A<\/figcaption>.*<img src="https:\/\/example\.com\/b\.jpg" alt="B" \/>/s)
  })

  test("the app's own addresses for files not uploaded yet are drawn in their places, as they are", async () => {
    // native/SchierKit, PreviewFiles; its page finds each by its src.
    const local = 'schier-preview://0b0e7a52-91a5-4f5e-8a55-0d1c6a1f2b3c/'
    const html = await renderMarkdown(`\`\`\`gallery\n![Here](${local})\n![There](/media/images/a/2.jpg)\n\`\`\`\n\n![Alone](${local})`, { media: lookup, admin: true })
    assert.ok(html.includes(`<figure class="gallery__item" aria-label="1 of 2"><div class="gallery__frame"><img src="${local}" alt="Here" /></div><figcaption>Here</figcaption></figure>`), html)
    assert.match(html, /aria-label="2 of 2" style="--ar:0\.7500"/)
    assert.ok(html.includes(`<p><img src="${local}" alt="Alone" /></p>`))
    assert.doesNotMatch(html, /gallery__notice/)
  })

  test("a post's summary carries no gallery markdown (its email: test/newsletter.test.ts)", async () => {
    const md = '```gallery\n![A](/media/images/a/1.jpg)\n![B](/media/images/a/2.jpg)\n```\n\nThe opening words of the post.\n\nMore.'
    assert.equal(summarize(md), 'The opening words of the post.')
    assert.equal(summarize('Opening.\n\n' + md), 'Opening.')
  })
})

describe('the time taken', () => {
  test("is read from a photo's EXIF at its offset, or as UTC without one; the place is not read", async () => {
    const raw = { raw: { width: 8, height: 8, channels: 3 as const } }
    const pixels = Buffer.alloc(8 * 8 * 3, 128)
    const exif = async (data: Record<string, Record<string, string>>) => (await sharp(await sharp(pixels, raw).jpeg().withExif(data).toBuffer()).metadata()).exif
    const gps = { GPSLatitudeRef: 'N', GPSLatitude: '37/1 46/1 2999/100', GPSLongitudeRef: 'W', GPSLongitude: '122/1 25/1 999/100' }
    assert.equal(exifTakenAt(await exif({ IFD2: { DateTimeOriginal: '2026:12:01 09:30:00', OffsetTimeOriginal: '+01:00' }, IFD3: gps }))?.toISOString(), '2026-12-01T08:30:00.000Z')
    assert.equal(exifTakenAt(await exif({ IFD2: { DateTimeOriginal: '2026:12:01 09:30:00', OffsetTimeOriginal: '-05:00' } }))?.toISOString(), '2026-12-01T14:30:00.000Z')
    assert.equal(exifTakenAt(await exif({ IFD2: { DateTimeOriginal: '2026:12:01 09:30:00' } }))?.toISOString(), '2026-12-01T09:30:00.000Z')
    assert.equal(exifTakenAt(await exif({ IFD0: { DateTime: '2025:01:02 03:04:05' } }))?.toISOString(), '2025-01-02T03:04:05.000Z')
    assert.equal(exifTakenAt(await exif({ IFD2: { DateTimeOriginal: '0000:00:00 00:00:00' } })), null)
    assert.equal(exifTakenAt(await exif({ IFD3: gps })), null, 'a place alone is no time')
    assert.equal(exifTakenAt(Buffer.from('not exif at all')), null)
    assert.equal(exifTakenAt(undefined), null)
  })

  test("is read from what ffmpeg says of a video: an iPhone's own date first, else the container's", () => {
    const said = 'Input #0, mov,mp4\n  Metadata:\n    creation_time   : 2026-12-01T10:30:00.000000Z\n    com.apple.quicktime.creationdate: 2026-12-01T11:31:00+0100\n    com.apple.quicktime.location.ISO6709: +37.7749-122.4194/'
    assert.equal(videoTakenAt(said)?.toISOString(), '2026-12-01T10:31:00.000Z')
    assert.equal(videoTakenAt('    creation_time   : 2026-12-01T10:30:00.000000Z')?.toISOString(), '2026-12-01T10:30:00.000Z')
    assert.equal(videoTakenAt('    creation_time   : 1970-01-01T00:00:00.000000Z'), null)
    assert.equal(videoTakenAt('Duration: 00:00:03.00'), null)
  })
})
