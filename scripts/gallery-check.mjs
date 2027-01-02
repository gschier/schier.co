#!/usr/bin/env node
// Galleries, the large view and the media tray in a real browser (BRIEF.md,
// Gallery, media tray and large view):
//
//   nice -n 10 node scripts/gallery-check.mjs
//
// Starts a dev server of its own on a free port, over the local database
// (DATABASE_URL in .env, localhost only) and a scratch ASSETS_DIR (no
// bucket, no fallback). Makes, in a scratch folder, six phone photos (four
// wide, two upright) carrying a GPS position and the time they were taken,
// two more for the tray alone, and a short clip; a throwaway user and
// session; and a draft. Uploads the files for the draft through the
// editor's upload route (so they land in its tray), writes a post with a
// photo on its own, a gallery holding the clip and one mixing upright and
// wide photos, and publishes it.
//
// In Chromium and WebKit, at 375 wide (a phone, touch), an iPad held
// upright (touch) and a desktop:
// - the post: each gallery holds its space before its photos load (they are
//   held back a moment) and nothing under it moves when they do; each photo
//   is whole, its own shape, as tall as the rest (gallery-heights-check.mjs
//   has more of that), its caption right under it, and a slice of the next
//   one shows; its arrows (to a mouse) and the arrow keys step it, two
//   presses going two; a swipe (Chromium's own touch scroll gesture; in
//   WebKit, the strip scrolled) snaps to the next item, the last included,
//   and opens nothing; a video playing stops when swiped away; a tap on a
//   photo opens the large view at a size made for the screen, one by itself
//   alone, a gallery's with the rest of its gallery, which arrow keys and its
//   buttons step through; Escape, a tap outside and (Chromium, touch) a swipe
//   down close it, the page is where it was with the gallery at the photo
//   last looked at, which has the focus; a photo that is a link stays one;
// - a post with no photos loads neither the gallery's script nor the large
//   view's, and the gallery post loads the large view's only when a photo
//   is tapped;
// - the editor: a tap on a photo's thumbnail opens the large view with the
//   editor not focused, its cursor where it was and the body not scrolled;
//   the Image button opens the tray (a sheet on one pane), whose tiles mark
//   what the post shows; a tap inserts one at the cursor, Select inserts a
//   gallery; a gallery's card is one fixed height, moves an item later (by
//   its button, or a mouse drag on a desktop) and undo puts it back; on a
//   desktop, the preview's galleries have arrows and its photos open large;
// - loading (a second post: a photo on its own, then a gallery of five, at
//   phone size, light and dark, its photos held back three seconds): a
//   gallery's frame and the lone photo's are a shade off the page before
//   their photos arrive; before it is reached only its first may be asked
//   for; once the gallery is in view only its first and
//   second photos are asked for, and on moving to the second, the third
//   and no later one; the large view makes the photo shown and those
//   either side of it as it opens.
//
// With --hold it makes the post and stops there, printing its addresses and
// the session's cookie on a line starting HOLD, and leaves the server up for
// a check by hand (the iOS Simulator) until it is stopped (Ctrl-C or
// SIGTERM).
//
// Then it deletes the post, the media rows made in the run and the user,
// stops the server and removes the scratch folders. Screenshots go to
// SHOTS_DIR (default shots/, gitignored), gallery-*.png. The browsers are
// Playwright's headless shell and WebKit (never Google Chrome.app; see
// AGENTS.md), one at a time, closed however the run ends.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import bcrypt from 'bcryptjs'
import { config } from 'dotenv'
import ffmpeg from 'ffmpeg-static'
import pg from 'pg'
import { chromium, webkit } from 'playwright-core'
import sharp from 'sharp'

const root = new URL('..', import.meta.url).pathname
config({ path: join(root, '.env'), quiet: true })
const out = resolve(root, process.env.SHOTS_DIR || 'shots')
const SIZES = {
  phone: { viewport: { width: 375, height: 812 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  ipad: { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 },
}

const DATABASE = new URL(process.env.DATABASE_URL ?? 'postgresql://schierco:schierco@localhost:5439/schierco')
assert.ok(['localhost', '127.0.0.1'].includes(DATABASE.hostname), `the check uses the local database only, not ${DATABASE.hostname}`)
const stamp = Date.now().toString(36)
const CHECKER = { id: `usr_gc${stamp}`.slice(0, 25), session: `ses_gc${stamp}`.slice(0, 25), email: `gallery-check-${stamp}@example.invalid` }
const POST = { id: `pst_gc${stamp}`.slice(0, 25), slug: `gallery-check-${stamp}` }
const AHEAD = { id: `pst_ga${stamp}`.slice(0, 25), slug: `gallery-ahead-${stamp}` }

const step = (text) => console.log(`- ${text}`)

function browsersInstalled() {
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const newest = (prefix) =>
    readdirSync(cache)
      .filter((d) => d.startsWith(prefix))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))[0]
  const shell =
    process.env.PLAYWRIGHT_HEADLESS_SHELL ??
    (() => {
      const dir = join(cache, newest('chromium_headless_shell-'))
      return join(dir, readdirSync(dir).find((d) => d.startsWith('chrome-headless-shell-')), 'chrome-headless-shell')
    })()
  const safari = process.env.PLAYWRIGHT_WEBKIT ?? join(cache, newest('webkit-'), 'pw_run.sh')
  return { shell, safari }
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

// ---------------------------------------------------------------------------
// The files

const work = mkdtempSync(join(tmpdir(), 'sc-gallery-check-'))
const assets = mkdtempSync(join(tmpdir(), 'sc-gallery-check-assets-'))

/// A photo as a phone takes it, [width] × [height], with a GPS position and
/// the time it was taken, [hour] o'clock on 2026-12-01 at +01:00.
async function photo(name, width, height, hue, hour) {
  const raw = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) raw.set([((x / width) * 200 + hue) % 256, (y / height) * 200, 140], (y * width + x) * 3)
  const file = join(work, name)
  const when = `2026:12:01 ${String(hour).padStart(2, '0')}:00:00`
  await sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 85 })
    .withExif({
      IFD0: { Make: 'TestPhone', Model: 'Check 15', DateTime: when },
      IFD2: { DateTimeOriginal: when, OffsetTimeOriginal: '+01:00' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 46/1 2999/100', GPSLongitudeRef: 'W', GPSLongitude: '122/1 25/1 999/100' },
    })
    .toFile(file)
  return file
}

