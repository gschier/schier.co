#!/usr/bin/env node
// Projects in a real browser (BRIEF.md, Things I've made):
//
//   nice -n 10 node scripts/projects-check.mjs
//
// Makes a scratch database and starts a dev server over it on a free port,
// with no email. Checks:
// - A build written in the web editor as one usually is: a short intro, a
//   main photo, a couple of paragraphs and a gallery. The main photo is
//   featured by pressing it, with one file stored and the page showing it
//   once. It is saved as a draft, linked to a post found by name, and
//   published, and a post links back from its own editor.
// - What was typed and not saved is offered back, for a project as for a
//   post, and a post kept before there were links is not.
// - The timeline, a project, Writing and the home page at 375 and 1280 wide,
//   light and dark, in Chromium and WebKit: nothing wider than the window,
//   every title at one left edge, thumbs square, at the right, 72px on a
//   phone and 96px on a computer, and text without one using the width.
// - On the timeline, software's icon is before its title, 20 to 24px and
//   level with its first line, whether it has a featured photo, and so a
//   thumb, or not; and a photo is never an icon.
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

function safari() {
  if (process.env.PLAYWRIGHT_WEBKIT) return process.env.PLAYWRIGHT_WEBKIT
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const [newest] = readdirSync(cache)
    .filter((d) => d.startsWith('webkit-'))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  if (!newest) throw new Error(`no WebKit in ${cache}; install one with npx playwright install webkit`)
  return join(cache, newest, 'pw_run.sh')
}

const step = (what) => console.log(`ok  ${what}`)
const photo = async (name, width, height, background) => ({ name, mimeType: 'image/jpeg', buffer: await sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer() })
/// The main photo in [root] opens full screen by itself, and one of the
/// gallery's with the rest of it.
async function opensLarge(page, root) {
  const box = page.locator('.lightbox')
  for (const [photo, count] of [
    [page.locator(`${root} img[role=button]`).first(), ''],
    [page.locator(`${root} .gallery img[role=button]`).first(), '1 of 2'],
  ]) {
    await photo.scrollIntoViewIfNeeded()
    await photo.click()
    await box.waitFor()
    assert.equal((await box.innerText()).includes('1 of 2'), count !== '', `${root}: ${count || 'alone'}`)
    await page.keyboard.press('Escape')
    await box.waitFor({ state: 'detached' })
  }
}

