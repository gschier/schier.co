#!/usr/bin/env node
// The newsletter's signup, confirm and unsubscribe in a real browser
// (BRIEF.md, Newsletter protection):
//
//   nice -n 10 node scripts/signup-check.mjs [port]
//
// Copies the local database (schierco on the compose Postgres, port 5439)
// into a throwaway one, runs the migrations on the copy and starts a dev
// server over it on [port] (default 3200), with no RESEND_API_KEY, so email
// is written to the server's log, and with Cloudflare's Turnstile test keys
// (a widget that passes unseen, and a secret that always passes), so the
// real script and siteverify are used without a real key. Greg's local
// database is only read.
//
// On a post's page it checks nothing of Cloudflare's is requested when the
// page loads, and that Turnstile's script is once the subscription form is
// focused. It signs up a throwaway address, reads the confirmation link
// from the server's log, opens it (the address still pending), presses
// Confirm and sees the confirmed page; then opens the unsubscribe page and
// presses Unsubscribe. Screenshots go to SHOTS_DIR (default shots/,
// gitignored). The server, the browser and the copy are removed however the
// run ends.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import pg from 'pg'
import { chromium } from 'playwright-core'

const [PORT = '3200'] = process.argv.slice(2)
const BASE = `http://localhost:${PORT}`
const root = new URL('..', import.meta.url).pathname
const out = resolve(root, process.env.SHOTS_DIR || 'shots')
const CONTAINER = 'schierco-web-db-1'
const COPY = `sc_signup_check_${process.pid}`
const SERVER = 'postgresql://schierco:schierco@localhost:5439'
const COPY_URL = `${SERVER}/${COPY}`
/// Cloudflare's test keys (https://developers.cloudflare.com/turnstile/troubleshooting/testing/).
const TURNSTILE = { TURNSTILE_SITE_KEY: '1x00000000000000000000BB', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' }
const ADDRESS = `signup-check-${Date.now()}@example.com`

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

const admin = new pg.Client({ connectionString: `${SERVER}/postgres` })
let server
let browser
let db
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
  await admin.connect()
  await admin.query(`CREATE DATABASE ${COPY}`)
  execFileSync('docker', ['exec', CONTAINER, 'sh', '-c', `pg_dump -U schierco -d schierco | psql -q -U schierco -d ${COPY} >/dev/null`], { stdio: 'inherit' })
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: root, env: { ...process.env, DATABASE_URL: COPY_URL, DIRECT_URL: COPY_URL }, stdio: 'ignore' })
  db = new pg.Client({ connectionString: COPY_URL })
  db.on('error', () => {})
  await db.connect()
  const row = async () => (await db.query('SELECT id, pending, unsubscribed, confirmed_at FROM newsletter_subscribers WHERE email = $1', [ADDRESS])).rows[0]
  const [{ count: before }] = (await db.query('SELECT count(*)::int AS count FROM newsletter_subscribers WHERE NOT pending AND NOT unsubscribed AND suppressed_at IS NULL')).rows
  console.log(`copy of the local database: ${before} confirmed subscribers after the migration`)

  server = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'dev', '--port', PORT, '--strictPort'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: COPY_URL, DIRECT_URL: COPY_URL, BASE_URL: BASE, RESEND_API_KEY: '', ...TURNSTILE },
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

  // A post's page: the form is at the end, far below the fold.
  const [{ slug }] = (await db.query(`SELECT slug FROM blog_posts WHERE published AND NOT unlisted AND length(content) > 4000 ORDER BY date DESC LIMIT 1`)).rows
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

  const link = new RegExp(`${BASE}/newsletter/confirm/[A-Za-z0-9_-]+`).exec(log)?.[0]
  assert.ok(link, `no confirmation link in the log:\n${log.slice(-2000)}`)
  console.log(`the confirmation email, from the server's log: ${log.match(/email not sent \(no RESEND_API_KEY\), to [^\n]*/)?.[0]}`)
  await page.goto(link)
  assert.match(await page.locator('h1').innerText(), /Confirm your subscription/)
  await page.screenshot({ path: join(out, 'signup-4-confirm-page.png') })
  assert.equal((await row())?.pending, true, 'opening the link confirmed nothing')
  console.log('opened the link: the Confirm page, still pending')

  await Promise.all([page.waitForURL(`${BASE}/newsletter/confirmed`), page.getByRole('button', { name: 'Confirm' }).click()])
  assert.match(await page.locator('h1').innerText(), /Subscribed/)
  await page.screenshot({ path: join(out, 'signup-5-confirmed.png') })
  const confirmed = await row()
  assert.equal(confirmed.pending, false)
  assert.ok(confirmed.confirmed_at)
  console.log('pressed Confirm: the confirmed page, and the address is on the list')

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
  await db?.end().catch(() => {})
  await browser?.close().catch(() => {})
  server?.kill('SIGTERM')
  await new Promise((r) => setTimeout(r, 500))
  await admin.query(`DROP DATABASE IF EXISTS ${COPY} WITH (FORCE)`).catch((e) => console.error(`could not drop ${COPY}: ${e.message}`))
  await admin.end().catch(() => {})
}