const files = {
  lone: await photo('IMG_2001.jpg', 2400, 1800, 0, 9),
  clamps: await photo('IMG_2002.jpg', 2400, 1800, 40, 10),
  wheels: await photo('IMG_2003.jpg', 2400, 1800, 80, 12),
  upright1: await photo('IMG_2004.jpg', 1800, 2400, 120, 13),
  wide: await photo('IMG_2005.jpg', 2400, 1350, 160, 14),
  upright2: await photo('IMG_2006.jpg', 1800, 2400, 200, 15),
  spare1: await photo('IMG_2007.jpg', 2400, 1800, 220, 16),
  spare2: await photo('IMG_2008.jpg', 1800, 2400, 240, 17),
}
const clip = join(work, 'IMG_2009.MOV')
execFileSync(ffmpeg, [
  ...['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3'],
  ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-metadata', 'creation_time=2026-12-01T10:30:00Z', '-f', 'mov', '-y', clip],
])
step(`made eight photos with GPS and the time taken, and a three-second clip, in ${work}`)

// ---------------------------------------------------------------------------

mkdirSync(out, { recursive: true })
const port = await freePort()
const BASE = `http://localhost:${port}`
const server = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'dev', '--port', String(port), '--strictPort'], {
  cwd: root,
  env: { ...process.env, BASE_URL: BASE, ASSETS_DIR: assets, ASSETS_FALLBACK_URL: '', AWS_ENDPOINT_URL: '', AWS_ACCESS_KEY_ID: '', AWS_SECRET_ACCESS_KEY: '', AWS_S3_BUCKET_NAME: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let said = ''
server.stdout.on('data', (d) => (said += d))
server.stderr.on('data', (d) => (said += d))

const database = new pg.Client({ connectionString: DATABASE.href })
await database.connect()
const started = (await database.query('SELECT LOCALTIMESTAMP::text AS t')).rows[0].t
await database.query('INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)', [CHECKER.id, CHECKER.email, 'Gallery check', await bcrypt.hash(`x-${stamp}`, 4)])
await database.query('INSERT INTO sessions (id, user_id) VALUES ($1, $2)', [CHECKER.session, CHECKER.id])
await database.query("INSERT INTO blog_posts (id, slug, title, content, image, published) VALUES ($1, $2, 'Gallery Check', '', '', false)", [POST.id, POST.slug])
const COOKIE = { name: 'sid', value: CHECKER.session, domain: 'localhost', path: '/' }

const browsers = []
const errors = []
let current = null

/// Uploads [file] for the post, as the editor does: its /media/ path.
async function upload(file) {
  const name = basename(file)
  const video = /\.mov$/i.test(name)
  const headers = { cookie: `sid=${CHECKER.session}`, origin: BASE }
  let res
  if (video) {
    res = await fetch(`${BASE}/api/admin/upload?name=${encodeURIComponent(name)}&post=${POST.id}`, { method: 'POST', headers: { ...headers, 'content-type': 'video/quicktime' }, body: readFileSync(file) })
  } else {
    const form = new FormData()
    form.append('file', new Blob([readFileSync(file)], { type: 'image/jpeg' }), name)
    res = await fetch(`${BASE}/api/admin/upload?post=${POST.id}`, { method: 'POST', headers, body: form })
  }
  const answer = await res.json()
  assert.ok(res.ok, `${name}: ${JSON.stringify(answer)}`)
  return answer.url
}

const view = (page) => `document.querySelector('.editor .cm-content').cmTile.root.view`
const bodyText = (page) => page.evaluate(`${view(page)}.state.doc.toString()`)

/// Which item gallery [n] shows, from 0: the one at the start of its strip,
/// or as near it as the strip's end allows.
const AT = (n) => {
  const track = document.querySelectorAll('.gallery__track')[n]
  const from = track.getBoundingClientRect().left + parseFloat(getComputedStyle(track).paddingLeft)
  const far = [...track.children].map((i) => Math.abs(Math.min(i.getBoundingClientRect().left - from + track.scrollLeft, track.scrollWidth - track.clientWidth) - track.scrollLeft))
  const at = far.indexOf(Math.min(...far))
  return far[at] < 2 ? at : -1
}
const shows = (page, n, i, timeout = 5000) => page.waitForFunction(`(${AT})(${n}) === ${i}`, null, { timeout })

/// Counts every layout shift from the start of the page (Chromium).
const SHIFTS = () => {
  window.__shift = 0
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__shift += entry.value
    }).observe({ type: 'layout-shift', buffered: true })
  } catch {
    window.__shift = null
  }
}

const watch = (page, label) => {
  current = page
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && errors.push(`${label} console: ${m.text()}`))
  page.on('dialog', (d) => d.accept())
}

/// Hides the dev server's TanStack devtools button, which sits over the
/// page's corner and never ships.
const noDevtools = (page) =>
  page.evaluate(() => {
    for (const mark of document.querySelectorAll('[id^="tsd-trigger"]')) {
      let node = mark.parentElement
      while (node && node !== document.body && getComputedStyle(node).position !== 'fixed') node = node.parentElement
      if (node && node !== document.body) node.style.display = 'none'
    }
  })

