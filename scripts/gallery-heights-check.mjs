#!/usr/bin/env node
// Whether a gallery's photos are all one height, in a real browser (BRIEF.md,
// Peek galleries):
//
//   nice -n 10 node scripts/gallery-heights-check.mjs
//   nice -n 10 node scripts/gallery-heights-check.mjs "webkit phone, app"
//
// All of it takes six minutes; with words, only the runs named with them.
// Makes a scratch database, a scratch ASSETS_DIR of drawn pictures and a dev
// server over them on a free port. In Chromium and WebKit, on a phone and a
// desktop, over galleries that mix landscape, portrait and square photos in
// either order, one of portraits alone, one with a panorama and a phone's
// screen, and one of photos hosted elsewhere, with long, short and no
// captions; on a post's page, a project's, the editor's preview and the page
// the app's reader and preview make (its own script over photos the site has
// never seen):
// - every photo is the height its gallery should have, top and bottom level,
//   its own shape, whole (a panorama alone loses its ends), with one small
//   gap between each and the next, and its caption right under it, no wider;
// - some of the next photo shows, and nothing is wider than the page;
// - the arrows, the arrow keys and a swipe (Chromium's touch gesture, a wheel
//   on a desktop; the strip scrolled part way in WebKit's phone) reach every
//   photo, each stopping at its start, and the last at the strip's end;
// - each photo opens itself, whole, in the large view, and closing that comes
//   back to the same place with the gallery at it.
//
// Screenshots go to SHOTS_DIR (default shots/, gitignored),
// gallery-heights-*.png. The server, the browsers, the database and the files
// are removed however the run ends.

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, webkit } from 'playwright-core'
import sharp from 'sharp'
import { renderMarkdown } from '../src/server/markdown.ts'
import { devServer, root, scratch, signedIn } from '../test/help.ts'
import { APP_PAGE } from './app-page.mjs'

const out = resolve(root, process.env.SHOTS_DIR || 'shots')
const WINDOWS = {
  phone: { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
}

const cache = join(homedir(), 'Library/Caches/ms-playwright')
const newest = (prefix) =>
  join(
    cache,
    readdirSync(cache)
      .filter((d) => d.startsWith(prefix))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))[0] ?? assert.fail(`no ${prefix} in ${cache}`),
  )
const ENGINES = {
  chromium: () => {
    const dir = process.env.PLAYWRIGHT_HEADLESS_SHELL ? '' : newest('chromium_headless_shell-')
    return chromium.launch({ executablePath: process.env.PLAYWRIGHT_HEADLESS_SHELL ?? join(dir, readdirSync(dir).find((d) => d.startsWith('chrome-headless-shell-')), 'chrome-headless-shell') })
  },
  webkit: () => webkit.launch({ executablePath: process.env.PLAYWRIGHT_WEBKIT ?? join(newest('webkit-'), 'pw_run.sh') }),
}

const PHOTOS = {
  landscape: [2400, 1800, '#a9744f'],
  portrait: [1800, 2400, '#5f7f8c'],
  square: [1800, 1800, '#7c8a55'],
  wide: [2400, 1350, '#8c5f78'],
  screen: [1170, 2532, '#56609a'],
  panorama: [4800, 1200, '#9a8246'],
}
const LONG = 'The camper from the inside, before its walls were covered, with the offcuts it was made from leaning by the door and the clamps still on the left side, where the glue took two days to dry'
/// Each gallery's photos and their captions, and the shape its height is
/// made from.
const GALLERIES = [
  { photos: [['landscape', LONG], ['portrait', ''], ['square', 'Square']], of: 4 / 3 },
  { photos: [['portrait', LONG], ['square', ''], ['landscape', 'Landscape']], of: 4 / 3 },
  { photos: [['portrait', 'One'], ['portrait', ''], ['portrait', 'Three']], of: 4 / 3 },
  { photos: [['screen', 'A phone'], ['panorama', 'All of the field'], ['wide', ''], ['portrait', LONG]], of: 2.4 },
]
const COUNT = GALLERIES.flatMap((g) => g.photos).length

