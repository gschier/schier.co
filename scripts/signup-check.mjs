#!/usr/bin/env node
// The newsletter's signup, one-click confirm and unsubscribe in a real
// browser (BRIEF.md, Newsletter protection):
//
//   nice -n 10 node scripts/signup-check.mjs [port]
//
// Creates a scratch database with a sample post and starts a dev
// server over it on [port] (default 3200), with no RESEND_API_KEY, so email
// is written to the server's log, and with Cloudflare's Turnstile test keys
// (a widget that passes unseen, and a secret that always passes), so the
// real script and siteverify are used without a real key. The test-only
// preload supplies the action omitted by the dummy secret.
//
// Checks:
// - Post page loads nothing from Cloudflare; focusing the signup form does.
// - Signing up lands on /newsletter/thanks with the address pending.
// - Plain GET, HEAD, prefetch, a missing-token POST and a no-JS browser visit
//   all leave the address pending (and no-JS shows clear guidance).
// - Script load failure shows accessible feedback and a working Try again
//   button that runs a fresh Turnstile check and confirms once.
// - Reopening a used confirmation link shows "This link no longer works".
// - Opening a fresh confirmation link in an active browser confirms
//   automatically with zero extra clicks and redirects to Subscribed!.
// - Unsubscribe keeps the existing button flow unchanged.
//
// Screenshots go to SHOTS_DIR (default shots/, gitignored). The server, the
// browser and the database are removed however the run ends.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { scratch } from '../test/help.ts'

