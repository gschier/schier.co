#!/usr/bin/env node
// An isolated copy of the site for the app to be tried against:
//
//   nice -n 10 node native/scripts/local-site.mjs [--port 3217]
//
// A dev server on a scratch database it makes and drops (never the compose
// one), with a scratch media folder, a few test posts, three test
// subscribers, two widgets and one owner to sign in as (printed). Email is
// stubbed: no-outside.mjs writes what would be sent to outbox.jsonl and
// refuses every request that would leave this computer. Runs until stopped
// (Ctrl-C or SIGTERM), then takes all of it away.
//
// The widgets are hello@1, built from widgets/hello and checked against the
// hash in widgets/manifest.json, and dial, which exists only here, with two
// versions whose settings differ, to try a widget that has moved on.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import bcrypt from 'bcryptjs'
import { contentHash } from '../../scripts/widget-publish.mjs'
import { root, scratch } from '../../test/help.ts'

const at = process.argv.indexOf('--port')
const port = Number(at > 0 ? process.argv[at + 1] : 3217)
const base = process.env.LOCAL_SITE_BASE ?? `http://localhost:${port}`
const OWNER = { email: 'owner@example.invalid', password: 'local-only' }

const folder = mkdtempSync(join(tmpdir(), 'schier-app-site-'))
const media = join(folder, 'media')
const widgets = join(folder, 'widgets')
const outbox = join(folder, 'outbox.jsonl')
mkdirSync(media)
mkdirSync(widgets)
writeFileSync(outbox, '')

const manifest = JSON.parse(readFileSync(join(root, 'widgets/manifest.json'), 'utf8'))

/// A widget's module where the site's directory storage keeps it
/// (src/server/storage.ts), with its type beside the tree.
function publish(name, version, body) {
  const key = `widgets/${name}/${version}/index.js`
  mkdirSync(dirname(join(media, key)), { recursive: true })
  writeFileSync(join(media, key), body)
  mkdirSync(dirname(join(media, '.meta', key)), { recursive: true })
  writeFileSync(join(media, '.meta', `${key}.json`), JSON.stringify({ contentType: 'text/javascript; charset=utf-8' }))
}

// A picture wider than a phone, for a test to put in a post.
mkdirSync(join(media, 'images/a'), { recursive: true })
cpSync(join(root, 'public/static/images/social/default.png'), join(media, 'images/a/wide.png'))

// hello@1, the published one.
const hello = join(root, 'widgets/hello')
if (!existsSync(join(hello, 'dist/index.js'))) {
  execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: hello, stdio: 'ignore' })
  execFileSync('npm', ['run', 'build'], { cwd: hello, stdio: 'ignore' })
}
const built = readFileSync(join(hello, 'dist/index.js'))
const same = contentHash([{ path: 'index.js', body: built }]) === manifest.hello.versions[0].hash
publish('hello', 1, built)

// dial@1 and dial@2: every kind of setting, a unit, a fractional step and
// more options than fit a segmented control. Version 2 renames one setting,
// narrows another and adds one.
const dial = (version) => `
export const mount = (element, { props }) => {
  const root = document.createElement('div')
  root.style.cssText = 'padding:16px;text-align:center;color:var(--gray-800,#333)'
  const out = document.createElement('p')
  const face = document.createElement('input')
  face.type = 'range'; face.min = 0; face.max = 100; face.style.width = '80%'
  face.setAttribute('aria-label', 'Dial')
  let current = props
  const draw = () => { out.textContent = 'dial v${version}: ' + current.${version === 1 ? 'label' : 'title'} + ' ' + face.value + ' (' + current.scale + ', ' + current.speed + '×)' }
  face.addEventListener('input', draw)
  root.append(out, face); element.append(root); draw()
  return { update(next) { current = next; draw() }, destroy() { root.remove() } }
}
`
const dialJson = (version) => ({
  id: 'dial',
  name: 'Dial',
  description: 'A dial to turn, for trying settings out.',
  build: { command: 'true', output: 'dist' },
  size: { height: 120 },
  props: [
    { key: version === 1 ? 'label' : 'title', label: 'Label', help: 'What the dial measures.', type: 'string', default: 'Heat' },
    { key: 'speed', label: 'Speed', type: 'number', default: 1.5, min: 0.5, max: version === 1 ? 10 : 4, step: 0.5, unit: '×' },
    {
      key: 'scale',
      label: 'Scale',
      help: 'How the marks are spaced.',
      type: 'enum',
      default: 'linear',
      options: ['linear', 'logarithmic', 'square-root', 'exponential', 'quadratic'].map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1).replace('-', ' ') })),
    },
    ...(version === 2 ? [{ key: 'snap', label: 'Snap to marks', type: 'boolean', default: false }] : []),
  ],
})
manifest.dial = {
  versions: [1, 2].map((version) => {
    publish('dial', version, dial(version))
    return { version, date: '2026-12-01T00:00:00.000Z', files: [{ path: 'index.js', size: 1, type: 'text/javascript; charset=utf-8' }], hash: 'sha256-local', widget: dialJson(version) }
  }),
}
writeFileSync(join(widgets, 'manifest.json'), JSON.stringify(manifest, null, 2))