const media = mkdtempSync(join(tmpdir(), 'schier-projects-check-'))
let database
let server
let browser
let webkitBrowser
try {
  mkdirSync(out, { recursive: true })
  database = await scratch('projects_check')
  const { sessionId } = await signedIn(database)
  const post = (n, title, image = '') =>
    database.rows(`INSERT INTO blog_posts (id, slug, title, content, image, published, date) VALUES ($1, $2, $3, 'The story of it, in as many words as it takes to go past the end of a line on any screen there is.', $4, true, now() - make_interval(days => $5))`, [`pst_check0000${n}`, title.toLowerCase().replaceAll(' ', '-'), title, image, n * 30])
  for (let n = 10; n < 30; n++) await post(n, `Story number ${n}`)
  await post(1, 'How the shelf went', '/static/images/social/default.png')
  server = await devServer({ DATABASE_URL: database.url, DIRECT_URL: database.url, RESEND_API_KEY: '', SENTRY_DSN: '', MCP_TOKEN: '', ASSETS_FALLBACK_URL: '', ASSETS_DIR: media })
  browser = await chromium.launch({ executablePath: headlessShell() })
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  await context.addCookies([{ name: 'sid', value: sessionId, url: server.base }])
  const page = await context.newPage()
  page.on('dialog', (d) => void d.accept())
  const shot = (name, options) => page.screenshot({ path: join(out, `${name}.png`), ...options })
  const project = async (slug = 'a-shelf') => (await database.rows('SELECT * FROM projects WHERE slug = $1', [slug]))[0]
  const ready = () => page.locator('.editor__cm .cm-content').waitFor()
  const saved = () => page.locator('.editor__actions .editor__save', { hasText: 'Saved' }).waitFor()
  const save = async () => {
    await page.keyboard.press('ControlOrMeta+s')
    await saved()
  }
  const type = (text) => page.keyboard.type(text)

  // ---------------------------------------------------------------------------
  // The usual build, in the editor

  await page.goto(`${server.base}/admin/projects`, { waitUntil: 'networkidle' })
  await page.getByRole('link', { name: 'New project' }).click()
  await ready()
  await page.fill('#i-title', 'A shelf')
  await page.locator('.cm-content').click()
  await type('A shelf for the hall.\n\n')
  // From the tray: the main photo by itself, then the rest as a gallery.
  const openTray = async () => {
    await page.locator('.editor__upload').click()
    await page.locator('.tray').waitFor()
  }
  const upload = async (files) => {
    const had = await page.locator('.tray__pick').count()
    await page.locator('.tray input[type=file]').setInputFiles(files)
    await page.waitForFunction((n) => document.querySelectorAll('.tray__pick').length === n && !document.querySelector('.tray__item--uploading'), had + files.length)
  }
  await openTray()
  await upload([await photo('main.jpg', 1600, 1200, '#8a5a33')])
  await page.locator('.tray__pick').first().click()
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('/media/images/a/'))
  await page.locator('.cm-content').click()
  await page.keyboard.press('ControlOrMeta+End')
  await type('\n\nIt is made of ash.\n\nThe brackets were the hard part.\n\n')
  await save()
  const { id } = await project()
  assert.match(page.url(), new RegExp(`/admin/edit/${id}$`))
  await openTray()
  await upload([await photo('one.jpg', 1000, 1400, '#33628a'), await photo('two.jpg', 1400, 1000, '#4e7a3a')])
  await page.locator('.tray').getByRole('button', { name: 'Select' }).click()
  for (const tile of (await page.locator('.tray__pick').all()).slice(1)) await tile.click()
  await page.locator('.tray').getByRole('button', { name: /gallery/i }).click()
  await page.locator('.gcard').waitFor()
  step('a shelf: an intro, a main photo, two paragraphs and a gallery of two')

  await page.locator('.editor__other > summary').click()
  await page.fill('#i-started', '2024-13')
  await page.getByText('is not a date').waitFor()
  await page.fill('#i-started', '2024-03')
  await page.getByText('Shown as Mar 2024').waitFor()
  await page.fill('.f-tags .editor__new-tag', 'furniture')
  await page.keyboard.press('Enter')
  assert.equal(await page.inputValue('#i-image'), '', 'nothing is featured by itself')
  const choices = page.locator('.editor__featured button')
  assert.equal(await choices.count(), 3)
  await choices.first().click()
  const main = await page.inputValue('#i-image')
  assert.match(main, /^\/media\/images\/a\/\d+\.jpg$/)
  assert.equal(await choices.first().getAttribute('aria-pressed'), 'true')
  await page.fill('#i-links', 'shelf went')
  await page.getByText('How the shelf went').click()
  await save()
  await page.waitForTimeout(900)
  const shown = () => page.locator(`.editor__preview img[src*="${main.slice('/media'.length)}"]`).count()
  assert.equal(await shown(), 1, 'the page would show it once')
  await shot('projects-editor')
  await page.locator('.editor__other > summary').click()
  await opensLarge(page, '.editor__preview')
  await page.locator('.editor__other > summary').click()
  let row = await project()
  assert.deepEqual([row.image, row.started, row.categories, row.published], [main, '2024-03', ['Furniture'], false])
  assert.match(row.content, new RegExp(`^A shelf for the hall\\.\\n\\n!\\[[^\\]]*\\]\\(${main}\\)\\n{2,}It is made of ash\\.\\n\\nThe brackets were the hard part\\.\\n\\n\`\`\`gallery\\n!\\[.*\\n!\\[.*\\n\`\`\``))
  assert.equal((await database.rows('SELECT 1 FROM media')).length, 3, 'three photos, three files')
  assert.equal((await database.rows('SELECT 1 FROM project_posts WHERE project_id = $1', [id])).length, 1)
  step('its main photo featured by pressing it, a date, a category and a post found by name: saved as a draft')

  // Again for none, and back.
  await choices.first().click()
  assert.equal(await page.inputValue('#i-image'), '')
  await choices.first().click()
  await page.locator('.editor__actions').getByRole('button', { name: 'Publish' }).click()
  await page.waitForFunction(() => document.querySelector('.editor__actions')?.textContent?.includes('Unpublish'))
  assert.equal((await project()).published, true)
  assert.equal((await database.rows('SELECT 1 FROM newsletter_sends')).length, 0)
  step('published from the editor, with nobody emailed')

  // What was typed is kept, and offered back.
  await page.fill('#i-title', 'A long shelf')
  await page.waitForTimeout(300)
  await page.reload({ waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Restore' }).click()
  assert.equal(await page.inputValue('#i-title'), 'A long shelf')
  await save()
  assert.equal((await project()).title, 'A long shelf')
  step('a change not saved was offered back')

  // From the post's side. One kept in the browser before there were links
  // says nothing of them, so it is not taken for a change.
  const postId = 'pst_check00001'
  await page.evaluate((id) => localStorage.setItem(`schierco:editor:${id}`, JSON.stringify({ at: Date.now(), fields: { title: 'How the shelf went', slug: 'how-the-shelf-went', content: 'The story of it, in as many words as it takes to go past the end of a line on any screen there is.', tags: [], image: '/static/images/social/default.png', summary: '', stage: '0', unlisted: false, accent: '' } })), postId)
  await page.goto(`${server.base}/admin/edit/${postId}`, { waitUntil: 'networkidle' })
  await ready()
  assert.equal(await page.locator('.editor__kept').count(), 0)
  await page.locator('.editor__other > summary').click()
  const links = page.locator('.f-links input[type=checkbox]')
  assert.deepEqual(await links.evaluateAll((all) => all.filter((one) => one.checked).map((one) => one.value)), ['a-shelf'])
  await page.locator('.f-links label', { hasText: 'Insomnia' }).click()
  await save()
  assert.deepEqual((await database.rows('SELECT p.slug FROM project_posts l JOIN projects p ON p.id = l.project_id WHERE l.post_id = $1 ORDER BY 1', [postId])).map((r) => r.slug), ['a-shelf', 'insomnia'])
  step('the post links back, and to another, from its own editor')

  // ---------------------------------------------------------------------------
  // The pages

  await database.rows(`INSERT INTO projects (id, slug, title, content, started, published) VALUES ('prj_check0000001', 'only-words', 'Only words, and a name long enough to go on to a second line of a phone', 'There is no photo of this one, so what is said of it has the whole width of the list, as far as any line of text goes here.', '2024', true)`)
  // One with an icon and a photo, and one with an icon and a long name.
  await database.rows(`UPDATE projects SET image = $1 WHERE slug = 'platform-pixels'`, [main])
  await database.rows(`UPDATE projects SET title = 'Insomnia, with a name long enough to go on to a second line of a phone, and of a computer too, where there are more letters to a line' WHERE slug = 'insomnia'`)
  const ICONS = { Yaak: [true, false], Kabook: [true, false], 'Platform Pixels': [true, true], Insomnia: [true, false], 'A long shelf': [false, true], 'Only words': [false, false] }
  webkitBrowser = await webkit.launch({ executablePath: safari() })
  for (const [engine, width, mode, thumb] of [
    ['chromium', 375, 'light', 72],
    ['chromium', 375, 'dark', 72],
    ['chromium', 1280, 'light', 102],
    ['chromium', 1280, 'dark', 102],
    ['webkit', 375, 'light', 72],
    ['webkit', 1280, 'light', 102],
  ]) {
    const visitor = await (engine === 'webkit' ? webkitBrowser : browser).newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, colorScheme: mode })
    const reader = await visitor.newPage()
    for (const [name, path] of Object.entries({ timeline: '/projects', furniture: '/projects?category=furniture', project: '/projects/a-shelf', words: '/projects/only-words', writing: '/blog/page/1', home: '/', post: '/blog/how-the-shelf-went' })) {
      await reader.goto(server.base + path, { waitUntil: 'networkidle' })
      const seen = await reader.evaluate(() => {
        const box = (el) => el.getBoundingClientRect()
        const lists = [...document.querySelectorAll('.post-list li')]
        const page = box(document.querySelector('main'))
        return {
          wide: document.documentElement.scrollWidth - innerWidth,
          lefts: [...new Set(lists.map((li) => Math.round(box(li.querySelector('h3')).left - page.left)))],
          thumbs: lists.flatMap((li) => (li.querySelector('.thumb img') ? [box(li.querySelector('.thumb img'))] : [])).map((b) => [Math.round(b.width), Math.round(b.height), Math.round(page.right - b.right)]),
          bare: lists.filter((li) => !li.querySelector('.thumb')).map((li) => Math.round(box(li).width - box(li.firstElementChild).width)),
          looks: [...document.querySelectorAll('.thumb, .thumb img')].every((el) => getComputedStyle(el).boxShadow === 'none' && getComputedStyle(el).borderTopWidth === '0px'),
        }
      })
      assert.ok(seen.wide <= 0, `${name} at ${width} is ${seen.wide}px too wide`)
      assert.ok(seen.lefts.every((left) => left === 0), `${name}: titles at ${seen.lefts}`)
      // rem is a sixteenth larger on a laptop (src/styles.css).
      for (const size of seen.thumbs) assert.deepEqual(size, [thumb, thumb, 0], `${name} at ${width}`)
      assert.ok(seen.bare.every((gap) => gap === 0), `${name}: text without a thumb is short by ${seen.bare}`)
      assert.ok(seen.looks)
      if (['timeline', 'writing', 'home'].includes(name)) assert.ok(seen.thumbs.length, `${name} has a thumb`)
      await reader.screenshot({ path: join(out, `projects-${name}-${width}-${mode}${engine === 'webkit' ? '-webkit' : ''}.png`), fullPage: true })
      if (name !== 'timeline') {
        assert.equal(await reader.locator('.post-list__icon').count(), 0, `${name}: icons are the timeline's`)
        continue
      }
      const lines = await reader.evaluate(() => {
        const box = (el) => el.getBoundingClientRect().toJSON()
        return [...document.querySelectorAll('.post-list li')].map((li) => {
          const h3 = li.querySelector('h3')
          const icon = h3.querySelector('.post-list__icon')
          const words = document.createRange()
          words.selectNodeContents(h3.querySelector('a').lastChild)
          const rects = [...words.getClientRects()].map((r) => r.toJSON())
          return {
            title: h3.innerText,
            left: box(h3).left,
            icon: icon && { ...box(icon), file: icon.naturalWidth },
            thumb: !!li.querySelector('.thumb'),
            first: rects[0],
            lines: new Set(rects.map((r) => Math.round(r.top))).size,
            leading: box(h3).height / parseFloat(getComputedStyle(h3).lineHeight),
            under: [...li.querySelectorAll('p')].map((p) => box(p).left),
          }
        })
      })
      for (const [title, [hasIcon, hasThumb]] of Object.entries(ICONS)) {
        const line = lines.find((l) => l.title.startsWith(title))
        const what = `${title} at ${width}, ${engine}: ${JSON.stringify(line)}`
        assert.deepEqual([!!line.icon, line.thumb], [hasIcon, hasThumb], what)
        assert.ok(line.under.length && line.under.every((left) => Math.abs(left - line.left) < 0.5), `its words at the margin: ${what}`)
        if (title === 'Insomnia') assert.ok(line.lines > 1, `its name wraps: ${what}`)
        if (!hasIcon) continue
        const { icon, first } = line
        assert.ok(icon.width >= 20 && icon.width <= 24 && icon.height === icon.width && icon.file === 64, `its icon's size: ${what}`)
        assert.ok(Math.abs(icon.left - line.left) < 0.5 && first.left - icon.right > 4 && first.left - icon.right < 12, `its icon just before its name: ${what}`)
        assert.ok(Math.abs((icon.top + icon.bottom) / 2 - (first.top + first.bottom) / 2) < 1.5, `its icon level with the first line: ${what}`)
        assert.ok(Math.abs(line.leading - line.lines) < 0.05, `its lines no taller for it: ${what}`)
      }
      const yaak = lines.find((l) => l.title.startsWith('Yaak')).icon
      step(`icons at ${width}, ${mode}, ${engine}: ${yaak.width.toFixed(1)}px, by the names of software alone`)
    }
    assert.equal(await reader.locator('.post-projects a').count(), 2)
    await visitor.close()
    step(`the pages at ${width}, ${mode}, ${engine}`)
  }

  // Filters are links, and the large view and gallery are the post page's.
  const visitor = await browser.newContext({ viewport: { width: 375, height: 800 } })
  const reader = await visitor.newPage()
  await reader.goto(`${server.base}/projects`, { waitUntil: 'networkidle' })
  await reader.locator('.filters').getByRole('link', { name: 'Furniture' }).click()
  await reader.waitForURL(/category=furniture/)
  assert.deepEqual(await reader.locator('.post-list h3').allInnerTexts(), ['A long shelf'])
  await reader.locator('.post-list .thumb').click()
  await reader.waitForURL(/\/projects\/a-shelf$/)
  assert.equal(await reader.locator('.gallery__item').count(), 2)
  await opensLarge(reader, '.blog-post')
  // Some of the gallery's next photo shows at the side.
  const [first, next] = await reader.locator('.gallery__item').evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()))
  assert.ok(first.width < 375 - 40 && next.left < 375 - 15, `the next photo shows: ${first.width} wide, the next at ${next.left}`)
  await reader.goto(`${server.base}/projects/yaak`, { waitUntil: 'networkidle' })
  assert.equal(await reader.locator('.thumb img[role=button]').count(), 0, 'an icon does not open large')
  await visitor.close()
  step('a category, then a project by its thumb, its photo large alone, and its gallery large together')
} finally {
  await browser?.close()
  await webkitBrowser?.close()
  server?.stop()
  await database?.drop()
  rmSync(media, { recursive: true, force: true })
}
