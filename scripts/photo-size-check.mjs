#!/usr/bin/env node
// How large a photo by itself is drawn in a post, in a real browser:
//
//   nice -n 10 node scripts/photo-size-check.mjs
//
// Makes a scratch database, a scratch ASSETS_DIR of drawn pictures and a dev
// server over them on a free port. In Chromium and WebKit, on a laptop, a
// tall desktop and a phone, and in the editor's preview, every photo of a
// post (a chart, upright, wide, small, tiny, in a list, a link, hosted
// elsewhere, with a long caption and with none):
// - is at most 60% of the window's height and 600px tall, no wider than its
//   column or itself, as large as that lets it be, and its own shape;
// - is in the middle of its column, its caption as wide as it is and right
//   under its left edge, and nothing is wider than the page;
// - opens larger than that in the large view, or, as a link, is one only
//   where it is drawn. A gallery's photos have a height of their own
//   (scripts/gallery-heights-check.mjs).
//
// Screenshots go to SHOTS_DIR (default shots/, gitignored). The server, the
// browsers, the database and the files are removed however the run ends.

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, webkit } from 'playwright-core'
import sharp from 'sharp'
import { devServer, root, scratch, signedIn } from '../test/help.ts'

const out = resolve(root, process.env.SHOTS_DIR || 'shots')
const WINDOWS = {
  laptop: { viewport: { width: 1512, height: 860 }, deviceScaleFactor: 2 },
  tall: { viewport: { width: 1440, height: 1300 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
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

const LONG = 'The cabinet from the front, before its doors were hung, with the offcuts it was made from leaning on the wall behind it and the clamps still on the left side, where the glue took two days to dry'
const PHOTOS = {
  // The shape of the revenue chart on /blog/2026-recap.
  chart: [2430, 1832],
  upright: [1200, 1600],
  screen: [1170, 2532],
  wide: [2400, 800],
  small: [200, 120],
  tiny: [32, 32],
}

/// A picture with a frame and a diagonal, so a cut or a squeeze shows.
const drawn = (width, height) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#8878c3"/><rect x="5%" y="5%" width="90%" height="90%" rx="4%" fill="#1d1e22"/><path d="M${width * 0.1} ${height * 0.88} L${width * 0.5} ${height * 0.7} L${width * 0.62} ${height * 0.4} L${width * 0.9} ${height * 0.2}" stroke="#8b6cf0" stroke-width="${Math.min(width, height) / 90}" fill="none"/><circle cx="50%" cy="50%" r="${Math.min(width, height) / 8}" fill="none" stroke="#fff" stroke-width="${Math.min(width, height) / 90}"/></svg>`,
    ),
  )

const assets = mkdtempSync(join(tmpdir(), 'sc-photo-size-'))
const at = (name) => `/media/images/a/${name}.${name === 'chart' ? 'png' : 'jpg'}`
const ELSEWHERE = 'https://elsewhere.invalid/upright.jpg'
const CONTENT = [
  'A post of photos of every shape.',
  `![Businesses are still buying](${at('chart')})`,
  'Words after the chart, which are in sight along with it.',
  `![${LONG}](${at('upright')})`,
  `![A phone](${at('screen')})`,
  `![Wide, the whole bench](${at('wide')})`,
  `![${LONG}](${at('small')})`,
  `![A long caption for a tiny picture](${at('tiny')})`,
  `![](${at('upright')})`,
  `![](${at('chart')})`,
  `[![](${at('upright')})](/books#bare)`,
  `[![A link, upright](${at('upright')})](/books#captioned)`,
  `![Hosted elsewhere](${ELSEWHERE})`,
  `![](${ELSEWHERE})`,
  `![One of two](${at('chart')})\n![Two of two](${at('upright')})`,
  `- In a list\n\n  ![Upright, in a list](${at('upright')})`,
  `\`\`\`gallery\n![Upright](${at('upright')})\n![Wide](${at('wide')})\n\`\`\``,
  'The end.',
].join('\n\n')

/// Every photo by itself in [root], as it is drawn.
const MEASURE = (root) => {
  const box = (el) => {
    const { left, top, width, height } = el.getBoundingClientRect()
    return { left, top, width, height }
  }
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
  return [...document.querySelectorAll(`${root} img`)]
    .filter((img) => !img.closest('.gallery'))
    .map((img) => {
      const figure = img.closest('figure')
      const block = (figure ?? img).parentElement.closest('p, li')
      img.scrollIntoView({ block: 'center' })
      const { left, top } = box(img)
      const column = box(block)
      return {
        name: img.src.split('/').find((part) => /\.(png|jpg)$/.test(part)),
        natural: [Number(img.getAttribute('width')) || img.naturalWidth, Number(img.getAttribute('height')) || img.naturalHeight],
        img: box(img),
        figure: figure && box(figure),
        caption: figure && box(figure.querySelector('figcaption')),
        column,
        rem,
        // Whether the room beside a link, where there is any, is one too.
        link: img.closest('a') && { beside: left - 12 > column.left && !!document.elementFromPoint(left - 12, top + 20)?.closest('a') },
      }
    })
}

const near = (a, b, by = 1) => Math.abs(a - b) <= by

/// Checks each of [photos] against the window, [height] tall.
function check(photos, height, label) {
  const cap = Math.min(height * 0.6, 600)
  for (const { name, natural, img, figure, caption, column, rem, link } of photos) {
    const what = `${label}, ${name}${caption ? '' : ', no caption'}${link ? ', a link' : ''}: ${JSON.stringify({ natural, img, figure, caption, column })}`
    const shape = natural[0] / natural[1]
    assert.ok(img.height <= cap + 0.5, `too tall: ${what}`)
    assert.ok(img.width <= column.width + 0.5, `wider than its column: ${what}`)
    assert.ok(near(img.width, Math.min(natural[0], column.width, cap * shape)), `as large as it may be: ${what}`)
    assert.ok(near(img.height, img.width / shape), `its own shape: ${what}`)
    const whole = figure ?? img
    assert.ok(near(whole.left - column.left, column.left + column.width - whole.left - whole.width), `in the middle: ${what}`)
    if (caption) {
      assert.ok(near(figure.width, Math.max(img.width, 9 * rem)), `no frame around it: ${what}`)
      assert.ok(near(caption.left, img.left, 0.5) && near(figure.left, img.left, 0.5), `its caption at its left edge: ${what}`)
      assert.ok(caption.width <= figure.width + 0.5, `its caption no wider than it is: ${what}`)
      const gap = caption.top - img.top - img.height
      assert.ok(gap > 4 && gap < 20, `its caption right under it: ${what}`)
    }
    if (link) assert.equal(link.beside, false, `a link only where it is drawn: ${what}`)
  }
}

const step = (what) => console.log(`ok  ${what}`)
const size = ({ width, height }) => `${Math.round(width)}x${Math.round(height)}`

let database
let server
const browsers = []
try {
  mkdirSync(out, { recursive: true })
  mkdirSync(join(assets, 'images/a'), { recursive: true })
  for (const [name, shape] of Object.entries(PHOTOS)) await drawn(...shape).toFile(join(assets, at(name).slice('/media/'.length)))
  const elsewhere = await drawn(...PHOTOS.upright).jpeg().toBuffer()

  database = await scratch('photo_size_check')
  const { sessionId } = await signedIn(database)
  await database.rows(`INSERT INTO blog_posts (id, slug, title, content, image, published, date) VALUES ('pst_photosize01', 'photo-sizes', 'Photo Sizes', $1, '', true, now())`, [CONTENT])
  server = await devServer({ DATABASE_URL: database.url, DIRECT_URL: database.url, RESEND_API_KEY: '', SENTRY_DSN: '', MCP_TOKEN: '', ASSETS_FALLBACK_URL: '', ASSETS_DIR: assets })
  // The pictures' sizes are read the first time they are asked for.
  const sized = /class="sized"/g
  for (let tries = 0; ((await (await fetch(`${server.base}/blog/photo-sizes`)).text()).match(sized) ?? []).length < 14; tries++) {
    assert.ok(tries < 40, 'the sizes of the pictures are known')
    await new Promise((r) => setTimeout(r, 250))
  }

  for (const [engine, launch] of Object.entries(ENGINES)) {
    const browser = await launch()
    browsers.push(browser)
    const open = async (device, path, photos) => {
      const context = await browser.newContext(device)
      await context.addCookies([{ name: 'sid', value: sessionId, url: server.base }])
      await context.route(ELSEWHERE, (route) => route.fulfill({ contentType: 'image/jpeg', body: elsewhere }))
      const page = await context.newPage()
      await page.goto(server.base + path, { waitUntil: 'networkidle' })
      await page.waitForFunction((photos) => document.querySelectorAll(`${photos} figcaption`).length >= 11, photos)
      // Each is loaded when it is reached.
      for (const img of await page.locator(`${photos} img`).all()) {
        if (await img.isVisible()) await img.scrollIntoViewIfNeeded()
      }
      await page.waitForFunction((photos) => [...document.querySelectorAll(`${photos} img`)].filter((i) => !i.closest('.gallery')).every((i) => i.complete && i.naturalWidth), photos)
      return { context, page, photos: await page.evaluate(MEASURE, photos) }
    }

    for (const [name, device] of Object.entries(WINDOWS)) {
      const label = `${engine} ${name}`
      const { width, height } = device.viewport
      const cap = Math.min(height * 0.6, 600)
      const { context, page, photos } = await open(device, '/blog/photo-sizes', '.blog-post')
      console.log(`    ${label} (${width}x${height}): ${photos.map((p) => `${p.name.split('.')[0]} ${size(p.img)}`).join(', ')}`)
      for (const [shot, i] of [['chart', 0], ['upright', 1], ['tiny', 5]]) {
        await page.locator('.blog-post figure:not(.gallery__item)').nth(i).evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await page.screenshot({ path: join(out, `photo-size-${shot}-${name}-${engine}.png`) })
      }
      assert.equal(photos.length, 15)
      check(photos, height, label)
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${label}: nothing is wider than the page`)
      step(`${label}: 15 photos at most ${Math.round(cap)}px tall, whole, in the middle, their captions at their left edges`)

      // A gallery's are measured by its own rule: as tall as its widest, here
      // one past the 2.4:1 that counts, at most 70% of the window.
      const strip = await page.evaluate(() => {
        const track = document.querySelector('.gallery__track')
        const [first, next] = [...track.querySelectorAll('.gallery__item')].map((item) => item.getBoundingClientRect())
        return { height: track.querySelector('img').getBoundingClientRect().height, slide: next.width, next: next.left < innerWidth && next.left > first.left }
      })
      assert.ok(near(strip.height, Math.min(height * 0.7, strip.slide / 2.4)), `${label}: a gallery's upright photo is ${strip.height}px tall`)
      assert.ok(strip.next, `${label}: some of the gallery's next photo shows`)
      await page.locator('.gallery').scrollIntoViewIfNeeded()
      await page.locator('.gallery__next').evaluate((button) => button.click())
      await page.waitForFunction(() => document.querySelector('.gallery__track').scrollLeft > 50)

      // Larger in the large view, which a link does not open.
      for (const n of [0, 1]) {
        const photo = page.locator('.blog-post figure:not(.gallery__item) img').nth(n)
        const inline = await photo.boundingBox()
        await photo.click()
        const large = page.locator('.lightbox img')
        await large.waitFor()
        const box = await large.boundingBox()
        if (width > 800) assert.ok(box.height > cap + 20, `${label}: ${size(box)} in the large view`)
        assert.ok(box.width > inline.width, `${label}: ${size(inline)} opens at ${size(box)}`)
        if (n === 0) console.log(`    ${label}: the chart, ${size(inline)}, opens at ${size(box)}; the gallery's upright photo is ${Math.round(strip.height)}px tall`)
        await page.keyboard.press('Escape')
        await large.waitFor({ state: 'detached' })
      }
      for (const where of ['bare', 'captioned']) {
        await page.locator(`.blog-post a[href="/books#${where}"] img`).click()
        await page.waitForURL(`**/books#${where}`, { waitUntil: 'commit' })
        await page.goto(`${server.base}/blog/photo-sizes`, { waitUntil: 'domcontentloaded' })
        await page.locator('.has-large-view').waitFor()
      }
      step(`${label}: the chart and an upright photo open larger, two links are followed, the gallery has its own height`)
      await context.close()
    }

    const { context, page, photos } = await open(WINDOWS.laptop, '/admin/edit/pst_photosize01', '.editor__preview')
    await page.screenshot({ path: join(out, `photo-size-editor-${engine}.png`) })
    console.log(`    ${engine} editor: ${photos.map((p) => `${p.name.split('.')[0]} ${size(p.img)}`).join(', ')}`)
    assert.equal(photos.length, 15)
    check(photos, WINDOWS.laptop.viewport.height, `${engine} editor`)
    await context.close()
    step(`${engine}: the editor's preview draws them by the same rule`)
  }
} finally {
  for (const browser of browsers) await browser.close()
  server?.stop()
  await database?.drop()
  rmSync(assets, { recursive: true, force: true })
}