/// A picture with a frame, corners and a circle, so a cut or a squeeze shows.
const drawn = ([width, height, color]) => {
  const unit = Math.min(width, height)
  const corner = (x, y) => `<rect x="${x * (width - unit / 6)}" y="${y * (height - unit / 6)}" width="${unit / 6}" height="${unit / 6}" fill="#f3ead8"/>`
  return sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${color}"/>${corner(0, 0)}${corner(1, 0)}${corner(0, 1)}${corner(1, 1)}<circle cx="50%" cy="50%" r="${unit / 4}" fill="none" stroke="#f3ead8" stroke-width="${unit / 40}"/></svg>`,
    ),
  ).jpeg()
}

const assets = mkdtempSync(join(tmpdir(), 'sc-gallery-heights-'))
const kept = (name) => `/media/images/a/${name}.jpg`
const ELSEWHERE = 'https://elsewhere.invalid/'
const elsewhere = (name) => `${ELSEWHERE}${name}.jpg`
const body = (at) => [`![By itself](${at('landscape')})`, 'I love it.', ...GALLERIES.map(({ photos }) => ['```gallery', ...photos.map(([name, caption]) => `![${caption}](${at(name)})`), '```'].join('\n')), 'The end.'].join('\n\n')

const near = (a, b, by = 0.75) => Math.abs(a - b) <= by
const step = (what) => console.log(`ok  ${what}`)

/// Every gallery in [root], as it is drawn.
const MEASURE = (root) =>
  [...document.querySelectorAll(`${root} .gallery`)].map((gallery) => {
    const box = (el) => {
      const { left, top, right, bottom, width, height } = el.getBoundingClientRect()
      return { left, top, right, bottom, width, height }
    }
    const track = gallery.querySelector('.gallery__track')
    const style = getComputedStyle(track)
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
    const peek = getComputedStyle(gallery).getPropertyValue('--peek')
    return {
      room: track.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - parseFloat(peek) * (peek.includes('rem') ? rem : 1),
      right: Math.min(innerWidth, box(track).right),
      start: box(track).left + parseFloat(style.paddingLeft),
      scrolled: track.scrollLeft,
      gap: parseFloat(style.columnGap),
      items: [...track.children].map((item) => {
        const img = item.querySelector('img')
        const caption = item.querySelector('figcaption')
        return { name: img.src.split('/').find((part) => part.endsWith('.jpg')).slice(0, -4), img: box(img), frame: box(item.querySelector('.gallery__frame')), fit: getComputedStyle(img).objectFit, caption: caption && { ...box(caption), text: caption.textContent, over: caption.scrollWidth - caption.clientWidth } }
      }),
    }
  })

/// Checks [galleries] as drawn in a window [height] tall. Returns their
/// heights.
function check(galleries, height, label) {
  assert.equal(galleries.length, GALLERIES.length)
  return galleries.map(({ room, right, start, scrolled, gap, items }, g) => {
    const tall = Math.min(room / GALLERIES[g].of, height * 0.7)
    const what = `${label}, gallery ${g + 1}: ${JSON.stringify(items.map(({ name, img, caption }) => ({ name, img, caption })))}`
    assert.deepEqual(items.map((i) => i.name), GALLERIES[g].photos.map(([name]) => name), what)
    assert.ok(gap > 4 && gap < 14, `small gaps: ${gap}, ${what}`)
    assert.equal(scrolled, 0, `at its start: ${what}`)
    for (const [i, { name, img, frame, fit, caption }] of items.entries()) {
      const shape = PHOTOS[name][0] / PHOTOS[name][1]
      assert.ok(near(img.height, tall), `${name} is ${tall}px tall: ${what}`)
      assert.ok(near(img.top, items[0].img.top) && near(img.bottom, items[0].img.bottom), `${name} is level with the first: ${what}`)
      for (const side of ['left', 'top', 'right', 'bottom']) assert.ok(near(img[side], frame[side]), `nothing around ${name}: ${what}`)
      assert.ok(near(img.width, Math.min(room, tall * shape)), `${name} is as wide as its shape makes it: ${what}`)
      if (name === 'panorama') assert.equal(fit, 'cover', `${name} fills its box: ${what}`)
      else assert.ok(Math.abs(img.width / img.height - shape) < 0.01, `${name} is whole: ${what}`)
      if (items[i + 1]) assert.ok(near(items[i + 1].img.left - img.right, gap), `one gap after ${name}: ${what}`)
      assert.equal(caption?.text ?? '', GALLERIES[g].photos[i][1], what)
      if (caption) {
        const under = caption.top - img.bottom
        assert.ok(under > 4 && under < 20, `${name}'s caption is right under it: ${what}`)
        assert.ok(near(caption.left, img.left) && caption.right <= img.right + 0.75 && caption.over <= 0, `${name}'s caption is at its left edge and within it: ${what}`)
      }
    }
    assert.ok(near(items[0].img.left, start), `the first is at the start: ${what}`)
    assert.ok(right - items[1].img.left > 14, `some of the next one shows: ${what}`)
    return Math.round(tall)
  })
}

