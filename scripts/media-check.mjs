#!/usr/bin/env node
// Responsive images and video in a real browser (BRIEF.md, Responsive images
// and video):
//
//   nice -n 10 node scripts/media-check.mjs
//
// Starts a dev server of its own on a free port, over the local database
// (DATABASE_URL in .env, localhost only) and a scratch ASSETS_DIR (no
// bucket, no fallback), seeded with the images under MEDIA_FROM (default
// .media) so an old post shows what it has. It makes, in a scratch folder,
// three phone-sized photos carrying GPS, a HEIC (with sips, so macOS only)
// and a four-second MOV in HDR (HEVC, HLG) with a location, and signs a
// throwaway user in through /login. In the editor it uploads all five
// through the Upload control, sees the video drawn as processing and then
// with its poster, and checks the thumbnails are small copies. It publishes
// the post and reads it on a phone (390 by 844 at 3x) and a desktop (1280
// by 860 at 2x) in Chromium: which size of each image the browser chose,
// that every one loaded, that nothing moved as they did (the layout-shift
// score), and that the video plays and seeks. WebKit (Safari's engine)
// plays and seeks it too. Last it reads an old post, diy-website-analytics,
// with its images probed for their size: the local database's copy of
// posts predates their move to /media/, so the check publishes a
// throwaway copy with its addresses as production has them (the old CDN
// is blocked in the browser, never fetched). Then it deletes both posts,
// the media rows made in the run and the user, stops the server, and
// removes the scratch folders.
//
// Screenshots go to SHOTS_DIR (default shots/, gitignored), media-*.png.
// The browsers are Playwright's headless shell and WebKit (never Google
// Chrome.app; see AGENTS.md), one at a time, closed however the run ends.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import bcrypt from 'bcryptjs'
import { config } from 'dotenv'
import pg from 'pg'
import { chromium, webkit } from 'playwright-core'
import sharp from 'sharp'
import ffmpeg from 'ffmpeg-static'

const root = new URL('..', import.meta.url).pathname
config({ path: join(root, '.env'), quiet: true })
const out = resolve(root, process.env.SHOTS_DIR || 'shots')
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
const DESKTOP = { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 }
const OLD_POST = 'diy-website-analytics'

const DATABASE = new URL(process.env.DATABASE_URL ?? 'postgresql://schierco:schierco@localhost:5439/schierco')
assert.ok(['localhost', '127.0.0.1'].includes(DATABASE.hostname), `the check uses the local database only, not ${DATABASE.hostname}`)
const CHECKER = { id: `usr_media${Date.now().toString(36)}`.slice(0, 25), email: `media-check-${Date.now()}@example.invalid`, password: `check-${Math.random().toString(36).slice(2)}` }

const step = (text) => console.log(`- ${text}`)

