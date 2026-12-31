#!/usr/bin/env node
// Light and dark, and a post's accent color, in a real browser (BRIEF.md,
// Mono and post colors), on a running dev server:
//
//   npm run dev                       (in another terminal)
//   nice -n 10 node scripts/accent-check.mjs [base-url]
//
// With a throwaway user and two posts of its own in the local database
// (DATABASE_URL in .env, localhost only), all deleted after, in Chromium and
// WebKit:
//
// - the theme: the system's until the switch is pressed, then the one
//   chosen, on every page and after going back; pressed again, the system's
//   once more, followed as it changes; and with no script, the system's;
// - the editor, on a desktop and a phone: choosing a color changes the
//   preview and nothing around it, is kept over a reload, and is saved;
//   Reset takes it off;
// - the post: its colors in the server's HTML and at the first paint, light
//   and dark, the text on them at 4.5 to 1 or better; and none of it on the
//   pages either side, by a link, by going back or by going forward.
//
// Screenshots go to SHOTS_DIR (default shots/, gitignored), accent-*.png.
// The browsers are Playwright's headless shell and WebKit (never Google
// Chrome.app; see AGENTS.md), one at a time, closed however the run ends.

import assert from 'node:assert/strict'
import { mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { config } from 'dotenv'
import pg from 'pg'
import { chromium, webkit } from 'playwright-core'
import sharp from 'sharp'
import { contrast } from '../src/lib/palette.ts'

const [BASE = 'http://localhost:3200'] = process.argv.slice(2)
const out = resolve(new URL('..', import.meta.url).pathname, process.env.SHOTS_DIR || 'shots')
const ACCENT = '#2f6fb0'
const RUST = { light: '#fbf8f3', dark: '#231f1d' }

config({ quiet: true })
const DATABASE = new URL(process.env.DATABASE_URL ?? 'postgresql://schierco:schierco@localhost:5439/schierco')
assert.ok(['localhost', '127.0.0.1'].includes(DATABASE.hostname), `the check makes its user on localhost only, not ${DATABASE.hostname}`)
const run = Date.now().toString(36)
const USER = `usr_accent${run}`
const SESSION = `ses_accent${run}`
const POSTS = [`accent-check-${run}`, `accent-check-plain-${run}`]

function headlessShell() {
  if (process.env.PLAYWRIGHT_HEADLESS_SHELL) return process.env.PLAYWRIGHT_HEADLESS_SHELL
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const builds = readdirSync(cache)
    .filter((d) => d.startsWith('chromium_headless_shell-'))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  if (!builds.length) throw new Error(`no headless shell in ${cache}; install one with npx playwright install chromium-headless-shell`)
  const dir = join(cache, builds[0])
  return join(dir, readdirSync(dir).find((d) => d.startsWith('chrome-headless-shell-')), 'chrome-headless-shell')
}

/// What is drawn, as #rrggbb: the page's ground and theme, and with [of] the
/// ground and color of the first element it finds.
const drawn = (page, of = 'body') =>
  page.evaluate(async (of) => {
    // A change of the system's theme is told to the page at its next frame.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const hex = (color) => `#${color.match(/[\d.]+/g).slice(0, 3).map((n) => Math.round(Number(n)).toString(16).padStart(2, '0')).join('')}`
    const style = getComputedStyle(document.querySelector(of))
    return { theme: document.documentElement.getAttribute('theme'), ground: hex(style.backgroundColor), color: hex(style.color), page: hex(getComputedStyle(document.body).backgroundColor) }
  }, of)

const db = new pg.Client({ connectionString: DATABASE.href })
await db.connect()
mkdirSync(out, { recursive: true })
let browser
const errors = []
try {
  await db.query('INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)', [USER, `${run}@example.invalid`, 'Check', 'none'])
  await db.query('INSERT INTO sessions (id, user_id) VALUES ($1, $2)', [SESSION, USER])
  for (const [i, slug] of POSTS.entries()) {
    await db.query('INSERT INTO blog_posts (id, slug, title, content, image, published, unlisted, user_id) VALUES ($1, $2, $3, $4, $5, true, true, $6)', [
      `pst_accent${i}${run}`,
      slug,
      i ? 'The Plain One' : 'The Blue One',
      `Some words, \`code\` and [a link](/blog/${POSTS[1 - i]}).\n\n## A heading\n\n> A quote.\n\n\`\`\`js\nconst answer = 42\n\`\`\`\n`,
      '',
      USER,
    ])
  }
  const edit = `${BASE}/admin/edit/pst_accent0${run}`
  const post = `${BASE}/blog/${POSTS[0]}`

  for (const [engine, launch] of [
    ['chromium', () => chromium.launch({ executablePath: headlessShell() })],
    ['webkit', () => webkit.launch()],
  ]) {
    browser = await launch()
    const open = async (options = {}) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light', userAgent: 'accent-check (+https://schier.co/bot)', ...options })
      const page = await context.newPage()
      // Leaving a page of the dev server's while it is still loading its many
      // modules is an error in WebKit; a build's few are in by then.
      page.on('pageerror', (e) => e.message.startsWith('Importing a module script failed') || errors.push(`${engine}: ${e.message}`))
      return page
    }

    // The theme.
    let page = await open()
    await page.goto(BASE, { waitUntil: 'networkidle' })
    assert.deepEqual([(await drawn(page)).theme, (await drawn(page)).ground], ['light', RUST.light])
    await page.emulateMedia({ colorScheme: 'dark' })
    assert.deepEqual([(await drawn(page)).theme, (await drawn(page)).ground], ['dark', RUST.dark], 'follows the system')
    await page.emulateMedia({ colorScheme: 'light' })
    const button = page.getByRole('button', { name: 'Dark theme' })
    await button.click()
    assert.equal(await button.getAttribute('aria-pressed'), 'true')
    await page.goto(`${BASE}/projects`, { waitUntil: 'networkidle' })
    assert.equal((await drawn(page)).ground, RUST.dark, 'the choice is kept on the next page')
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.emulateMedia({ colorScheme: 'light' })
    assert.equal((await drawn(page)).ground, RUST.dark, 'and when the system changes')
    await page.getByRole('button', { name: 'Dark theme' }).click()
    await page.goBack({ waitUntil: 'networkidle' })
    assert.equal((await drawn(page)).ground, RUST.light, 'going back shows the latest choice')
    assert.equal(await page.evaluate(() => localStorage.getItem('theme')), null)
    await page.emulateMedia({ colorScheme: 'dark' })
    assert.equal((await drawn(page)).ground, RUST.dark, 'and follows the system again')
    await page.context().close()
    page = await open({ colorScheme: 'dark', javaScriptEnabled: false })
    await page.goto(BASE)
    const { channels } = await sharp(await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 100 } })).stats()
    assert.ok(channels[0].mean > 25 && channels[0].mean < 45, `with no script the page is dark too: ${channels[0].mean}`)
    await page.context().close()
    console.log(`- ${engine}: the theme follows the system, then the switch, then the system again`)

    // The editor.
    for (const [size, options] of [
      ['desktop', {}],
      ['phone', { viewport: { width: 390, height: 844 } }],
    ]) {
      page = await open(options)
      await page.context().addCookies([{ name: 'sid', value: SESSION, url: BASE }])
      const others = async (show) => {
        if (size === 'phone') await page.getByRole('button', { name: show ? 'Other Fields' : 'Done', exact: true }).click()
        else if ((await page.locator('.editor__other').getAttribute('open')) !== null !== show) await page.locator('.editor__other > summary').click()
      }
      const preview = () => drawn(page, '.editor__preview')
      await page.goto(edit, { waitUntil: 'networkidle' })
      await page.locator('.cm-content').waitFor()
      assert.equal((await preview()).ground, RUST.light)
      await others(true)
      const picker = page.getByLabel('Accent color')
      assert.equal(await picker.inputValue(), '#993f22', 'the site’s own to start from')
      assert.equal(await page.getByRole('button', { name: 'Reset' }).count(), 0)
      await picker.fill(ACCENT)
      const chosen = await preview()
      assert.notEqual(chosen.ground, RUST.light, 'the preview is tinted at once')
      assert.equal(chosen.page, RUST.light, 'and the editor around it is not')
      await picker.scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(out, `accent-editor-${engine}-${size}.png`) })

      // Not saved yet, it is among what the browser keeps.
      await page.waitForTimeout(100)
      page.once('dialog', (d) => d.accept())
      await page.reload({ waitUntil: 'networkidle' })
      await page.getByRole('button', { name: 'Restore' }).click()
      assert.equal(await page.getByLabel('Accent color').inputValue(), ACCENT)
      await page.keyboard.press('Meta+s')
      await page.locator('.editor__save--clean').first().waitFor({ state: 'attached' })
      const saved = async () => (await db.query('SELECT accent FROM blog_posts WHERE slug = $1', [POSTS[0]])).rows[0].accent
      assert.equal(await saved(), ACCENT)

      if (size === 'phone') {
        await page.getByRole('button', { name: 'Preview' }).click()
        await page.screenshot({ path: join(out, `accent-preview-${engine}-phone.png`) })
      }
      await others(true)
      await page.getByRole('button', { name: 'Reset' }).click()
      assert.equal((await preview()).ground, RUST.light, 'Reset goes back to the site’s own')
      await page.keyboard.press('Meta+s')
      await page.locator('.editor__save--clean').first().waitFor({ state: 'attached' })
      assert.equal(await saved(), '')
      await page.context().close()
      console.log(`- ${engine} ${size}: a color chosen, previewed, kept over a reload, saved and reset`)
    }

    // The post.
    await db.query('UPDATE blog_posts SET accent = $2 WHERE slug = $1', [POSTS[0], ACCENT])
    for (const theme of ['light', 'dark']) {
      page = await open({ colorScheme: theme })
      // The ground at every frame from the first there is.
      await page.addInitScript(() => {
        window.grounds = new Set()
        const look = () => {
          if (document.body && document.styleSheets.length) window.grounds.add(getComputedStyle(document.body).backgroundColor)
          if (performance.now() < 3000) requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      })
      await page.goto(post, { waitUntil: 'networkidle' })
      const own = await drawn(page)
      assert.notEqual(own.ground, RUST[theme])
      const seen = await page.evaluate(() => [...window.grounds].filter((c) => c !== 'rgba(0, 0, 0, 0)'))
      assert.equal(seen.length, 1, `one ground from the first frame on: ${seen}`)
      for (const [of, on] of [['article a', 'body'], ['article > p', 'body'], ['article time', 'body'], ['.site-head nav a', 'body'], ['article code', 'article code'], ['.subscribe .btn', '.subscribe .btn']]) {
        const got = contrast((await drawn(page, of)).color, (await drawn(page, on)).ground)
        assert.ok(got >= 4.5, `${theme}: ${of} is ${got.toFixed(2)} to 1`)
      }
      await page.screenshot({ path: join(out, `accent-post-${engine}-${theme}.png`) })
      await page.locator('article a').first().click()
      await page.waitForURL(`${BASE}/blog/${POSTS[1]}`)
      assert.equal((await drawn(page)).ground, RUST[theme], 'the next post has the site’s own')
      await page.goBack({ waitUntil: 'networkidle' })
      assert.equal((await drawn(page)).ground, own.ground, 'back, its own again')
      await page.goForward({ waitUntil: 'networkidle' })
      assert.equal((await drawn(page)).ground, RUST[theme])
      await page.locator('.site-head__home').click()
      await page.waitForURL(`${BASE}/`)
      assert.equal((await drawn(page)).ground, RUST[theme])
      await page.context().close()
    }
    await db.query("UPDATE blog_posts SET accent = '' WHERE slug = $1", [POSTS[0]])
    console.log(`- ${engine}: the post in its color from the first frame, light and dark, reads well, and no other page has it`)
    await browser.close()
  }
  assert.deepEqual(errors, [])
  console.log(`\nno browser errors; screenshots in ${out} (accent-*.png)`)
} catch (error) {
  for (const context of browser?.contexts() ?? []) for (const p of context.pages()) await p.screenshot({ path: join(out, 'accent-check-failed.png') }).catch(() => {})
  console.error(errors.join('\n'))
  throw error
} finally {
  await browser?.close().catch(() => {})
  await db.query('DELETE FROM blog_posts WHERE slug = ANY($1)', [POSTS])
  await db.query('DELETE FROM users WHERE id = $1', [USER])
  await db.end()
}