/// Which photo the strip [track] is at rest on: the one at its start, or the
/// last at its end, with a slice of the one before it showing. -1 between.
const AT = (track) => {
  if (track.scrollWidth - track.clientWidth - track.scrollLeft < 2) return track.children.length - 1
  const start = track.getBoundingClientRect().left + parseFloat(getComputedStyle(track).paddingLeft)
  return [...track.children].findIndex((item) => Math.abs(item.getBoundingClientRect().left - start) < 2)
}

/// Waits until gallery [g] of [root] has come to rest on photo [i].
const rests = (page, root, g, i) =>
  page
    .waitForFunction(`(${AT})(document.querySelectorAll(${JSON.stringify(`${root} .gallery__track`)})[${g}]) === ${i}`, null, { timeout: 5000 })
    .catch(async () => {
      const lefts = await page.evaluate(([root, g]) => [...document.querySelectorAll(`${root} .gallery__track`)[g].children].map((item) => Math.round(item.getBoundingClientRect().left)), [root, g])
      assert.fail(`gallery ${g + 1} did not stop at photo ${i + 1}: its photos are at ${lefts}`)
    })

/// Goes through every gallery of [root] by its arrows, keys and a swipe, and
/// opens every photo.
async function use(page, { root, engine, touch, label, last = GALLERIES.length }) {
  for (let g = 0; g < last; g++) {
    const gallery = page.locator(`${root} .gallery`).nth(g)
    const track = gallery.locator('.gallery__track')
    const count = GALLERIES[g].photos.length
    await track.evaluate((t) => t.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const press = (name) => (touch ? gallery.locator(`.gallery__${name}`).evaluate((b) => b.click()) : gallery.locator(`.gallery__${name}`).click())
    for (let i = 1; i < count; i++) {
      await press('next')
      await rests(page, root, g, i)
    }
    assert.ok(await gallery.locator('.gallery__next').isDisabled(), `${label}: the last of gallery ${g + 1} has no next`)
    for (let i = count - 2; i >= 0; i--) {
      await press('prev')
      await rests(page, root, g, i)
    }
    await track.focus()
    for (let i = 1; i < count; i++) {
      await page.keyboard.press('ArrowRight')
      await rests(page, root, g, i)
    }
    // (Once the arrows' own scroll is over.)
    await track.evaluate((t) => t.scrollTo({ left: 0, behavior: 'instant' }))
    await page.waitForTimeout(400)

    // A swipe or a wheel stops at a photo's start each time, and gets to the
    // last.
    const box = await track.boundingBox()
    const at = { x: Math.round(box.x + box.width * 0.8), y: Math.round(box.y + 40) }
    const cdp = engine === 'chromium' && touch ? await page.context().newCDPSession(page) : null
    const stops = []
    for (let tries = 0; stops.at(-1) !== count - 1 && tries < count * 3; tries++) {
      if (cdp) await cdp.send('Input.synthesizeScrollGesture', { ...at, xDistance: -Math.round(box.width * 0.5), yDistance: 0, gestureSourceType: 'touch', speed: 1200 })
      else if (!touch) {
        await page.mouse.move(at.x, at.y)
        await page.mouse.wheel(Math.round(box.width * 0.5), 0)
      } else await track.evaluate((t) => t.scrollBy({ left: t.clientWidth * 0.5, behavior: 'instant' }))
      // Until nothing has moved it for half a second.
      await track.evaluate(async (t) => {
        for (let was = -1, still = 0; still < 5; was = t.scrollLeft) {
          await new Promise((r) => setTimeout(r, 100))
          still = t.scrollLeft === was ? still + 1 : 0
        }
      })
      stops.push(await track.evaluate(AT))
    }
    await cdp?.detach()
    assert.ok(!stops.includes(-1) && stops.at(-1) === count - 1, `${label}: swiping gallery ${g + 1} stopped at ${stops}`)
    assert.equal(await page.locator('.lightbox').count(), 0, `${label}: a swipe opens nothing`)

    // Each opens itself, and closing it comes back here. (Pressed clear of
    // the arrows, and within the narrowest.)
    const open = (i) => {
      const photo = gallery.locator('img').nth(i)
      return touch ? photo.tap({ position: { x: 30, y: 60 } }) : photo.click({ position: { x: 90, y: 60 } })
    }
    for (let i = 0; i < count; i++) {
      const [name, caption] = GALLERIES[g].photos[i]
      await track.evaluate((t, i) => t.scrollTo({ left: t.children[i].offsetLeft - t.children[0].offsetLeft, behavior: 'instant' }), i)
      await rests(page, root, g, i)
      const scrolled = await page.evaluate(() => scrollY)
      await open(i)
      await page.waitForFunction((of) => document.querySelector('.lightbox__count')?.textContent === of, `${i + 1} of ${count}`)
      await page.waitForFunction(() => {
        const img = document.querySelector('.lightbox__slide[aria-hidden="false"] img')
        return img?.complete && img.naturalWidth > 0 && img.getBoundingClientRect().left >= -1 && img.getBoundingClientRect().right <= innerWidth + 1
      })
      const large = await page.evaluate(() => {
        const slide = document.querySelector('.lightbox__slide[aria-hidden="false"]')
        const img = slide.querySelector('img')
        const { width, height } = img.getBoundingClientRect()
        return { src: img.src, caption: slide.querySelector('.lightbox__caption')?.textContent ?? '', shape: width / height, fit: getComputedStyle(img).objectFit }
      })
      assert.ok(large.src.includes(`/${name}.jpg`), `${label}: ${name} opened ${large.src}`)
      assert.equal(large.caption, caption)
      assert.ok(large.fit !== 'cover' && Math.abs(large.shape - PHOTOS[name][0] / PHOTOS[name][1]) < 0.02, `${label}: ${name} is whole in the large view (${JSON.stringify(large)})`)
      await page.keyboard.press('Escape')
      await page.waitForSelector('.lightbox', { state: 'detached' })
      await rests(page, root, g, i)
      assert.equal(await page.evaluate(() => scrollY), scrolled, `${label}: the page is where it was`)
    }
    // Gone on from there, it comes back to the one it was left at.
    await track.evaluate((t) => t.scrollTo({ left: 0, behavior: 'instant' }))
    await rests(page, root, g, 0)
    await open(0)
    for (let i = 1; i <= count; i++) {
      if (i > 1) await page.keyboard.press('ArrowRight')
      await page.waitForFunction((of) => document.querySelector('.lightbox__count')?.textContent === of, `${i} of ${count}`)
    }
    await page.keyboard.press('Escape')
    await page.waitForSelector('.lightbox', { state: 'detached' })
    await rests(page, root, g, count - 1)
    await track.evaluate((t) => t.scrollTo({ left: 0, behavior: 'instant' }))
  }
}

/// The page the app makes of a post (native/SchierKit, PreviewPage.html),
/// its photos ones the site has never seen.
async function appPage(base) {
  const home = await (await fetch(base)).text()
  const sheets = [...home.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(([link]) => link)
  assert.ok(sheets.length, 'the site says where its stylesheet is')
  const files = Object.fromEntries(Object.entries(PHOTOS).map(([name, [width, height]]) => [elsewhere(name), { width, height, video: false, missing: false }]))
  return `<!doctype html><html lang="en" theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">${sheets.join('')}</head><body><div class="site-page"><main><div class="blog-post-container"><article class="content blog-post"><header><h1>Gallery heights</h1></header>${await renderMarkdown(body(elsewhere), { admin: true })}</article></div></main></div><script type="application/json" id="local-files">${JSON.stringify(files)}</script><script>${readFileSync(APP_PAGE, 'utf8')}</script></body></html>`
}

let database
let server
const browsers = []
try {
  mkdirSync(out, { recursive: true })
  mkdirSync(join(assets, 'images/a'), { recursive: true })
  const pictures = {}
  for (const [name, photo] of Object.entries(PHOTOS)) {
    pictures[name] = await drawn(photo).toBuffer()
    await sharp(pictures[name]).toFile(join(assets, kept(name).slice('/media/'.length)))
  }

  database = await scratch('gallery_heights_check')
  const { sessionId } = await signedIn(database)
  const post = `INSERT INTO blog_posts (id, slug, title, content, image, published, date) VALUES ($1, $2, 'Gallery heights', $3, '', true, now())`
  await database.rows(post, ['pst_heights0001', 'gallery-heights', body(kept)])
  await database.rows(post, ['pst_heights0002', 'gallery-elsewhere', body(elsewhere)])
  await database.rows(`INSERT INTO projects (id, slug, title, content, started, published) VALUES ('prj_heights0001', 'gallery-heights', 'Gallery heights', $1, '2026', true)`, [body(kept)])
  server = await devServer({ DATABASE_URL: database.url, DIRECT_URL: database.url, RESEND_API_KEY: '', SENTRY_DSN: '', MCP_TOKEN: '', ASSETS_FALLBACK_URL: '', ASSETS_DIR: assets })
  // The pictures' sizes are read the first time they are asked for.
  for (let tries = 0; ((await (await fetch(`${server.base}/blog/gallery-heights`)).text()).match(/class="sized"/g) ?? []).length < COUNT + 1; tries++) {
    assert.ok(tries < 40, 'the sizes of the pictures are known')
    await new Promise((r) => setTimeout(r, 250))
  }
  const app = await appPage(server.base)

  const PLACES = {
    post: { path: '/blog/gallery-heights', root: '.blog-post' },
    project: { path: '/projects/gallery-heights', root: 'article' },
    elsewhere: { path: '/blog/gallery-elsewhere', root: '.blog-post' },
    app: { path: '/app-page', root: '.blog-post' },
    editor: { path: '/admin/edit/pst_heights0001', root: '.editor__preview', only: 'desktop' },
  }
  for (const [engine, launch] of Object.entries(ENGINES)) {
    const browser = await launch()
    browsers.push(browser)
    for (const [size, device] of Object.entries(WINDOWS)) {
      for (const [place, { path, root, only }] of Object.entries(PLACES)) {
        if (only && only !== size) continue
        const label = `${engine} ${size}, ${place}`
        if (!label.includes(process.argv[2] ?? '')) continue
        const context = await browser.newContext({ ...device, colorScheme: 'dark' })
        if (place === 'editor') await context.addCookies([{ name: 'sid', value: sessionId, url: server.base }])
        await context.route(`${ELSEWHERE}**`, (route) => route.fulfill({ contentType: 'image/jpeg', body: pictures[new URL(route.request().url()).pathname.slice(1, -4)] }))
        await context.route(`${server.base}/app-page`, (route) => route.fulfill({ contentType: 'text/html', body: app }))
        const page = await context.newPage()
        const errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        await page.goto(server.base + path, { waitUntil: 'networkidle' })
        await page.waitForFunction(([root, n]) => document.querySelectorAll(`${root} .gallery--live`).length === n, [root, GALLERIES.length])
        // Each is loaded when it is reached, and one whose size the page did
        // not say has its shape from then.
        for (let g = 0; g < GALLERIES.length; g++) {
          const track = page.locator(`${root} .gallery__track`).nth(g)
          for (let i = 0; i < GALLERIES[g].photos.length; i++) {
            await track.evaluate((t, i) => {
              t.scrollIntoView({ block: 'center', behavior: 'instant' })
              t.scrollTo({ left: t.children[i].offsetLeft - t.children[0].offsetLeft, behavior: 'instant' })
            }, i)
            await track.locator('img').nth(i).evaluate((img) => new Promise((done) => (img.complete && img.naturalWidth ? done() : img.addEventListener('load', done, { once: true }))))
          }
          await page.waitForTimeout(300)
          await track.evaluate((t) => t.scrollTo({ left: 0, behavior: 'instant' }))
          await page.waitForTimeout(300)
        }
        const heights = check(await page.evaluate(MEASURE, root), device.viewport.height, label)
        assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${label}: nothing is wider than the page`)
        for (const g of [0, 1, 3]) {
          const gallery = page.locator(`${root} .gallery`).nth(g)
          await gallery.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
          await page.screenshot({ path: join(out, `gallery-heights-${place}-${size}-${engine}-${g + 1}.png`) })
        }
        await use(page, { root, engine, touch: !!device.hasTouch, label })
        assert.deepEqual(errors, [], label)
        step(`${label}: galleries ${heights.join(', ')}px tall, every photo in each that height, stepped and swiped to the last, each opened whole and closed where it was`)
        await context.close()
      }
    }
    await browser.close()
    browsers.pop()
  }
} finally {
  for (const browser of browsers) await browser.close()
  server?.stop()
  await database?.drop()
  rmSync(assets, { recursive: true, force: true })
}