function headlessShell() {
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const newest = (prefix) =>
    readdirSync(cache)
      .filter((d) => d.startsWith(prefix))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))[0]
  const shell = process.env.PLAYWRIGHT_HEADLESS_SHELL ?? (() => {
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
// The files, made here

const work = mkdtempSync(join(tmpdir(), 'sc-media-check-'))
const assets = mkdtempSync(join(tmpdir(), 'sc-media-check-assets-'))
const from = resolve(root, process.env.MEDIA_FROM || '.media')
if (existsSync(join(from, 'images'))) {
  cpSync(join(from, 'images'), join(assets, 'images'), { recursive: true })
  if (existsSync(join(from, '.meta'))) cpSync(join(from, '.meta'), join(assets, '.meta'), { recursive: true })
}

/// A photo as a phone takes it: [width] × [height] of a noisy gradient,
/// JPEG, with the camera's make and a GPS position.
async function photo(name, width, height, hue) {
  const raw = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const n = (Math.random() - 0.5) * 30
      raw.set([((x / width) * 200 + hue + n) % 256, (y / height) * 200 + n, 140 + n], (y * width + x) * 3)
    }
  const file = join(work, name)
  await sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 88 })
    .withExif({ IFD0: { Make: 'TestPhone', Model: 'Check 15' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 46/1 2999/100', GPSLongitudeRef: 'W', GPSLongitude: '122/1 25/1 999/100' } })
    .toFile(file)
  return file
}

const files = [await photo('IMG_1001.jpg', 4032, 3024, 0), await photo('IMG_1002.jpg', 4032, 3024, 80), await photo('IMG_1003.jpg', 3024, 4032, 160)]
const heicSource = await photo('heic-source.jpg', 4032, 3024, 220)
const heic = join(work, 'IMG_1004.HEIC')
execFileSync('sips', ['-s', 'format', 'heic', heicSource, '--out', heic], { stdio: 'ignore' })
files.push(heic)
const mov = join(work, 'IMG_1005.MOV')
execFileSync(ffmpeg, [
  ...['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4'],
  ...['-vf', 'format=yuv420p10le', '-c:v', 'libx265', '-tag:v', 'hvc1', '-x265-params', 'log-level=error', '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc'],
  ...['-c:a', 'aac', '-metadata', 'com.apple.quicktime.location.ISO6709=+37.7749-122.4194/', '-movflags', 'use_metadata_tags', '-f', 'mov', '-y', mov],
])
files.push(mov)
step(`made three 12-megapixel photos with GPS, a HEIC and a four-second HDR MOV in ${work}`)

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
await database.query('INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)', [CHECKER.id, CHECKER.email, 'Media check', await bcrypt.hash(CHECKER.password, 10)])
const browsers = []
const errors = []
let created = null
let oldCopy = null
let current = null

/// Each image in the article: the file the browser chose, its width there,
/// and whether it loaded.
const chosen = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('article.blog-post img')].map((img) => ({
      alt: img.alt,
      src: img.currentSrc.replace(location.origin, ''),
      natural: img.naturalWidth,
      shown: Math.round(img.getBoundingClientRect().width),
      complete: img.complete && img.naturalWidth > 0,
    })),
  )

/// Counts every layout shift from the start of the page.
const SHIFTS = () => {
  window.__shift = 0
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__shift += entry.value
  }).observe({ type: 'layout-shift', buffered: true })
}

/// Scrolls through the page a screen at a time, so lazy images load, then
/// back to the top, and waits for every image to be done.
async function scrollThrough(page) {
  const height = await page.evaluate(() => document.documentElement.scrollHeight)
  const screen = page.viewportSize().height
  for (let y = 0; y < height; y += screen / 2) {
    await page.evaluate((y) => window.scrollTo(0, y), y)
    await page.waitForTimeout(150)
  }
  await page.waitForFunction(() => [...document.querySelectorAll('article.blog-post img')].every((img) => img.complete), null, { timeout: 120000 })
  await page.evaluate(() => window.scrollTo(0, 0))
}