const s = await scratch(`app${port}`)
let server
let stopping = false
async function stop(code = 0) {
  if (stopping) return
  stopping = true
  if (server && server.exitCode === null) {
    server.kill('SIGTERM')
    await new Promise((done) => {
      server.once('exit', done)
      setTimeout(done, 5000)
    })
  }
  await s.drop()
  if (process.env.KEEP_OUTBOX) cpSync(outbox, process.env.KEEP_OUTBOX)
  rmSync(folder, { recursive: true, force: true })
  process.exit(code)
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void stop())

try {
  await s.rows('INSERT INTO users (id, email, name, password_hash, owner) VALUES ($1, $2, $3, $4, true)', ['usr_local0000001', OWNER.email, 'Local owner', await bcrypt.hash(OWNER.password, 4)])
  for (const [n, state] of ['ada', 'grace', 'edsger'].entries())
    await s.rows('INSERT INTO newsletter_subscribers (id, email, name, unsubscribed) VALUES ($1, $2, $3, $4)', [`sub_local000000${n}`, `${state}@example.invalid`, state, n === 2])

  const post = (n, { title, slug, content, published = true, days = n * 40, tags = [], summary = '' }) =>
    s.rows(
      `INSERT INTO blog_posts (id, user_id, title, slug, content, image, published, date, edited_at, updated_at, tags, summary)
       VALUES ($1, 'usr_local0000001', $2, $3, $4, '', $5, now() - make_interval(days => $6), now() - make_interval(days => $6), now() - make_interval(days => $6), $7, $8)`,
      [`pst_local000000${n}`, title, slug, content, published, days, tags, summary],
    )
  await post(1, {
    title: 'A Workbench in a Weekend',
    slug: 'a-workbench-in-a-weekend',
    tags: ['woodworking'],
    content:
      'I needed somewhere flat to work, so I built it out of construction lumber.\n\n<!--more-->\n\n## The plan\n\nTwo sheets of plywood and **eight** 2x4s, with a *little* glue.\n\n- Cut the legs\n- Square the frame\n  - Check it twice\n- Screw it together\n\n> Measure twice, buy extra lumber.\n\n```widget hello@1\ncount: 7\nshape: dots\n```\n\n## What I would change\n\nCasters. The `casters` were always going to happen.\n',
  })
  await post(2, {
    title: 'Older Than Markdown',
    slug: 'older-than-markdown',
    tags: ['web'],
    content:
      'A post from the old site, with raw HTML in it.\n\n<div class="note">This block is <b>HTML</b>, kept as written.</div>\n\nTerm[^1] with a footnote.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[^1]: The note.\n',
  })
  await post(3, { title: 'Counting Things in SQL', slug: 'counting-things-in-sql', tags: ['sql', 'databases'], content: 'Counting is harder than it looks.\n\n```sql\nSELECT count(*) FROM things;\n```\n' })
  await post(4, { title: 'A Draft Written on the Web', slug: 'a-draft-written-on-the-web', published: false, days: 2, content: 'Started at my desk.\n\n## Next\n\n- One\n- Two\n' })
  await post(5, { title: 'A Draft With HTML', slug: 'a-draft-with-html', published: false, days: 5, content: '<aside>Not something the app writes.</aside>\n\nBut it can show it.\n' })

  // Their first versions, as the migration makes them of the posts it finds.
  const migration = readFileSync(join(root, 'prisma/migrations/20261228180000_post_revisions/migration.sql'), 'utf8')
  await s.db.query(migration.slice(migration.indexOf('INSERT INTO "post_revisions"')))

  // For the UI tests, on the next port: someone else at the web editor, for
  // when a post changes in two places (/edit?slug=...&content=...&accent=...,
  // either left out to leave it); what the site has, past the app
  // (/post?slug=...) and how many files it has been sent (/files); and the
  // site going away and coming back (/off, /on).
  const answers = {
    '/edit': async (asked) => (await s.rows('UPDATE blog_posts SET content = coalesce($2, content), accent = coalesce($3, accent), updated_at = now(), edited_at = CASE WHEN $2::text IS NULL THEN edited_at ELSE now() END WHERE slug = $1 RETURNING id', [asked.get('slug'), asked.get('content'), asked.get('accent')]))[0],
    '/post': async (asked) => (await s.rows('SELECT title, content, accent, published, (SELECT count(*)::int FROM post_revisions r WHERE r.post_id = p.id) AS versions FROM blog_posts p WHERE slug = $1', [asked.get('slug')]))[0],
    '/files': async () => (await s.rows('SELECT count(*)::int AS files FROM media'))[0],
    '/off': async () => {
      isOff = true
      const gone = new Promise((done) => server.once('exit', done))
      server.kill('SIGKILL')
      await gone
      return {}
    },
    '/on': async () => {
      if (isOff) {
        start()
        await up()
        isOff = false
      }
      return {}
    },
    // And a project (/project?slug=...), with the posts about it and how many
    // files the site has been sent.
    '/project': async (asked) =>
      (
        await s.rows(
          `SELECT title, content, image, categories, started, ongoing, status, revenue, published,
                  ARRAY(SELECT b.slug FROM project_posts l JOIN blog_posts b ON b.id = l.post_id WHERE l.project_id = p.id ORDER BY 1) AS posts,
                  (SELECT count(*)::int FROM media) AS files, (SELECT count(*)::int FROM blog_posts) AS blog
             FROM projects p WHERE slug = $1`,
          [asked.get('slug')],
        )
      )[0],
  }
  createServer((request, response) => {
    const asked = new URL(request.url, 'http://localhost')
    Promise.resolve(answers[asked.pathname]?.(asked.searchParams)).then(
      (found) => response.writeHead(found ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(found ?? null)),
      () => response.writeHead(500).end(),
    )
  }).listen(port + 1, '127.0.0.1')

  let isOff = false
  const start = () => {
    server = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'dev', '--port', String(port), '--strictPort'], {
      cwd: root,
      env: {
        ...process.env,
        BASE_URL: base,
        DATABASE_URL: s.url,
        DIRECT_URL: s.url,
        ASSETS_DIR: media,
        ASSETS_FALLBACK_URL: '',
        WIDGETS_DIR: widgets,
        MCP_TOKEN: '',
        MCP_OAUTH: 'enable',
        OUTBOX: outbox,
        // A key no one has: with it the site counts email as set up, and
        // no-outside.mjs keeps every send here. NO_MAIL=1 leaves it out.
        RESEND_API_KEY: process.env.NO_MAIL ? '' : 'local-stub',
        AWS_ENDPOINT_URL: '',
        AWS_ACCESS_KEY_ID: '',
        AWS_SECRET_ACCESS_KEY: '',
        AWS_S3_BUCKET_NAME: '',
        SENTRY_DSN: '',
        TURNSTILE_SITE_KEY: '',
        TURNSTILE_SECRET_KEY: '',
        NODE_OPTIONS: `--import ${new URL('./no-outside.mjs', import.meta.url).href}`,
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    })
    server.once('exit', (code) => isOff || void stop(code ?? 1))
  }
  const up = async () => {
    const deadline = Date.now() + 90_000
    while (!(await fetch(`http://localhost:${port}/debug/health`).then((r) => r.ok, () => false))) {
      assert.ok(Date.now() < deadline, 'the site did not start')
      await new Promise((r) => setTimeout(r, 300))
    }
  }
  start()
  await up()
  // The site registers ten apps an hour from one address, which trying
  // sign-in out passes quickly: here, they were all registered yesterday.
  setInterval(() => void s.rows("UPDATE oauth_clients SET created_at = created_at - interval '1 day' WHERE created_at > now() - interval '1 hour'").catch(() => {}), 3000).unref()
  console.log(`\nlocal site: ${base}\nsign in as: ${OWNER.email} / ${OWNER.password}\nemails go to: ${outbox}\nhello@1 is ${same ? 'the published build' : 'a local build (its hash is not the manifest’s)'}\nready`)
} catch (error) {
  console.error(error)
  await stop(1)
}