try {
  const deadline = Date.now() + 90000
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${BASE}/debug/health`)).ok) break
    } catch {}
    await new Promise((r) => setTimeout(r, 300))
  }
  assert.ok(Date.now() < deadline, `the dev server did not start:\n${said}`)
  step(`dev server on ${BASE}, media in ${assets}`)

  // The files, uploaded for the post: each lands in its tray.
  const paths = {}
  for (const [name, file] of Object.entries(files)) paths[name] = await upload(file)
  paths.clip = await upload(clip)
  const tray = (await database.query('SELECT key FROM post_media WHERE post_id = $1 ORDER BY position', [POST.id])).rows.map((r) => `/media/${r.key}`)
  assert.deepEqual(tray, Object.values(paths), 'every upload is in the post\'s tray, in order')
  // The table's times are UTC with no zone, read here as text.
  const taken = (await database.query('SELECT taken_at::text AS t FROM media WHERE key = $1', [paths.lone.slice(7)])).rows[0].t
  assert.equal(taken, '2026-12-01 08:00:00', 'the time taken was kept, at its offset, in UTC')
  const stored = await sharp(join(assets, ...paths.lone.slice(7).split('/'))).metadata()
  assert.equal(stored.exif, undefined, 'the stored photo has no EXIF, no GPS')
  step(`uploaded ${Object.keys(paths).length} files for the post; all in its tray, the time taken kept (${taken} UTC for 09:00 at +01:00), no EXIF stored`)

  // The clip converts.
  const until = Date.now() + 240000
  for (;;) {
    const { rows } = await database.query('SELECT status, taken_at::text AS t FROM media WHERE key = $1', [paths.clip.slice(7)])
    if (rows[0]?.status === 'ready') {
      assert.equal(rows[0].t, '2026-12-01 10:30:00', 'the clip\'s time taken was kept')
      break
    }
    assert.notEqual(rows[0]?.status, 'failed', 'the clip converts')
    assert.ok(Date.now() < until, 'the clip converted within four minutes')
    await new Promise((r) => setTimeout(r, 1000))
  }
  step('the clip converted, its time taken kept')

  const CONTENT = [
    'A short post about a board, written from phone photos.',
    '',
    `![The board on the shelf](${paths.lone})`,
    '',
    'The glue-up took an afternoon.',
    '',
    '```gallery',
    `![The rows in clamps](${paths.clamps})`,
    `![Gluing up, on video](${paths.clip})`,
    `![The wheels set in](${paths.wheels})`,
    '```',
    '',
    'Then the finish went on.',
    '',
    '```gallery',
    `![Upright, from above](${paths.upright1})`,
    `![Wide, the whole bench](${paths.wide})`,
    `![Upright again](${paths.upright2})`,
    '```',
    '',
    'The end.',
  ].join('\n')
  await database.query('UPDATE blog_posts SET content = $2, published = true, date = now() WHERE id = $1', [POST.id, CONTENT])
  step('wrote the post (a photo on its own, a gallery with the clip, one mixing upright and wide) and published it')

  // --hold: the post and its server are left up for a check by hand (the
  // iOS Simulator), until this is stopped; then cleaned up as ever.
  if (process.argv.includes('--hold')) {
    console.log(`HOLD ${JSON.stringify({ base: BASE, post: `${BASE}/blog/${POST.slug}`, editor: `${BASE}/admin/edit/${POST.id}`, cookie: COOKIE, email: CHECKER.email, password: `x-${stamp}` })}`)
    await new Promise((resolve) => {
      process.once('SIGTERM', resolve)
      process.once('SIGINT', resolve)
    })
    throw new Error('held, and stopped')
  }

  // The second post, for loading: a photo on its own, then a gallery of
  // five, each its own file.
  const AHEAD_ITEMS = [paths.clamps, paths.wheels, paths.upright1, paths.wide, paths.upright2]
  await database.query("INSERT INTO blog_posts (id, slug, title, content, image, published, date) VALUES ($1, $2, 'Gallery Ahead', $3, '', true, now())", [
    AHEAD.id,
    AHEAD.slug,
    ['Photos load as they are reached.', '', `![The board on the shelf](${paths.lone})`, '', ...Array(30).fill('More words before the gallery, so it starts well out of sight.\n'), '```gallery', ...AHEAD_ITEMS.map((p, i) => `![Photo ${i + 1}](${p})`), '```', '', 'The end.', '', `[![A link to the front page](${paths.lone})](/)`].join('\n'),
  ])

  const noMedia = (await database.query("SELECT slug FROM blog_posts WHERE published AND content NOT LIKE '%![%' AND content NOT LIKE '%<img%' ORDER BY date DESC LIMIT 1")).rows[0]?.slug
  assert.ok(noMedia, 'a published post without images in the local database')

  const { shell, safari } = browsersInstalled()
  for (const [engine, launch] of [
    ['chromium', () => chromium.launch({ executablePath: shell, headless: true })],
    ['webkit', () => webkit.launch({ executablePath: safari, headless: true })],
  ]) {
    const browser = await launch()
    browsers.push(browser)

    // ---------------------------------------------------------------------
    // Loading: the placeholder and the look-ahead, at phone size

    for (const scheme of ['light', 'dark']) {
      const label = `${engine} phone ${scheme}`
      const ctx = await browser.newContext({ ...SIZES.phone, colorScheme: scheme })
      await ctx.route(/\/media\/variants\//, async (route) => {
        await new Promise((r) => setTimeout(r, 3000))
        await route.continue().catch(() => {})
      })
      const page = await ctx.newPage()
      watch(page, label)
      const asked = []
      page.on('request', (r) => asked.push(r.url()))
      await page.goto(`${BASE}/blog/${AHEAD.slug}`, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('.gallery--live')
      await noDevtools(page)
      assert.match(await page.evaluate(() => document.documentElement.getAttribute('theme') ?? ''), new RegExp(`^${scheme}`), `${label}: the page is in ${scheme}`)
      // Which of the gallery's photos have been asked for, by number.
      const keys = AHEAD_ITEMS.map((p) => p.slice('/media/'.length))
      const requested = () => keys.flatMap((k, i) => (asked.some((u) => u.includes(`/variants/${k}/`)) ? [i + 1] : []))
      const notYet = requested()
      assert.ok(notYet.every((n) => n === 1), `${label}: before the gallery is reached, only its first photo may be asked for (${notYet})`)

      // The gallery in view: its first photo shown, its frame the shade.
      await page.locator('.gallery').scrollIntoViewIfNeeded()
      await page.waitForTimeout(500)
      const shades = await page.evaluate(() => {
        const bg = (el) => getComputedStyle(el).backgroundColor
        // The page's own: the first box under the gallery with a colour.
        const ground = () => {
          for (let n = document.querySelector('.gallery').parentElement; n; n = n.parentElement) if (!/rgba\(0, 0, 0, 0\)|transparent/.test(bg(n))) return bg(n)
          return bg(document.documentElement)
        }
        const lone = document.querySelector('article.blog-post img[alt="The board on the shelf"]')
        const first = document.querySelector('.gallery__item img')
        return { page: ground(), lone: bg(lone), loneDone: lone.complete && lone.naturalWidth > 0, first: bg(first), firstDone: first.complete && first.naturalWidth > 0, firstBox: Math.round(first.getBoundingClientRect().height) }
      })
      assert.ok(!shades.firstDone && !shades.loneDone, `${label}: the photos are held back for this: ${JSON.stringify(shades)}`)
      assert.ok(shades.firstBox > 150, `${label}: the gallery's photo holds its box while it loads (${shades.firstBox}px)`)
      for (const which of ['lone', 'first']) {
        assert.ok(!/rgba\(0, 0, 0, 0\)|transparent/.test(shades[which]) && shades[which] !== shades.page, `${label}: the ${which} photo's box is a shade off the page (${shades[which]} on ${shades.page})`)
      }
      if (engine === 'chromium' && scheme === 'dark') await page.screenshot({ path: join(out, 'gallery-loading-phone-dark.png') })
      await page.waitForTimeout(1000)
      assert.deepEqual(requested(), [1, 2], `${label}: with the first shown, only the first and second are asked for`)

      // Once loaded, the shade is under the photo, never around it.
      await page.waitForFunction(() => [...document.querySelectorAll('.gallery__item:nth-child(-n+2) img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 20000 })
      const fitted = await page.evaluate(() => {
        const img = document.querySelector('.gallery__item img')
        const r = img.getBoundingClientRect()
        return Math.abs(r.width / r.height - img.naturalWidth / img.naturalHeight)
      })
      assert.ok(fitted < 0.02, `${label}: the photo fills its box exactly, so no shade shows around it (${fitted})`)

      // On to the second: the third is asked for, no later one.
      await page.locator('.gallery__next').evaluate((b) => b.click())
      await shows(page, 0, 1)
      await page.waitForTimeout(1000)
      assert.deepEqual(requested(), [1, 2, 3], `${label}: on the second, the third is asked for and no later one`)
      step(`${label}: before loading the lone photo's box is ${shades.lone} and the gallery's ${shades.first} on a page of ${shades.page}; the gallery in view asked for photos 1 and 2, moving to 2 asked for 3, nothing later`)

      // The large view, opened on the gallery's second: its neighbours are
      // asked for too.
      if (scheme === 'light') {
        const second = page.locator('.gallery__item').nth(1).locator('img')
        await second.tap()
        await page.waitForSelector('.lightbox')
        await page.waitForTimeout(500)
        const inView = await page.evaluate(() =>
          [...document.querySelectorAll('.lightbox__slide')].map((s) => !!s.querySelector('img')),
        )
        assert.deepEqual(inView.map((x, i) => (x ? i + 1 : 0)).filter(Boolean), [1, 2, 3], `${label}: the large view at "2 of 5" has made its photo and those either side (${inView})`)
        const shade = await page.evaluate(() => {
          const img = document.querySelector('.lightbox__slide[aria-hidden="false"] img')
          return { bg: getComputedStyle(img).backgroundColor, done: img.complete && img.naturalWidth > 0 }
        })
        if (!shade.done) assert.ok(!/rgba\(0, 0, 0, 0\)|transparent/.test(shade.bg), `${label}: the large view's photo has a shade while it loads (${shade.bg})`)
        await page.keyboard.press('Escape')
        // A photo that is a link goes where it says.
        assert.equal(await page.locator('a > picture > img, a > figure img, a > img').first().getAttribute('role'), null)
        await page.locator('article a img').tap()
        await page.waitForURL(`${BASE}/`)
        step(`${label}: the large view opened at the gallery's second photo made it and those either side${shade.done ? '' : `, ${shade.bg} while loading`}`)
      }
      await ctx.close()
    }

    // Without script: every gallery photo is the browser's own lazy loading,
    // none held back, each with the shade from the stylesheet alone.
    {
      const label = `${engine} phone, no script`
      const ctx = await browser.newContext({ ...SIZES.phone, javaScriptEnabled: false })
      await ctx.route(/\/media\/variants\//, async (route) => {
        await new Promise((r) => setTimeout(r, 3000))
        await route.continue().catch(() => {})
      })
      const page = await ctx.newPage()
      watch(page, label)
      await page.goto(`${BASE}/blog/${AHEAD.slug}`, { waitUntil: 'domcontentloaded' })
      await page.locator('.gallery').scrollIntoViewIfNeeded()
      await page.waitForTimeout(500)
      const plain = await page.evaluate(() =>
        [...document.querySelectorAll('.gallery__item img')].map((i) => ({ display: getComputedStyle(i).display, bg: getComputedStyle(i).backgroundColor, lazy: i.loading })),
      )
      assert.ok(plain.every((p) => p.display !== 'none'), `${label}: no photo is held back: ${JSON.stringify(plain)}`)
      assert.ok(plain.slice(1).every((p) => p.lazy === 'lazy'), `${label}: the rest are lazy, as before`)
      assert.ok(plain.every((p) => !/rgba\(0, 0, 0, 0\)|transparent/.test(p.bg)), `${label}: each has the shade: ${JSON.stringify(plain)}`)
      await ctx.close()
      step(`${label}: all ${plain.length} gallery photos drawn and lazy as before, each ${plain[0].bg} while loading`)
    }

    for (const [size, device] of Object.entries(SIZES)) {
      const label = `${engine} ${size}`
      const touch = !!device.hasTouch

      // -------------------------------------------------------------------
      // The post

      const ctx = await browser.newContext(device)
      await ctx.addInitScript(SHIFTS)
      // The photos come late, so their room is measured before they arrive.
      await ctx.route(/\/media\/variants\//, async (route) => {
        await new Promise((r) => setTimeout(r, 700))
        await route.continue()
      })
      const page = await ctx.newPage()
      watch(page, label)
      const loaded = []
      page.on('request', (r) => loaded.push(r.url()))
      assert.equal((await page.goto(`${BASE}/blog/${POST.slug}`, { waitUntil: 'domcontentloaded' })).status(), 200)
      await page.waitForSelector('.gallery--live')
      await noDevtools(page)
      const before = await page.evaluate(() => ({
        galleries: [...document.querySelectorAll('.gallery')].map((g) => Math.round(g.getBoundingClientRect().height)),
        after: [...document.querySelectorAll('article.blog-post > p')].map((p) => Math.round(p.getBoundingClientRect().top + scrollY)),
        loaded: [...document.querySelectorAll('.gallery img')].filter((i) => i.complete && i.naturalWidth).length,
      }))
      assert.ok(before.galleries.every((h) => h > 150), `${label}: each gallery holds its room before its photos load: ${before.galleries}`)
      // Every photo in the first gallery, then the second, comes in, each
      // once it is reached: the page is long enough that a browser may wait.
      for (const g of [0, 1]) {
        await page.locator('.gallery').nth(g).scrollIntoViewIfNeeded()
        const count = await page.locator('.gallery').nth(g).locator('.gallery__item').count()
        for (let i = 0; i < count; i++) {
          await page.locator('.gallery').nth(g).locator('.gallery__track').evaluate((t, i) => t.scrollTo({ left: t.children[i].getBoundingClientRect().left - t.getBoundingClientRect().left + t.scrollLeft, behavior: 'instant' }), i)
          await page.waitForTimeout(80)
        }
        await page.locator('.gallery').nth(g).locator('.gallery__track').evaluate((t) => t.scrollTo({ left: 0, behavior: 'instant' }))
      }
      await page.evaluate(() => scrollTo(0, 0))
      await page.waitForFunction(() => [...document.querySelectorAll('article.blog-post img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 60000 })
      const afterLoad = await page.evaluate(() => ({
        galleries: [...document.querySelectorAll('.gallery')].map((g) => Math.round(g.getBoundingClientRect().height)),
        after: [...document.querySelectorAll('article.blog-post > p')].map((p) => Math.round(p.getBoundingClientRect().top + scrollY)),
        shift: window.__shift,
      }))
      assert.deepEqual(afterLoad.galleries, before.galleries, `${label}: the galleries kept their height as photos loaded`)
      assert.deepEqual(afterLoad.after, before.after, `${label}: nothing under them moved`)
      if (afterLoad.shift !== null) assert.ok(afterLoad.shift < 0.01, `${label}: layout shift ${afterLoad.shift}`)
      step(`${label}: galleries ${before.galleries.join(' and ')}px tall before and after ${before.loaded === 0 ? 'their photos arrived' : 'loading'}; paragraphs unmoved${afterLoad.shift === null ? '' : `; layout shift ${afterLoad.shift.toFixed(4)}`}`)

      // Mixed upright and wide, each whole at its own shape, its caption right
      // under it, and some of the next one in sight.
      const fit = await page.evaluate(() => {
        const track = document.querySelectorAll('.gallery__track')[1]
        const right = Math.min(innerWidth, track.getBoundingClientRect().right)
        return [...track.children].map((item, i) => {
          const m = item.querySelector('img').getBoundingClientRect()
          const img = item.querySelector('img')
          const next = track.children[i + 1]?.getBoundingClientRect()
          return { media: [Math.round(m.width), Math.round(m.height)], shape: m.width / m.height - img.naturalWidth / img.naturalHeight, under: item.querySelector('figcaption').getBoundingClientRect().top - m.bottom, gap: next && next.left - m.right, slice: i === 0 && right - next.left }
        })
      })
      assert.ok(fit.every((f) => Math.abs(f.shape) < 0.02), `${label}: each photo is whole: ${JSON.stringify(fit)}`)
      assert.ok(fit.every((f) => f.media[1] === fit[0].media[1]), `${label}: they are all one height: ${JSON.stringify(fit)}`)
      assert.ok(fit.every((f) => f.under > 4 && f.under < 20), `${label}: each caption is right under its photo: ${JSON.stringify(fit)}`)
      assert.ok(fit.slice(0, -1).every((f) => f.gap > 4 && f.gap < 14), `${label}: small gaps: ${JSON.stringify(fit)}`)
      assert.ok(fit[0].slice > 24, `${label}: some of the next one shows (${fit[0].slice}px)`)
      step(`${label}: the mixed gallery's photos are ${fit.map((f) => f.media.join(' × ')).join(', ')}, each whole with its caption under it, ${Math.round(fit[0].slice)}px of the second showing beside the first`)

      // The arrows, for a mouse, and the keys.
      const first = page.locator('.gallery').first()
      const press = (name) => first.locator(`.gallery__${name}`).evaluate((b) => b.click())
      await first.scrollIntoViewIfNeeded()
      await shows(page, 0, 0)
      const arrow = await first.locator('.gallery__next').boundingBox()
      assert.ok(touch ? arrow.width <= 2 : arrow.width > 30, `${label}: the arrows are ${touch ? 'only for a screen reader' : 'there to press'} (${arrow.width}px)`)
      assert.ok(await first.locator('.gallery__prev').isDisabled(), 'the first has no previous')
      if (touch) await press('next')
      else await first.locator('.gallery__next').click()
      await shows(page, 0, 1)
      await first.locator('.gallery__track').focus()
      await page.keyboard.press('ArrowRight')
      await shows(page, 0, 2)
      assert.ok(await first.locator('.gallery__next').isDisabled(), 'the last has no next')
      // Two at once go two.
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('ArrowLeft')
      await shows(page, 0, 0)
      await page.keyboard.press('ArrowRight')
      await shows(page, 0, 1)
      assert.equal(await first.locator('.gallery__said').textContent(), '2 of 3', 'which one is said')
      step(`${label}: the arrows and the arrow keys step the gallery to its last and back`)

      // A video playing stops when swiped away.
      const played = await first.locator('video').evaluate(async (v) => {
        v.muted = true
        try {
          await v.play()
        } catch (e) {
          return String(e)
        }
        return v.paused ? 'paused' : 'playing'
      })
      if (played === 'playing') {
        await press('prev')
        await page.waitForFunction(() => document.querySelector('.gallery video').paused, null, { timeout: 5000 })
        step(`${label}: the clip played in the gallery and stopped when it was moved on from`)
      } else {
        await press('prev')
        step(`${label}: this build does not play H.264 (${played}); the pause on swiping is checked where it does`)
      }
      await shows(page, 0, 0)

      // A swipe: the browser's own touch scroll in Chromium.
      // (Once the arrows' smooth scroll back has come to rest.)
      await page.waitForTimeout(400)
      if (engine === 'chromium' && touch) {
        const box = await first.locator('.gallery__track').boundingBox()
        const cdp = await ctx.newCDPSession(page)
        for (const to of [1, 2]) {
          await cdp.send('Input.synthesizeScrollGesture', { x: Math.round(box.x + box.width * 0.8), y: Math.round(box.y + box.height / 4), xDistance: -Math.round(box.width * 0.6), yDistance: 0, gestureSourceType: 'touch', speed: 1200 })
          await shows(page, 0, to)
        }
        await cdp.detach()
        step(`${label}: a touch swipe moved the gallery one item and it snapped there, and another to the last`)
      } else {
        await first.locator('.gallery__track').evaluate((t) => t.scrollBy({ left: t.clientWidth * 0.7, behavior: 'instant' }))
        await shows(page, 0, 1)
        step(`${label}: scrolled part way, the strip snapped to the second`)
      }
      assert.equal(await page.locator('.lightbox').count(), 0, `${label}: a swipe opens nothing`)
      if (size === 'phone' && engine === 'chromium') await page.screenshot({ path: join(out, 'gallery-post-phone.png') })

      // The large view.
      assert.ok(!loaded.some((u) => /lightbox/.test(u)), `${label}: the large view's script is not loaded before it is wanted`)
      assert.ok(loaded.some((u) => /galleryView/.test(u)), `${label}: the gallery's script is`)
      await page.locator('article.blog-post > p img, article.blog-post figure > img, article.blog-post figure > picture > img').first().scrollIntoViewIfNeeded()
      const scrolled = await page.evaluate(() => scrollY)
      const lone = page.locator('article.blog-post img[alt="The board on the shelf"]')
      if (touch) await lone.tap()
      else await lone.click()
      await page.waitForSelector('.lightbox')
      const shown = async () =>
        page.evaluate(() => {
          const slide = document.querySelector('.lightbox__slide[aria-hidden="false"]')
          const img = slide?.querySelector('img')
          return { count: document.querySelector('.lightbox__count').textContent, caption: slide?.querySelector('.lightbox__caption')?.textContent, src: img?.currentSrc.replace(location.origin, '') ?? '', focus: document.activeElement?.className ?? '', overflow: document.documentElement.style.overflow }
        })
      await page.waitForFunction(() => {
        const img = document.querySelector('.lightbox__slide[aria-hidden="false"] img')
        return img && img.complete && img.naturalWidth > 0
      })
      let lb = await shown()
      assert.ok(await page.locator('.lightbox__next').isHidden(), `${label}: one by itself has nothing to go on to`)
      assert.equal(lb.caption, 'The board on the shelf')
      assert.match(lb.src, /^\/media\/variants\/images\/a\/.+\/(640|960|1280|1920|2560)\.webp$/, `${label}: a copy made for the screen, not the original: ${lb.src}`)
      assert.equal(lb.focus, 'lightbox__close', 'focus moves into it')
      assert.equal(lb.overflow, 'hidden', 'the page behind does not scroll')
      if (size === 'phone' && engine === 'chromium') await page.screenshot({ path: join(out, 'gallery-large-view-post.png') })
      if (size === 'desktop') await page.screenshot({ path: join(out, `gallery-large-view-post-${engine}-desktop.png`) })
      // Tab stays inside.
      for (let i = 0; i < 4; i++) await page.keyboard.press('Tab')
      assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.lightbox')), `${label}: focus stays in the large view`)
      await page.keyboard.press('Escape')
      await page.waitForSelector('.lightbox', { state: 'detached' })
      assert.equal(await page.evaluate(() => scrollY), scrolled, `${label}: the page did not scroll behind it`)
      assert.equal(await page.evaluate(() => document.documentElement.style.overflow), '')
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('alt')), 'The board on the shelf', `${label}: focus goes back to the photo`)
      step(`${label}: a tap on a photo by itself opened it large, alone (${lb.src.split('/').slice(-1)[0]} for the screen), Tab stayed inside, Escape closed it and the page had not moved`)

      // A gallery's photo opens with the rest of its own gallery, and closes
      // with the gallery at the one last looked at; a tap outside closes.
      const inGallery = page.locator('.gallery').nth(1).locator('img').first()
      await inGallery.scrollIntoViewIfNeeded()
      const reading = await page.evaluate(() => scrollY)
      if (touch) await inGallery.tap()
      else await inGallery.click()
      await page.waitForSelector('.lightbox')
      const counted = (text) => page.waitForFunction((text) => document.querySelector('.lightbox__count').textContent === text, text)
      await counted('1 of 3')
      await page.keyboard.press('ArrowRight')
      await counted('2 of 3')
      assert.equal((await shown()).caption, 'Wide, the whole bench')
      if (touch) await page.locator('.lightbox__next').tap()
      else await page.locator('.lightbox__next').click()
      await counted('3 of 3')
      // The whole photo is on the screen, once it has come to rest.
      await page.waitForFunction(() => {
        const r = document.querySelector('.lightbox__slide[aria-hidden="false"] img').getBoundingClientRect()
        return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
      })
      // Above the photo, in the strip's room for the bar: the dark around it.
      const corner = { x: Math.round(device.viewport.width * 0.3), y: 40 }
      if (touch) await page.touchscreen.tap(corner.x, corner.y)
      else await page.mouse.click(corner.x, corner.y)
      await page.waitForSelector('.lightbox', { state: 'detached' })
      await shows(page, 1, 2)
      assert.equal(await page.evaluate(() => scrollY), reading, `${label}: the page is where it was`)
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('alt')), 'Upright again', `${label}: the photo looked at last has the focus`)
      step(`${label}: a gallery's photo opened at "1 of 3", stepped to the last, and a tap on the dark around it closed it with the gallery there and the page where it was`)

      // A swipe down closes it (touch, in Chromium, where touches can be sent).
      if (engine === 'chromium' && touch) {
        await lone.scrollIntoViewIfNeeded()
        await lone.tap()
        await page.waitForSelector('.lightbox')
        const cdp = await ctx.newCDPSession(page)
        const x = Math.round(device.viewport.width / 2)
        let y = Math.round(device.viewport.height / 2)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        for (let i = 0; i < 8; i++) {
          y += 25
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await page.waitForSelector('.lightbox', { state: 'detached' })
        await cdp.detach()
        step(`${label}: a swipe down closed the large view`)
      }
      await ctx.close()

      // A post with no photos loads neither script.
      if (size === 'phone') {
        const plain = await browser.newContext(device)
        const p = await plain.newPage()
        watch(p, `${label} plain`)
        const asked = []
        p.on('request', (r) => asked.push(r.url()))
        await p.goto(`${BASE}/blog/${noMedia}`, { waitUntil: 'networkidle' })
        assert.ok(!asked.some((u) => /galleryView|lightbox/.test(u)), `${label}: ${noMedia} loaded ${asked.filter((u) => /galleryView|lightbox/.test(u))}`)
        await plain.close()
        step(`${label}: ${noMedia}, a post with no photos, loaded neither the gallery's script nor the large view's`)
      }

      // -------------------------------------------------------------------
      // The editor

      const ectx = await browser.newContext(device)
      await ectx.addCookies([COOKIE])
      const ed = await ectx.newPage()
      watch(ed, `${label} editor`)
      await ed.goto(`${BASE}/admin/edit/${POST.id}`)
      await ed.waitForSelector('.editor .cm-content[contenteditable="true"]')
      await ed.waitForLoadState('networkidle')
      await noDevtools(ed)

      // The cursor at the start, the editor not focused; then the body
      // scrolled to the lone photo's thumbnail, which is tapped.
      await ed.evaluate(`(() => { const v = ${view()}; v.dispatch({ selection: { anchor: 0 } }); v.contentDOM.blur() })()`)
      const thumb = ed.locator('.cm-image__thumb').first()
      await thumb.scrollIntoViewIfNeeded()
      await ed.waitForTimeout(200)
      // Where the body scrolls: the nearest box over the thumbnail that does.
      const scrollerOf = () =>
        ed.evaluate(() => {
          let s = document.querySelector('.cm-image__thumb')
          while (s && !(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement
          return s ? Math.round(s.scrollTop) : -1
        })
      // Scrolled so the thumbnail is near the top and the cursor's line (the
      // first) out of sight, as far as the body can scroll; with a little
      // text added at the end, so it always can.
      await ed.evaluate(`(() => { const v = ${view()}; v.dispatch({ changes: { from: v.state.doc.length, insert: '\\n\\n' + 'More words to scroll by.\\n\\n'.repeat(40) } }); v.dispatch({ selection: { anchor: 0 } }); v.contentDOM.blur() })()`)
      // (Twice: CodeMirror may redraw what it shows after the first.)
      for (let i = 0; i < 3; i++) {
        await ed.evaluate(() => {
          const thumb = document.querySelector('.cm-image__thumb')
          let s = thumb
          while (s && !(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement
          if (s) s.scrollTop += thumb.getBoundingClientRect().top - s.getBoundingClientRect().top - 40
        })
        await ed.waitForTimeout(300)
      }
      const was = await scrollerOf()
      assert.ok(was > 0, `${label}: the body is scrolled before the tap (${was})`)
      // At the thumbnail's place on the screen: a locator's own tap or click
      // would scroll it into view first.
      const at = await thumb.evaluate((el) => {
        const r = el.getBoundingClientRect()
        let s = el
        while (s && !(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement
        const box = s ? s.getBoundingClientRect() : { top: 0, bottom: innerHeight }
        const view = { top: Math.max(0, box.top, r.top), bottom: Math.min(innerHeight, box.bottom, r.bottom) }
        return { x: Math.round(r.left + r.width / 2), y: Math.round((view.top + view.bottom) / 2), seen: view.bottom - view.top }
      })
      assert.ok(at.seen > 40, `${label}: the thumbnail is on screen (${at.seen}px of it)`)
      if (touch) await ed.touchscreen.tap(at.x, at.y)
      else await ed.mouse.click(at.x, at.y)
      await ed.waitForSelector('.lightbox')
      await ed.waitForFunction(() => {
        const img = document.querySelector('.lightbox__slide[aria-hidden="false"] img')
        return img && img.complete && img.naturalWidth > 0
      })
      const state = await ed.evaluate(`(() => { const v = ${view()}; return { focused: v.hasFocus, inBody: !!document.activeElement?.closest('.cm-content'), head: v.state.selection.main.head, count: document.querySelector('.lightbox__count').textContent, caption: document.querySelector('.lightbox__slide[aria-hidden="false"] .lightbox__caption')?.textContent } })()`)
      assert.equal(state.focused, false, `${label}: the editor is not focused`)
      assert.equal(state.inBody, false)
      assert.equal(state.head, 0, `${label}: the cursor did not move`)
      assert.equal(await scrollerOf(), was, `${label}: the body did not scroll`)
      assert.equal(state.caption, 'The board on the shelf')
      assert.equal(state.count, '1 of 7', `${label}: the post's media in order, the clip among them`)
      if (size === 'phone' && engine === 'chromium') await ed.screenshot({ path: join(out, 'gallery-large-view-editor.png') })
      // The clip plays there.
      await ed.keyboard.press('ArrowRight')
      await ed.keyboard.press('ArrowRight')
      await ed.waitForFunction(() => document.querySelector('.lightbox__count').textContent === '3 of 7')
      assert.equal(await ed.locator('.lightbox__slide[aria-hidden="false"] video').count(), 1, 'the clip is a player there')
      await ed.keyboard.press('Escape')
      await ed.waitForSelector('.lightbox', { state: 'detached' })
      const closed = await ed.evaluate(`(() => { const v = ${view()}; return { focused: v.hasFocus, head: v.state.selection.main.head } })()`)
      assert.equal(closed.head, 0)
      if (touch) assert.equal(closed.focused, false, `${label}: closing it does not bring the keyboard up`)
      assert.equal(await scrollerOf(), was, `${label}: still not scrolled`)
      step(`${label}: a ${touch ? 'tap' : 'click'} on a thumbnail opened it large ("1 of 7", the clip a player at 3), the editor not focused, the cursor at 0 and the body at ${was}px both before and after`)

      // The preview beside it does what the page does.
      if (size === 'desktop') {
        const strip = ed.locator('.editor__preview .gallery').first()
        await strip.scrollIntoViewIfNeeded()
        await strip.locator('.gallery__next').click()
        await shows(ed, 0, 1)
        await strip.locator('.gallery__next').click()
        await shows(ed, 0, 2)
        await strip.locator('img').nth(1).click()
        await ed.waitForFunction(() => document.querySelector('.lightbox__count')?.textContent === '2 of 2')
        await ed.keyboard.press('Escape')
        await ed.waitForSelector('.lightbox', { state: 'detached' })
        step(`${label}: the preview's gallery stepped by its arrows, and its photo opened large and closed`)
      }

      // The tray.
      const mediaButton = touch && device.viewport.width < 1000 ? ed.locator('.editor__media-btn') : ed.locator('.editor__upload')
      await mediaButton.click()
      await ed.waitForSelector(device.viewport.width < 1000 ? '.tray--sheet' : '.tray:not(.tray--sheet)')
      await ed.waitForFunction(() => document.querySelectorAll('.tray__item').length === 9)
      await ed.waitForFunction(() => [...document.querySelectorAll('.tray__item img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 30000 })
      const tiles = await ed.evaluate(() => [...document.querySelectorAll('.tray__item')].map((t) => ({ used: !!t.querySelector('.tray__used'), label: t.querySelector('.tray__pick').getAttribute('aria-label') })))
      assert.equal(tiles.filter((t) => t.used).length, 7, `${label}: seven used, two not: ${JSON.stringify(tiles)}`)
      assert.ok(tiles[0].label.includes('taken'), 'the time taken is said')
      if (size === 'phone' && engine === 'chromium') await ed.screenshot({ path: join(out, 'gallery-tray-sheet.png') })
      if (size === 'desktop' && engine === 'chromium') await ed.screenshot({ path: join(out, 'gallery-tray-desktop.png') })
      // A tap on an unused one puts it at the cursor.
      const unused = tiles.findIndex((t) => !t.used)
      if (touch) await ed.locator('.tray__pick').nth(unused).tap()
      else await ed.locator('.tray__pick').nth(unused).click()
      await ed.waitForSelector('.tray', { state: 'detached' })
      let text = await bodyText(ed)
      const insertedOne = [paths.spare1, paths.spare2].find((p) => text.includes(`![](${p})`))
      assert.ok(insertedOne, `${label}: the tapped one went in as an image line`)
      assert.ok(text.startsWith(`A short post about a board, written from phone photos.\n\n![](${insertedOne})`), `${label}: after the cursor's line: ${text.slice(0, 160)}`)
      if (touch) assert.equal(await ed.evaluate(`${view()}.hasFocus`), false, `${label}: inserting does not bring the keyboard up`)
      // Select two, as a gallery.
      await mediaButton.click()
      await ed.waitForFunction(() => document.querySelectorAll('.tray__item').length === 9)
      await ed.locator('.tray__select').click()
      await ed.locator('.tray__pick').nth(8).click()
      await ed.locator('.tray__pick').nth(7).click()
      await ed.locator('.tray__foot button', { hasText: 'Insert gallery' }).click()
      await ed.waitForSelector('.tray', { state: 'detached' })
      text = await bodyText(ed)
      const galleries = text.match(/```gallery\n[\s\S]*?\n```/g)
      assert.equal(galleries.length, 3, `${label}: a third gallery`)
      assert.equal(galleries.find((g) => !CONTENT.includes(g)).split('\n').length, 4, 'with the two picked')
      await ed.waitForFunction(() => document.querySelectorAll('.gcard').length >= 1)
      step(`${label}: the Image button opened the tray${device.viewport.width < 1000 ? ' as a sheet' : ''}: nine tiles, seven marked as in the post; a tap put one at the cursor, Select put two in as a gallery, which drew as a card`)

      // The gallery card: one height; move later, then undo.
      // CodeMirror draws what is near the screen; the first gallery is
      // brought there.
      await ed.evaluate(`(() => { const v = ${view()}; const at = v.state.doc.toString().indexOf('![The rows in clamps]'); v.dispatch({ effects: v.constructor.scrollIntoView(at, { y: 'center' }) }) })()`)
      const card = ed.locator('.gcard', { has: ed.locator('.gcard__thumb[aria-label="The rows in clamps"]') })
      await card.waitFor()
      await card.scrollIntoViewIfNeeded()
      const heights = await ed.evaluate(() => [...document.querySelectorAll('.cm-gallery-card')].map((c) => Math.round(c.getBoundingClientRect().height)))
      assert.ok(heights.every((h) => h === 212), `${label}: every gallery card is 212px: ${heights}`)
      const order = () => bodyText(ed).then((t) => [...t.split('```gallery')[2].split('```')[0].matchAll(/!\[([^\]]*)\]/g)].map((m) => m[1]))
      assert.deepEqual(await order(), ['The rows in clamps', 'Gluing up, on video', 'The wheels set in'])
      if (touch) await card.locator('.gcard__thumb').first().tap()
      else await card.locator('.gcard__thumb').first().click()
      if (size === 'desktop') {
        // A mouse drags the first past the third.
        const a = await card.locator('.gcard__thumb').nth(0).boundingBox()
        const c = await card.locator('.gcard__thumb').nth(2).boundingBox()
        await ed.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
        await ed.mouse.down()
        await ed.mouse.move(a.x + a.width, a.y + a.height / 2, { steps: 3 })
        await ed.mouse.move(c.x + c.width - 4, c.y + c.height / 2, { steps: 6 })
        await ed.mouse.up()
        assert.deepEqual(await order(), ['Gluing up, on video', 'The wheels set in', 'The rows in clamps'], `${label}: dragged to the end`)
      } else {
        await card.getByRole('button', { name: 'Move later' }).tap()
        assert.deepEqual(await order(), ['Gluing up, on video', 'The rows in clamps', 'The wheels set in'], `${label}: moved later`)
      }
      if (size === 'phone' && engine === 'chromium') await ed.screenshot({ path: join(out, 'gallery-card.png') })
      if (size === 'desktop' && engine === 'chromium') await ed.screenshot({ path: join(out, 'gallery-card-desktop.png') })
      await card.getByRole('button', { name: 'Move earlier' }).focus()
      await ed.keyboard.press('Meta+z')
      assert.deepEqual(await order(), ['The rows in clamps', 'Gluing up, on video', 'The wheels set in'], `${label}: undo put it back`)
      // A caption edited in the card is the line's alt text.
      await card.locator('.gcard__caption').fill('The rows, clamped [tight]')
      assert.match(await bodyText(ed), /!\[The rows, clamped \\\[tight\\\]\]\(/)
      await card.locator('.gcard__caption').press('Meta+z')
      step(`${label}: the gallery cards are 212px each; ${size === 'desktop' ? 'a mouse drag' : 'Move later'} reordered the gallery, undo restored it, and a caption edit wrote the line's alt text`)

      // The long post's phone checks still hold here: nothing wider than
      // the window, the page itself not scrolled.
      if (device.viewport.width < 1000) {
        const wide = await ed.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: innerWidth, scroll: scrollY }))
        assert.ok(wide.doc <= wide.win, `${label}: nothing wider than the window (${wide.doc} > ${wide.win})`)
        assert.equal(wide.scroll, 0, `${label}: the page itself did not scroll`)
      }
      await ectx.close()
    }
    await browser.close()
    browsers.pop()
  }

  // What the errors list holds is the run's failure. WebKit's own player
  // controls fail to load their icons in Playwright's build.
  const real = errors.filter((e) => !/Button failed to load, iconName/.test(e))
  if (real.length) {
    process.exitCode = 1
    console.log(`\nbrowser errors:\n${real.join('\n')}`)
  } else console.log(`\nno browser errors; screenshots in ${out}`)
} catch (error) {
  if (error?.message === 'held, and stopped') console.log('stopped; cleaning up')
  else {
    process.exitCode = 1
    console.error(error)
    if (errors.length) console.error(`\nbrowser errors:\n${errors.join('\n')}`)
    if (current) await current.screenshot({ path: join(out, 'gallery-check-failed.png') }).catch(() => {})
    console.error(`\nthe dev server said:\n${said.slice(-3000)}`)
  }
} finally {
  for (const b of browsers) await b.close().catch(() => {})
  await database.query('DELETE FROM blog_posts WHERE id = $1', [POST.id]).catch((e) => console.error(`left behind: post ${POST.id} (${e.message})`))
  await database.query('DELETE FROM blog_posts WHERE id = $1', [AHEAD.id]).catch((e) => console.error(`left behind: post ${AHEAD.id} (${e.message})`))
  await database.query('DELETE FROM media WHERE created_at >= $1::timestamp', [started]).catch((e) => console.error(`left behind: media rows (${e.message})`))
  await database.query('DELETE FROM sessions WHERE user_id = $1', [CHECKER.id]).catch(() => {})
  await database.query('DELETE FROM users WHERE id = $1', [CHECKER.id]).catch((e) => console.error(`left behind: user ${CHECKER.email} (${e.message})`))
  await database.end().catch(() => {})
  server.kill('SIGTERM')
  rmSync(work, { recursive: true, force: true })
  rmSync(assets, { recursive: true, force: true })
}