/// Plays the post's video muted for a moment and seeks into it: its state
/// after, or what went wrong within 30 seconds.
const playAndSeek = (page) =>
  page.evaluate(() => Promise.race([new Promise((r) => setTimeout(() => r({ error: 'nothing within 30 seconds' }), 30000)), (async () => {
    const video = document.querySelector('article.blog-post video')
    if (!video) return { error: 'no video' }
    const type = video.canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"')
    video.muted = true
    try {
      await video.play()
    } catch (error) {
      return { type, error: String(error) }
    }
    await new Promise((r) => setTimeout(r, 800))
    const played = video.currentTime
    video.pause()
    await new Promise((resolve, reject) => {
      video.addEventListener('seeked', resolve, { once: true })
      video.addEventListener('error', () => reject(new Error('video error')), { once: true })
      video.currentTime = 3
    })
    return { type, played, seekedTo: video.currentTime, duration: video.duration, readyState: video.readyState, width: video.videoWidth, height: video.videoHeight, poster: video.getAttribute('poster') }
  })()]))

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

  const { shell, safari } = headlessShell()
  const browser = await chromium.launch({ executablePath: shell, headless: true })
  browsers.push(browser)
  const watch = (page, label) => {
    current = page
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`))
    page.on('console', (m) => m.type() === 'error' && errors.push(`${label} console: ${m.text()}`))
    page.on('dialog', (d) => d.accept())
  }

  // Signed in, a new post with the five files uploaded through the editor.
  const admin = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await admin.newPage()
  watch(page, 'editor')
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' })
  await page.fill('#i-email', CHECKER.email)
  await page.fill('#i-password', CHECKER.password)
  await page.getByRole('button', { name: 'Login' }).click()
  await page.waitForURL('**/admin')
  await page.goto(`${BASE}/admin/new`)
  await page.waitForSelector('.editor .cm-content[contenteditable="true"]')
  await page.waitForLoadState('networkidle')
  const title = `Media Check ${Date.now()}`
  await page.fill('#i-title', title)
  await page.locator('.editor .cm-content').click()
  await page.keyboard.type('Photos from the phone, and a clip.\n\n')
  // Uploaded through the media tray (the Image button), which keeps them;
  // then each put in the text from it, in the order they went up.
  await page.locator('.editor__upload').click()
  await page.locator('.tray__upload input[type=file]').setInputFiles(files)
  await page.waitForFunction((n) => document.querySelectorAll('.tray__item:not(.tray__item--uploading)').length === n && !document.querySelector('.tray__item--uploading'), files.length, { timeout: 180000 })
  for (let i = 0; i < files.length; i++) {
    if (i > 0) await page.locator('.editor__upload').click()
    await page.waitForFunction((n) => document.querySelectorAll('.tray__item').length === n, files.length)
    await page.locator('.tray__item:not(:has(.tray__used)) .tray__pick').first().click()
    await page.locator('.tray').waitFor({ state: 'detached' })
  }
  const bodyText = () => page.evaluate(() => document.querySelector('.editor .cm-content').cmTile.root.view.state.doc.toString())
  await page.waitForFunction(() => (document.querySelector('.editor .cm-content').cmTile.root.view.state.doc.toString().match(/!\[/g) ?? []).length === 5, null, { timeout: 180000 })
  const body = await bodyText()
  const urls = [...body.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1])
  assert.equal(urls.length, 5)
  assert.match(urls[3], /^\/media\/images\/a\/\d+(-\d+)?\.jpg$/, 'the HEIC became a JPEG')
  assert.match(urls[4], /^\/media\/video\/\d+-[0-9a-f]{8}\.mp4$/)
  step(`uploaded through the editor: ${urls.join(', ')}`)

  // The video is processing, then shows its poster.
  await page.locator('.cm-image__thumb--pending', { hasText: 'Processing' }).waitFor({ timeout: 30000 }).catch(() => {})
  await page.locator('.cm-image__thumb--video img').waitFor({ timeout: 240000 })
  // The preview draws the player in place of the processing line.
  await page.locator('article.blog-post video').waitFor({ timeout: 30000 })
  assert.equal(await page.locator('article.blog-post .video-pending').count(), 0)
  step('the video showed as processing, then its poster in the body and its player in the preview')
  await page.waitForFunction(() => [...document.querySelectorAll('.cm-image__thumb img')].every((img) => img.complete && img.naturalWidth > 0), null, { timeout: 60000 })
  const thumbs = await page.evaluate(() =>
    [...document.querySelectorAll('.cm-image')].map((el) => ({
      src: el.querySelector('img')?.getAttribute('src'),
      natural: el.querySelector('img')?.naturalWidth,
      size: el.querySelector('.cm-image__size')?.textContent,
    })),
  )
  for (const t of thumbs) {
    assert.match(t.src, /^\/media\/variants\/.+\/320\.webp$/, `a small copy: ${t.src}`)
    assert.ok(t.natural <= 320, `${t.src} is ${t.natural} wide`)
  }
  assert.deepEqual(
    thumbs.map((t) => t.size),
    ['4000 × 3000', '4000 × 3000', '3000 × 4000', '4000 × 3000', '1920 × 1080 · 0:04'],
  )
  step(`the editor's thumbnails are 320-wide WebP copies with each file's real size: ${thumbs.map((t) => t.size).join('; ')}`)
  await page.locator('.cm-image').first().scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(out, 'media-editor-thumbnails.png') })
  await page.locator('.cm-image').last().scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(out, 'media-editor-video.png') })

  // Stored: no GPS in what was kept.
  for (const url of urls.slice(0, 4)) {
    const meta = await sharp(join(assets, ...url.slice('/media/'.length).split('/'))).metadata()
    assert.equal(meta.exif, undefined, `${url} kept no EXIF`)
  }
  step('the four photos were stored with no EXIF (no GPS, no camera)')

  await page.keyboard.press('Meta+s')
  await page.waitForURL('**/admin/edit/**')
  created = page.url().split('/').pop()
  await page.locator('.editor__actions').getByRole('button', { name: 'Publish' }).click()
  await page.getByText('Published and dated now').waitFor()
  const { rows } = await database.query('SELECT slug FROM blog_posts WHERE id = $1', [created])
  const slug = rows[0].slug
  step(`published as /blog/${slug}`)
  await admin.close()

  // Readers: a phone and a desktop.
  const seen = {}
  for (const [name, device] of [
    ['phone', PHONE],
    ['desktop', DESKTOP],
  ]) {
    const ctx = await browser.newContext(device)
    await ctx.addInitScript(SHIFTS)
    const reader = await ctx.newPage()
    watch(reader, name)
    assert.equal((await reader.goto(`${BASE}/blog/${slug}`)).status(), 200)
    await reader.waitForLoadState('networkidle')
    // Before the lazy ones load, each image already holds its space.
    const boxes = await reader.evaluate(() => [...document.querySelectorAll('article.blog-post img, article.blog-post video')].map((el) => Math.round(el.getBoundingClientRect().height)))
    assert.ok(boxes.every((h) => h > 50), `every image and the video hold their height before loading: ${boxes}`)
    await scrollThrough(reader)
    const images = await chosen(reader)
    assert.equal(images.length, 4)
    for (const img of images) {
      assert.ok(img.complete, `${img.src} loaded`)
      assert.match(img.src, /^\/media\/variants\/images\/a\/.+\/\d+\.webp$/, `a WebP variant: ${img.src}`)
    }
    const shift = await reader.evaluate(() => window.__shift)
    assert.ok(shift < 0.01, `${name}: layout shift ${shift}`)
    const video = await playAndSeek(reader)
    seen[name] = { images, shift, video }
    step(`${name}: chose ${images.map((i) => `${i.src.split('/').pop()} (${i.natural}px for ${i.shown}px)`).join(', ')}; layout shift ${shift.toFixed(4)}; video ${JSON.stringify(video)}`)
    await reader.screenshot({ path: join(out, `media-post-${name}.png`) })
    await reader.evaluate(() => document.querySelector('article.blog-post video').scrollIntoView({ block: 'center' }))
    await reader.screenshot({ path: join(out, `media-post-${name}-video.png`) })
    await ctx.close()
  }
  const widths = (name) => seen[name].images.map((i) => Number(i.src.match(/\/(\d+)\.webp$/)[1]))
  widths('phone').forEach((w, i) => assert.ok(w < widths('desktop')[i], `the phone chose a smaller copy (${w}) than the desktop (${widths('desktop')[i]})`))
  step(`the phone loaded smaller copies (${widths('phone').join(', ')}) than the desktop (${widths('desktop').join(', ')})`)
  for (const name of ['phone', 'desktop']) {
    const v = seen[name].video
    if (v.type === '') step(`${name}: this Chromium build plays no H.264 (canPlayType is empty); WebKit below is the playback check`)
    else {
      assert.ok(!v.error, `${name}: ${v.error}`)
      assert.ok(v.played > 0, `${name}: it played`)
      assert.ok(Math.abs(v.seekedTo - 3) < 0.2, `${name}: it seeked to ${v.seekedTo}`)
      assert.deepEqual([v.width, v.height], [1920, 1080])
    }
  }

  // Safari's engine plays and seeks it, which needs range requests.
  const safariBrowser = await webkit.launch({ executablePath: safari, headless: true })
  browsers.push(safariBrowser)
  const sctx = await safariBrowser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true })
  const spage = await sctx.newPage()
  watch(spage, 'webkit')
  await spage.goto(`${BASE}/blog/${slug}`, { waitUntil: 'load' })
  const played = await playAndSeek(spage)
  assert.ok(!played.error, `webkit: ${played.error}`)
  assert.ok(played.played > 0, 'webkit played it')
  assert.ok(Math.abs(played.seekedTo - 3) < 0.2, `webkit seeked to ${played.seekedTo}`)
  assert.equal(played.width, 1920)
  step(`WebKit plays and seeks the video: ${JSON.stringify(played)}`)
  await spage.evaluate(() => document.querySelector('article.blog-post video').scrollIntoView({ block: 'center' }))
  await spage.screenshot({ path: join(out, 'media-post-webkit-video.png') })
  await sctx.close()

  // An old post, its images probed for their size on the first visit: a
  // copy with its addresses as production has them since the move off the
  // Space (scripts/migrate-assets.mjs).
  const original = (await database.query('SELECT title, content FROM blog_posts WHERE slug = $1', [OLD_POST])).rows[0]
  assert.ok(original, `no ${OLD_POST} in the local database`)
  oldCopy = { id: `pst_mc${Date.now().toString(36)}`.slice(0, 16), slug: `media-check-old-${Date.now()}` }
  const content = original.content.replaceAll('https://schierco.nyc3.cdn.digitaloceanspaces.com/', '/media/').replaceAll('https://schierco.nyc3.digitaloceanspaces.com/', '/media/')
  await database.query("INSERT INTO blog_posts (id, slug, title, content, image, published) VALUES ($1, $2, $3, $4, '', true)", [oldCopy.id, oldCopy.slug, original.title, content])
  const octx = await browser.newContext(DESKTOP)
  await octx.route(/digitaloceanspaces\.com/, (route) => route.abort())
  await octx.addInitScript(SHIFTS)
  const old = await octx.newPage()
  watch(old, 'old post')
  assert.equal((await old.goto(`${BASE}/blog/${oldCopy.slug}`)).status(), 200)
  await old.waitForLoadState('networkidle')
  // The first visit probes; the second has every size.
  await old.reload({ waitUntil: 'networkidle' })
  await scrollThrough(old)
  const oldImages = await chosen(old)
  const local = oldImages.filter((i) => i.src.startsWith('/media/'))
  assert.ok(local.length >= 5, `the old post has its images: ${JSON.stringify(oldImages)}`)
  assert.ok(local.every((i) => i.complete && i.src.startsWith('/media/variants/')), JSON.stringify(local))
  const oldShift = await old.evaluate(() => window.__shift)
  assert.ok(oldShift < 0.01, `old post: layout shift ${oldShift}`)
  step(`the old post ${OLD_POST} renders, its ${local.length} images as variants (${local.map((i) => i.src.split('/').slice(-2).join('/')).join(', ')}), layout shift ${oldShift.toFixed(4)}`)
  await old.screenshot({ path: join(out, 'media-old-post.png'), fullPage: false })
  await octx.close()

  // What the errors list holds is the run's failure.
  // WebKit's own player controls fail to load their icons in Playwright's
  // build; that is the browser's, not the page's.
  const real = errors.filter((e) => !/Failed to load resource: the server responded with a status of 404|Button failed to load, iconName/.test(e))
  if (real.length) {
    process.exitCode = 1
    console.log(`\nbrowser errors:\n${real.join('\n')}`)
  } else console.log(`\nno browser errors; screenshots in ${out}`)
  writeFileSync(join(out, 'media-check.json'), JSON.stringify(seen, null, 2))
} catch (error) {
  process.exitCode = 1
  console.error(error)
  if (errors.length) console.error(`\nbrowser errors:\n${errors.join('\n')}`)
  if (current) await current.screenshot({ path: join(out, 'media-check-failed.png') }).catch(() => {})
  console.error(`\nthe dev server said:\n${said.slice(-3000)}`)
} finally {
  for (const b of browsers) await b.close().catch(() => {})
  if (oldCopy) await database.query('DELETE FROM blog_posts WHERE id = $1', [oldCopy.id]).catch((e) => console.error(`left behind: post ${oldCopy.id} (${e.message})`))
  if (created) await database.query('DELETE FROM blog_posts WHERE id = $1', [created]).catch((e) => console.error(`left behind: post ${created} (${e.message})`))
  await database.query('DELETE FROM media WHERE created_at >= $1::timestamp', [started]).catch((e) => console.error(`left behind: media rows (${e.message})`))
  await database.query('DELETE FROM sessions WHERE user_id = $1', [CHECKER.id]).catch(() => {})
  await database.query('DELETE FROM users WHERE id = $1', [CHECKER.id]).catch((e) => console.error(`left behind: user ${CHECKER.email} (${e.message})`))
  await database.end().catch(() => {})
  server.kill('SIGTERM')
  rmSync(work, { recursive: true, force: true })
  rmSync(assets, { recursive: true, force: true })
}
