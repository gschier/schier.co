#!/usr/bin/env node
// Saves and versions in a real browser (BRIEF.md, Saves and versions):
//
//   nice -n 10 node scripts/versions-check.mjs
//
// Makes a scratch database and starts a dev server over it on a free port,
// with no email. Checks:
// - A post saved somewhere else while the editor has it is not saved over:
//   both are compared, and kept, or one is chosen having been asked.
// - A save whose answer never came is not taken for someone else's.
// - A copy kept in the browser from before another save is offered back, and
//   saving it shows both.
// - The versions page lists every save, shows what one would change, will not
//   leave unsaved work behind, asks, and restores; and it fits a phone.
//
// Screenshots go to SHOTS_DIR (default shots/, gitignored). The server, the
// browser and the database are removed however the run ends.

import assert from 'node:assert/strict'
import { mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { devServer, root, scratch, signedIn } from '../test/help.ts'

const out = resolve(root, process.env.SHOTS_DIR || 'shots')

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

const step = (what) => console.log(`ok  ${what}`)
let database
let server
let browser
try {
  mkdirSync(out, { recursive: true })
  database = await scratch('versions_check')
  const { sessionId } = await signedIn(database)
  server = await devServer({ DATABASE_URL: database.url, DIRECT_URL: database.url, RESEND_API_KEY: '', SENTRY_DSN: '', MCP_TOKEN: '', ASSETS_FALLBACK_URL: '' })
  browser = await chromium.launch({ executablePath: headlessShell() })
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } })
  await context.addCookies([{ name: 'sid', value: sessionId, url: server.base }])
  const page = await context.newPage()
  let answer = 'accept'
  const asked = []
  page.on('dialog', (d) => {
    asked.push(d.message())
    void (d.type() === 'beforeunload' || answer === 'accept' ? d.accept() : d.dismiss())
  })
  const shot = (name, options) => page.screenshot({ path: join(out, `${name}.png`), ...options })
  const post = async (slug = 'a-shared-post') => (await database.rows('SELECT * FROM blog_posts WHERE slug = $1', [slug]))[0]
  const count = async (id) => (await database.rows('SELECT count(*)::int AS n FROM post_revisions WHERE post_id = $1', [id]))[0].n
  /// Saved from somewhere else.
  const elsewhere = (id, content) => database.rows('UPDATE blog_posts SET content = $2, updated_at = clock_timestamp(), edited_at = clock_timestamp() WHERE id = $1', [id, content])
  const ready = () => page.locator('.editor__cm .cm-content').waitFor()
  const write = async (text) => {
    await page.locator('.editor__cm .cm-content').click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type(text)
  }
  /// The versions page once its script runs, which puts its times in the
  /// reader's own zone. The dev server keeps the network from being idle.
  const awake = () => page.waitForFunction(() => document.querySelector('.versions__list time')?.textContent.includes('UTC') === false)
  const save = () => page.keyboard.press('ControlOrMeta+s')
  const saved = () => page.locator('.editor__actions .editor__save', { hasText: 'Saved' }).waitFor()

  await page.goto(`${server.base}/admin/new`, { waitUntil: 'networkidle' })
  await ready()
  await page.fill('#i-title', 'a shared post')
  await write('Written at the desk, first thing.')
  await save()
  await saved()
  const { id } = await post()
  assert.equal(await count(id), 1)
  step('a new post saved: its first version')

  // Saved elsewhere meanwhile.
  await elsewhere(id, 'Written on the phone, first thing.')
  await write('Written at the desk, second thing.')
  await save()
  await page.locator('.editor__theirs').waitFor()
  assert.equal((await post()).content, 'Written on the phone, first thing.', 'not saved over')
  assert.ok((await page.locator('.cm-content').innerText()).includes('second thing'), 'mine is still in the editor')
  await page.getByRole('button', { name: 'Compare' }).click()
  assert.ok((await page.locator('.editor__theirs del').allInnerTexts()).includes('on'))
  await shot('versions-web-conflict')
  await save()
  await page.waitForTimeout(500)
  assert.equal((await post()).content, 'Written on the phone, first thing.', 'nor when asked again')
  step('saved somewhere else meanwhile: neither lost, both compared')

  await page.getByRole('button', { name: 'Keep both' }).click()
  await page.waitForURL((url) => url.pathname.startsWith('/admin/edit/') && !url.pathname.endsWith(id))
  assert.equal((await post('a-shared-post-2')).content, 'Written at the desk, second thing.')
  assert.equal((await post()).content, 'Written on the phone, first thing.')
  step('Keep both: mine is a draft of its own, open in the editor')

  // Mine over it, asked first, with theirs still a version.
  await page.goto(`${server.base}/admin/edit/${id}`, { waitUntil: 'networkidle' })
  await ready()
  assert.equal(await page.locator('.editor__kept').count(), 0)
  await elsewhere(id, 'Written on the phone, again.')
  await write('Mine after all.')
  await save()
  await page.locator('.editor__theirs').waitFor()
  answer = 'dismiss'
  await page.getByRole('button', { name: 'Save mine over it' }).click()
  assert.equal((await post()).content, 'Written on the phone, again.')
  answer = 'accept'
  await page.getByRole('button', { name: 'Save mine over it' }).click()
  await saved()
  assert.equal((await post()).content, 'Mine after all.')
  assert.ok((await database.rows('SELECT content FROM post_revisions WHERE post_id = $1', [id])).some((r) => r.content === 'Written on the phone, again.'))
  step('Save mine over it: asked first, and theirs is still a version')

  // The answer to a save is lost, and the same is saved again.
  const before = await count(id)
  let isLost = false
  await page.route('**/_serverFn/**', async (route) => {
    // The save alone, which says the slug; not the preview.
    const sent = route.request().postData() ?? ''
    if (isLost || !sent.includes('Its answer is lost') || !sent.includes('a-shared-post')) return route.continue()
    isLost = true
    await route.fetch()
    await route.abort('connectionreset')
  })
  await write('Its answer is lost.')
  await page.waitForTimeout(900)
  await save()
  await page.locator('.editor__message').waitFor()
  assert.equal((await post()).content, 'Its answer is lost.')
  await save()
  await saved()
  assert.equal(await page.locator('.editor__theirs').count(), 0, 'its own save is not someone else’s')
  assert.equal(await count(id), before + 1)
  step('a save whose answer was lost, saved again: once, and no conflict')

  // Unsaved work left in the browser, and the post saved elsewhere since.
  await write('Never saved here.')
  await page.waitForTimeout(300)
  await elsewhere(id, 'Saved from the phone since.')
  await page.goto(`${server.base}/admin/versions/${id}?version=1`)
  await page.locator('.versions__shown .notice--warning', { hasText: 'not saved' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Restore this version' }).count(), 0)
  await shot('versions-web-unsaved')
  await page.getByRole('link', { name: 'Save or discard them in the editor' }).click()
  await page.locator('.editor__kept', { hasText: 'saved somewhere else since' }).waitFor()
  await page.getByRole('button', { name: 'Restore' }).click()
  assert.ok((await page.locator('.cm-content').innerText()).includes('Never saved here.'))
  await save()
  await page.locator('.editor__theirs').waitFor()
  assert.equal((await post()).content, 'Saved from the phone since.')
  await page.getByRole('button', { name: 'Use the saved one' }).click()
  await page.locator('.editor__theirs').waitFor({ state: 'detached' })
  assert.ok((await page.locator('.cm-content').innerText()).includes('Saved from the phone since.'))
  step('work kept in the browser from before another save: offered back, and never saved over it unseen')

  // The versions, and one brought back.
  await page.getByRole('link', { name: 'Versions' }).first().click()
  await page.waitForURL(`**/admin/versions/${id}`)
  await shot('versions-web-list')
  const list = page.locator('.versions__list a')
  await list.last().click()
  await page.locator('.versions__shown').waitFor()
  assert.match(page.url(), /version=1/)
  await awake()
  await page.getByText('Read it').click()
  await page.locator('.versions__shown article p', { hasText: 'first thing' }).waitFor()
  await shot('versions-web-shown')
  const was = await post()
  const had = await count(id)
  answer = 'dismiss'
  await page.getByRole('button', { name: 'Restore this version' }).click()
  assert.equal((await post()).content, was.content, 'nothing until it is agreed to')
  answer = 'accept'
  await page.getByRole('button', { name: 'Restore this version' }).click()
  await page.waitForURL(`**/admin/versions/${id}`)
  await page.locator('.versions__did', { hasText: 'Restored version 1' }).waitFor()
  assert.equal((await post()).content, 'Written at the desk, first thing.')
  assert.equal((await post()).published, false)
  // What was saved from the phone went past the site, so it is kept first.
  assert.equal(await count(id), had + 2)
  assert.ok((await database.rows('SELECT content FROM post_revisions WHERE post_id = $1', [id])).some((r) => r.content === was.content))
  step('a version compared, read, and restored once agreed to; what it replaced is a version too')

  // Saved since the page was opened, restoring stops.
  await list.last().click()
  await awake()
  await page.goto(`${server.base}/admin/versions/${id}?version=2`)
  await awake()
  await elsewhere(id, 'And again from the phone.')
  await page.getByRole('button', { name: 'Restore this version' }).click()
  await page.locator('.versions__shown .notice--danger', { hasText: 'saved somewhere else' }).waitFor()
  assert.equal((await post()).content, 'And again from the phone.')
  step('restoring what was compared with an older post is refused')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await awake()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scrolling on a phone')
  await shot('versions-web-phone', { fullPage: true })
  const dark = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'dark' })
  await dark.addCookies([{ name: 'sid', value: sessionId, url: server.base }])
  const night = await dark.newPage()
  await night.goto(`${server.base}/admin/versions/${id}?version=1`, { waitUntil: 'networkidle' })
  await night.screenshot({ path: join(out, 'versions-web-dark.png') })
  step('it fits a phone, and is drawn in the dark')
  console.log('versions check passed')
} finally {
  await browser?.close().catch(() => {})
  server?.stop()
  await database?.drop()
}