const [PORT = '3200'] = process.argv.slice(2)
const BASE = `http://localhost:${PORT}`
const root = new URL('..', import.meta.url).pathname
const out = resolve(root, process.env.SHOTS_DIR || 'shots')
/// Cloudflare's test keys (https://developers.cloudflare.com/turnstile/troubleshooting/testing/).
const TURNSTILE = { TURNSTILE_SITE_KEY: '1x00000000000000000000BB', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' }
const STAMP = Date.now()
const ADDRESS = `signup-check-${STAMP}@example.com`
const ADDRESS_AUTO = `signup-auto-${STAMP}@example.com`

function headlessShell() {
  if (process.env.PLAYWRIGHT_HEADLESS_SHELL) return process.env.PLAYWRIGHT_HEADLESS_SHELL
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  const builds = readdirSync(cache)
    .filter((d) => d.startsWith('chromium_headless_shell-'))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  if (!builds.length) throw new Error(`no headless shell in ${cache}; install one with npx playwright install chromium-headless-shell`)
  const dir = join(cache, builds[0])
  const arch = readdirSync(dir).find((d) => d.startsWith('chrome-headless-shell-'))
  return join(dir, arch, 'chrome-headless-shell')
}

let server
let browser
let database
let log = ''

try {
  mkdirSync(out, { recursive: true })
  // Another server on the port would answer in place of this one's, over
  // another database; stop rather than browse it.
  const taken = await fetch(`${BASE}/debug/health`).then(
    () => true,
    () => false,
  )
  if (taken) throw new Error(`port ${PORT} is taken; pass another: node scripts/signup-check.mjs <port>`)
  database = await scratch('signup_check')
  const { db, url } = database
  const slug = 'signup-check'
  await db.query("INSERT INTO blog_posts (id, slug, title, content, published, image) VALUES ($1, $2, $3, $4, true, '')",
    ['pst_signupcheck', slug, 'Newsletter signup', 'A sample post for checking the signup form below the fold.\n\n'.repeat(60)])
  const row = async (email = ADDRESS) =>
    (await db.query('SELECT id, pending, unsubscribed, confirmed_at FROM newsletter_subscribers WHERE email = $1', [email])).rows[0]

  server = spawn(process.execPath, ['--import', './test/signup-turnstile.mjs', join(root, 'node_modules/vite/bin/vite.js'), 'dev', '--port', PORT, '--strictPort'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url, BASE_URL: BASE, RESEND_API_KEY: '', SENTRY_DSN: '', VITE_OPENPANEL_CLIENT_ID: '', ...TURNSTILE },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout.on('data', (d) => (log += d))
  server.stderr.on('data', (d) => (log += d))
  let exited = false
  server.on('exit', () => (exited = true))
  const deadline = Date.now() + 60_000
  for (;;) {
    if (exited) throw new Error(`the dev server stopped:\n${log}`)
    try {
      if ((await fetch(`${BASE}/debug/health`)).ok) break
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) throw new Error(`the dev server did not start:\n${log}`)
    await new Promise((r) => setTimeout(r, 250))
  }

  browser = await chromium.launch({ executablePath: headlessShell() })
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  const cloudflare = []
  page.on('request', (r) => r.url().includes('challenges.cloudflare.com') && cloudflare.push(r.url()))

  // 1. A post's page: the form is at the end, far below the fold.
  await page.goto(`${BASE}/blog/${slug}`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(1500)
  assert.deepEqual(cloudflare, [], `nothing of Cloudflare's on load: ${cloudflare.join(', ')}`)
  console.log(`/blog/${slug}: loaded, nothing requested from challenges.cloudflare.com`)
  await page.screenshot({ path: join(out, 'signup-1-post-loaded.png') })

  const email = page.locator('.subscription-form-wrapper #subscription-email')
  await Promise.all([page.waitForRequest((r) => r.url().startsWith('https://challenges.cloudflare.com/turnstile/v0/api.js'), { timeout: 15_000 }), email.focus()])
  console.log(`focused the form: Turnstile's script requested (${cloudflare[0]})`)
  await email.fill(ADDRESS)
  await page.screenshot({ path: join(out, 'signup-2-form-focused.png') })

  await Promise.all([page.waitForURL(`${BASE}/newsletter/thanks`, { timeout: 30_000 }), page.locator('.subscription-form-wrapper button.btn').click()])
  assert.match(await page.locator('h1').innerText(), /Check your email/)
  await page.screenshot({ path: join(out, 'signup-3-thanks.png') })
  assert.equal((await row())?.pending, true)
  console.log('subscribed: the thanks page, and the address is pending')

  const links = () => [...log.matchAll(new RegExp(`${BASE}/newsletter/confirm/[A-Za-z0-9_-]+`, 'g'))].map((m) => m[0])
  const link = links().at(-1)
  assert.ok(link, 'no confirmation link in the log')

  // 2. Plain GET, HEAD, prefetch and missing-token POST leave the address pending.
  const plainGet = await fetch(link, { redirect: 'manual' })
  const plainHtml = await plainGet.text()
  assert.equal(plainGet.status, 200)
  assert.equal(plainGet.headers.get('cache-control'), 'no-store')
  assert.equal(plainGet.headers.get('referrer-policy'), 'strict-origin')
  assert.match(plainHtml, /Confirming your subscription…/)
  assert.match(plainHtml, /JavaScript is required/)
  assert.ok(!plainHtml.includes(ADDRESS))
  assert.equal((await row())?.pending, true, 'plain GET leaves address pending')

  const headRes = await fetch(link, { method: 'HEAD', redirect: 'manual' })
  assert.equal(headRes.status, 200)
  assert.equal((await row())?.pending, true, 'HEAD leaves address pending')

  const prefetchRes = await fetch(link, { headers: { purpose: 'prefetch', 'sec-purpose': 'prefetch' }, redirect: 'manual' })
  assert.equal(prefetchRes.status, 200)
  assert.equal((await row())?.pending, true, 'prefetch leaves address pending')

  const missingPost = await fetch(link, {
    method: 'POST',
    headers: { origin: BASE, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: '',
  })
  assert.equal(missingPost.status, 403)
  assert.equal((await row())?.pending, true, 'missing Turnstile token leaves link usable')
  console.log('plain GET, HEAD, prefetch and missing-token POST all left the address pending')

  // 3. JavaScript disabled: shows clear noscript guidance and leaves address pending.
  const noJsCtx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 860 } })
  try {
    const noJsPage = await noJsCtx.newPage()
    await noJsPage.goto(link)
    assert.match(await noJsPage.locator('main').innerText(), /JavaScript is required/)
    await noJsPage.screenshot({ path: join(out, 'signup-4a-confirm-nojs.png') })
    assert.equal((await row())?.pending, true, 'no-JS visit left address pending')
    console.log('no-JS visit: clear noscript guidance shown, still pending')
  } finally {
    await noJsCtx.close()
  }

  // Simulate an interactive timeout, a late callback and a double callback
  // before trying the real widget. An empty response must fail on the server.
  const interactive = await browser.newPage()
  let attempts = 0
  interactive.on('request', (r) => {
    if (r.method() === 'POST' && r.url() === link) attempts++
  })
  await interactive.addInitScript(() => {
    window.widgets = []
    window.turnstile = {
      render(container, options) {
        options['before-interactive-callback']()
        window.widgets.push(options)
        container.textContent = 'Challenge ' + window.widgets.length
        return String(window.widgets.length)
      },
      remove() {},
    }
  })
  await interactive.goto(link)
  await interactive.getByText('Challenge 1').waitFor()
  assert.equal(interactive.url(), BASE + '/newsletter/thanks')
  assert.equal(await interactive.evaluate(() => window.widgets[0].action), 'newsletter-confirm')
  await interactive.evaluate(() => window.widgets[0]['timeout-callback']())
  await interactive.getByRole('button', { name: 'Try again' }).click()
  await interactive.getByText('Challenge 2').waitFor()
  await interactive.evaluate(() => {
    window.widgets[0].callback('late')
    window.widgets[1].callback('')
    window.widgets[1].callback('duplicate')
  })
  await interactive.getByRole('alert').waitFor()
  assert.equal(attempts, 1)
  assert.equal((await row()).pending, true)
  await interactive.close()
  console.log('interactive timeout, retry and duplicate callbacks left the address pending')

  // A blocked script can be retried with a fresh widget.
  const confirmPosts = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url() === link) confirmPosts.push(r)
  })
  const blockTurnstile = (route) => route.abort('failed')
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', blockTurnstile)
  await page.goto(link)
  await page.locator('[role="alert"]').waitFor({ state: 'visible', timeout: 15_000 })
  assert.match(await page.locator('[role="alert"]').innerText(), /Verification failed/)
  await page.screenshot({ path: join(out, 'signup-4b-confirm-error.png') })
  assert.equal((await row())?.pending, true, 'script failure left link usable')
  assert.equal(confirmPosts.length, 0)
  console.log('blocked Turnstile script: accessible error and Try again shown, still pending')

  await page.unroute('https://challenges.cloudflare.com/turnstile/v0/api.js*', blockTurnstile)
  await Promise.all([page.waitForURL(`${BASE}/newsletter/confirmed`, { timeout: 30_000 }), page.getByRole('button', { name: 'Try again' }).click()])
  assert.match(await page.locator('h1').innerText(), /Subscribed!/)
  await page.screenshot({ path: join(out, 'signup-5-confirmed.png') })
  const confirmed = await row()
  assert.equal(confirmed.pending, false)
  assert.ok(confirmed.confirmed_at)
  assert.equal(confirmPosts.length, 1, 'exactly one confirmation POST')
  console.log('clicked Try again: fresh Turnstile succeeded, confirmed once, redirected to Subscribed!')

  // 5. Reopening the used link shows "This link no longer works" and sends no POST.
  await page.goto(link)
  assert.match(await page.locator('h1').innerText(), /This link no longer works/)
  await page.screenshot({ path: join(out, 'signup-5b-reused.png') })
  assert.equal(confirmPosts.length, 1)
  console.log('reused confirmation link: shows "This link no longer works"')

  // 6. Happy-path one-click automatic confirmation in browser (zero extra clicks).
  await page.goto(`${BASE}/newsletter`)
  await page.locator('[name="cf-turnstile-response"]').waitFor({ state: 'attached' })
  await page.locator('#subscription-email').fill(ADDRESS_AUTO)
  await Promise.all([page.waitForURL(`${BASE}/newsletter/thanks`, { timeout: 30_000 }), page.locator('.subscription-form button.btn').click()])
  assert.equal((await row(ADDRESS_AUTO))?.pending, true)
  const autoLink = links().at(-1)
  assert.ok(autoLink && autoLink !== link, 'second confirmation link in log')
  const autoPosts = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url() === autoLink) autoPosts.push(r)
  })
  await Promise.all([page.waitForURL(`${BASE}/newsletter/confirmed`, { timeout: 30_000 }), page.goto(autoLink)])
  assert.match(await page.locator('h1').innerText(), /Subscribed!/)
  const confirmedAuto = await row(ADDRESS_AUTO)
  assert.equal(confirmedAuto.pending, false)
  assert.ok(confirmedAuto.confirmed_at)
  assert.equal(autoPosts.length, 1, 'exactly one POST on automatic confirmation')
  for (const request of [...confirmPosts, ...autoPosts]) {
    assert.equal(await request.headerValue('referer'), BASE + '/')
    assert.ok(new URLSearchParams(request.postData()).get('cf-turnstile-response'))
  }
  console.log('opened a fresh link: automatically confirmed with zero clicks and redirected to Subscribed!')

  // 7. Unsubscribe stays unchanged.
  await page.goto(`${BASE}/newsletter/unsubscribe/${confirmed.id}`)
  assert.match(await page.locator('h1').innerText(), /^Unsubscribe$/)
  await page.screenshot({ path: join(out, 'signup-6-unsubscribe-page.png') })
  assert.equal((await row()).unsubscribed, false, 'opening the link unsubscribed no one')
  await page.getByRole('button', { name: 'Unsubscribe' }).click()
  await page.waitForSelector('h1:text-is("Unsubscribed")')
  await page.screenshot({ path: join(out, 'signup-7-unsubscribed.png') })
  assert.equal((await row()).unsubscribed, true)
  console.log('opened the unsubscribe link: the button page; pressed it: unsubscribed')

  console.log('signup check passed')
} finally {
  await browser?.close().catch(() => {})
  if (server?.pid && server.exitCode === null && !server.signalCode) {
    const stopped = new Promise((resolve) => server.once('exit', resolve))
    server.kill('SIGTERM')
    const timeout = setTimeout(() => server.kill('SIGKILL'), 5000)
    await stopped
    clearTimeout(timeout)
  }
  await database?.drop()
}
