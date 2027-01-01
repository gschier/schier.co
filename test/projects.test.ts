// Things I've made (BRIEF.md): projects, the timeline and the links between
// projects and posts.
//   node --test test/projects.test.ts
//
// Over scratch databases it makes and drops, with a RecordingMailer in place
// of Resend and storage in a scratch directory:
// - the migration of the software that was written into the page, and that
//   running it again changes nothing;
// - a backlog added as it is meant to be, over the MCP alone, through the
//   SDK's own client; and the same things from the editor's functions;
// - what readers are shown, and are not, from the pages of a dev server;
// - that none of it touches a post, the feed or the newsletter.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import sharp from 'sharp'
import { compareMade, madeLabel, madeProblem, type Made } from '../src/lib/made.ts'
import { devServer, handler, scratch, signedIn, site, sql, TINY_PNG, type Handler } from './help.ts'

type Editor = typeof import('../src/server/editor.ts')
type Mail = typeof import('../src/server/mail.ts')
type Projects = typeof import('../src/server/projects.ts')
type Posts = typeof import('../src/server/posts.ts')

const SOFTWARE = '20261231230100_projects_software'

let s: Awaited<ReturnType<typeof scratch>>
let app: Awaited<ReturnType<typeof site>>
let editor: Editor
let mail: Mail
let projects: Projects
let posts: Posts
let client: Client
let put: Handler
let upload: Handler
let recorder: InstanceType<Mail['RecordingMailer']>
let assets: string
let cookie = ''
const saved = { token: process.env.MCP_TOKEN, assets: process.env.ASSETS_DIR, base: process.env.BASE_URL }

before(async () => {
  delete process.env.RESEND_API_KEY
  delete process.env.ASSETS_FALLBACK_URL
  for (const k of ['AWS_ENDPOINT_URL', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_S3_BUCKET_NAME']) delete process.env[k]
  assets = await mkdtemp(join(tmpdir(), 'sc-projects-media-'))
  Object.assign(process.env, { ASSETS_DIR: assets, BASE_URL: 'https://schier.test', MCP_TOKEN: 'projects-test' })
  s = await scratch('projects')
  cookie = (await signedIn(s)).cookie
  app = await site(s.url)
  editor = await app.load<Editor>('/src/server/editor.ts')
  mail = await app.load<Mail>('/src/server/mail.ts')
  projects = await app.load<Projects>('/src/server/projects.ts')
  posts = await app.load<Posts>('/src/server/posts.ts')
  put = await handler(app.load, '/src/routes/api/upload/image.ts', 'PUT')
  upload = await handler(app.load, '/src/routes/api/admin/upload.ts', 'POST')
  recorder = new mail.RecordingMailer()
  mail.setMailer(recorder)
  const { createAdminServer } = await app.load<typeof import('../src/server/mcp/server.ts')>('/src/server/mcp/server.ts')
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await createAdminServer().connect(serverSide)
  client = new Client({ name: 'test', version: '0.0.0' })
  await client.connect(clientSide)
})

after(async () => {
  for (const [name, value] of Object.entries({ MCP_TOKEN: saved.token, ASSETS_DIR: saved.assets, BASE_URL: saved.base })) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  mail?.setMailer(null)
  await client?.close()
  await app?.close()
  await s?.drop()
  if (assets) await rm(assets, { recursive: true, force: true })
})

type Result = { isError?: boolean; content: { text: string }[] }

async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = (await client.callTool({ name, arguments: args })) as Result
  assert.ok(!result.isError, `${name} failed: ${result.content[0]?.text}`)
  return JSON.parse(result.content[0]!.text) as T
}

async function refused(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = (await client.callTool({ name, arguments: args })) as Result
  assert.equal(result.isError, true, `${name} did not fail: ${result.content[0]?.text}`)
  return result.content[0]!.text
}

const photo = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer()

/// A photo sent as an agent sends one: an address asked for, and the file
/// PUT there.
async function send(fileName: string, bytes: Buffer, project?: string): Promise<string> {
  const { uploadUrl } = await call('upload_image', { fileName, project })
  const res = await put({ request: new Request(uploadUrl, { method: 'PUT', body: new Uint8Array(bytes) }), params: {} })
  assert.equal(res.status, 200)
  return ((await res.json()) as { path: string }).path
}

/// Inside a request of Start's own with the admin's cookie (test/admin.test.ts).
function admin<T>(fn: () => Promise<T>, as: string | null = cookie): Promise<T> {
  const storage = (globalThis as Record<symbol, { run: (store: unknown, fn: () => Promise<T>) => Promise<T> } | undefined>)[Symbol.for('tanstack-start:event-storage')]
  assert.ok(storage)
  const request = new Request('http://localhost/_serverFn/x', { method: 'POST', headers: as ? { cookie: as } : {} })
  return storage.run({ request, requestUrl: new URL(request.url) }, fn)
}

function ok<T>(out: { ok: true; value: T } | { ok: false; error: string }): T {
  assert.ok(out.ok, `refused: ${!out.ok && out.error}`)
  return out.value
}

// ---------------------------------------------------------------------------

describe('when a thing was made', () => {
  const cases = JSON.parse(readFileSync(new URL('made.json', import.meta.url), 'utf8')) as { labels: (Made & { label: string })[]; refused: Made[]; taken: Made[]; newestFirst: string[] }

  test('is said as exactly as it is known, and nothing that is not a date is taken', () => {
    for (const { label, ...made } of cases.labels) {
      assert.equal(madeProblem(made), null)
      assert.equal(madeLabel(made), label)
    }
    for (const made of cases.taken) assert.equal(madeProblem(made), null, JSON.stringify(made))
    for (const made of cases.refused) assert.ok(madeProblem(made), JSON.stringify(made))
  })

  test('orders by its start, those less exactly known after the rest of their year, and unknown last', () => {
    const shuffled = cases.newestFirst.map((started) => ({ started })).reverse()
    assert.deepEqual(shuffled.sort(compareMade).map((m) => m.started), cases.newestFirst)
  })
})

describe('the software that was on the page', () => {
  /// What the page said of each, in its order (git show a2af03ec:src/routes/projects.tsx).
  const PAGE = [
    ['yaak', 'Yaak API Client', 'https://yaak.app', '$5k/month', 'An app to interact with network APIs'],
    ['kabook', 'Kabook!', 'https://readrally.app', '$50/month', 'An app to keep track of the books in your life'],
    ['code-salad', 'Code Salad', 'https://codesalad.dev', '$0/month', 'A website for programming tutorials, projects, and tips!'],
    ['platform-pixels', 'Platform Pixels', 'https://platformpixels.com', '$??/month', 'A 2D cross-platform adventure game with high difficulty because games are too easy these days.'],
    ['to-read', 'To Read', 'https://play.google.com/store/apps/details?id=com.gregschier.toread', '$100/month ads + IAP', 'An Android app for tracking the books you want to read. Basically, a to-do list specific to books.'],
    ['insomnia', 'Insomnia', 'https://insomnia.rest', '$20k/month when acquired', 'A cross-platform desktop app to help software developers interact with HTTP-based APIs.'],
    ['forkjoy', 'Forkjoy', 'https://www.youtube.com/watch?v=vwnVEIfIfOU', '$0/month', 'A mobile/web app to help people find the best food in the city. It contained full restaurant menus, prices, etc, and users could upload photos.'],
    ['victoria-bus', 'Victoria Bus', '', '$50/month', 'An Android app for my hometown of Victoria to access public transit schedules, before Google Maps took over'],
    ['plans4ramps', 'Plans4Ramps', 'https://www.youtube.com/watch?v=GH7L61jILYk', '$40/month ads', 'The first real website I made. I built many BMX ramps growing up made this site to teach others how to do the same. It had step-by-step instructions, materials lists, and 3D renders of each step.'],
  ]
  const WHY: Record<string, string> = { forkjoy: 'Shut down because we ran out of funding and couldn’t generate revenue', 'victoria-bus': 'Shut down because Google Maps offered something way better', plans4ramps: 'Shut down because I lost the code' }

  test('is all there as it was, published, in its order, with its links, and a first version of each', async () => {
    const old = await scratch('projects_seed', '20261231230000')
    try {
      await old.rows(`INSERT INTO blog_posts (id, slug, title, content, image, published) VALUES ('pst_acquisition1', 'indie-to-acquisition', 'Indie to Acquisition', 'Words.', '', true)`)
      await old.db.query(sql('20261231230000_projects'))
      await old.db.query(sql(SOFTWARE))
      const rows = await old.rows<Record<string, any>>('SELECT * FROM projects ORDER BY position')
      assert.deepEqual(rows.map((r) => [r.slug, r.title, r.website, r.revenue, r.content.split('\n\n')[0]]), PAGE)
      for (const r of rows) {
        assert.equal(r.published, true)
        assert.deepEqual(r.categories, ['Software'])
        assert.match(r.image, /^\/static\/images\/projects\/\w+\.png$/)
        readFileSync(new URL(`../public${r.image}`, import.meta.url))
        assert.equal(madeProblem(r as unknown as Made), null)
        if (WHY[r.slug]) assert.deepEqual([r.status, r.content.split('\n\n')[1]], ['Retired', WHY[r.slug]])
      }
      assert.match(rows[5]!.content, /\[Acquired\]\(\/blog\/indie-to-acquisition\)/)
      assert.deepEqual(await old.rows('SELECT project_id, post_id FROM project_posts'), [{ project_id: rows[5]!.id, post_id: 'pst_acquisition1' }])
      assert.deepEqual(await old.rows('SELECT project_id, action FROM project_revisions ORDER BY project_id'), rows.map((r) => ({ project_id: r.id, action: 'baseline' })).sort((a, b) => (a.project_id < b.project_id ? -1 : 1)))

      // Edited, unlinked, deleted and added to, and then run again.
      await old.rows(`UPDATE projects SET title = 'Yaak', started = '2022', published = false WHERE slug = 'yaak'`)
      await old.rows(`DELETE FROM projects WHERE slug = 'forkjoy'`)
      await old.rows('DELETE FROM project_posts')
      await old.rows(`INSERT INTO projects (id, slug, title) VALUES ('prj_mine00000001', 'crib', 'Crib')`)
      const everything = () => Promise.all(['projects', 'project_posts', 'project_revisions', 'blog_posts'].map((table) => old.rows(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY 1`)))
      const was = await everything()
      await old.db.query(sql(SOFTWARE))
      assert.deepEqual(await everything(), was)
    } finally {
      await old.drop()
    }
  })

  test('needs no post there to link to', async () => {
    assert.equal((await s.rows('SELECT 1 FROM projects')).length, 9)
    assert.equal((await s.rows('SELECT 1 FROM project_posts')).length, 0)
  })
})

describe('a build added over the MCP alone', () => {
  const intro = 'For Christmas in 2022 I made a cutting board.'
  let content = ''
  let main = ''
  let gallery: string[] = []

  test('is found not to be there, drafted with its date, and given its photos and words', async () => {
    assert.equal((await call('list_projects', { query: 'board cutting' })).total, 0)
    const made = await call('create_project', { title: 'ATV cutting board', started: '2022-12', categories: ['woodworking', 'Woodworking ', 'gifts'], content: intro })
    assert.deepEqual([made.slug, made.title, made.made, made.published, made.categories, made.posts], ['atv-cutting-board', 'ATV cutting board', 'Dec 2022', false, ['Woodworking', 'Gifts'], []])
    assert.equal(made.position, undefined)

    main = await send('board.jpg', await photo(1200, 900, '#a52'), made.slug)
    gallery = [await send('plan.jpg', await photo(900, 1200, '#264'), made.id), await send('glue.jpg', await photo(1000, 1000, '#226'), made.slug)]
    content = [intro, `![The finished board](${main})`, 'It is glued up row by row.', 'The wheels came last.', `\`\`\`gallery\n![The plan](${gallery[0]})\n![Gluing up](${gallery[1]})\n\`\`\``].join('\n\n')
    await call('create_post', { title: 'Putting an ATV in a cutting board', content: 'The story.' })
    const full = await call('update_project', { project: made.slug, content, image: main, linkPosts: ['putting-an-atv-in-a-cutting-board'], expectedUpdatedAt: made.updatedAt })
    assert.deepEqual([full.content, full.image, full.posts.map((p: { slug: string }) => p.slug)], [content, main, ['putting-an-atv-in-a-cutting-board']])
    assert.deepEqual(await call('get_project', { project: 'atv-cutting-board' }), full)
  })

  test('is edited a field at a time, losing nothing, and never made twice', async () => {
    const was = await call('get_project', { project: 'atv-cutting-board' })
    const now = await call('update_project', { project: was.id, status: 'Finished' })
    assert.deepEqual({ ...now, updatedAt: '' }, { ...was, status: 'Finished', updatedAt: '' })
    assert.deepEqual(await call('update_project', { project: was.id, status: 'Finished' }), now, 'the same again is no save')
    assert.match(await refused('create_project', { title: 'ATV Cutting Board' }), /already has the slug "atv-cutting-board".*edit that one/)
    assert.match(await refused('update_project', { project: was.id, title: 'Late', expectedUpdatedAt: was.updatedAt }), /has changed since/)
    assert.equal((await call('list_projects', { query: 'cutting' })).total, 1)
    const { revisions } = await call('list_revisions', { project: was.id })
    assert.deepEqual(revisions.map((r: { action: string; changed: string[]; source: string }) => [r.action, r.changed, r.source]), [['update', ['status'], 'mcp'], ['update', ['content', 'image', 'posts'], 'mcp'], ['create', [], 'mcp']])
  })

  test('keeps its photos in a tray of its own, and uses one twice without a second file', async () => {
    const tray = await call('list_post_media', { project: 'atv-cutting-board' })
    assert.deepEqual(tray.map((item: { path: string; used: boolean }) => [item.path, item.used]), [main, ...gallery].map((path) => [path, true]))
    assert.match(await refused('detach_media', { project: 'atv-cutting-board', paths: [main] }), /The project shows/)
    assert.equal((await s.rows('SELECT 1 FROM post_media')).length, 0)
    assert.match(await refused('list_post_media', {}), /Name one of the two/)
    assert.match(await refused('list_post_media', { post: 'a', project: 'b' }), /Name one of the two/)
  })

  test('shows its featured photo once: where the text does, or else first, or beside the title when it is small', async () => {
    const count = (html: string, path: string) => html.split(`<img src="/media/variants${path.slice('/media'.length)}`).length - 1
    const shown = await projects.projectBody(content, main)
    assert.equal(count(shown.html, main), 1)
    assert.equal(shown.thumb, undefined)
    const alone = await projects.projectBody(intro, main)
    assert.equal(count(alone.html, main), 1)
    assert.ok(alone.html.indexOf('<img') < alone.html.indexOf(intro), 'first')
    const inGallery = await projects.projectBody(content, gallery[0]!)
    assert.equal(count(inGallery.html, gallery[0]!), 1)
    const icon = await projects.projectBody('Words.', '/static/images/projects/yaak.png')
    assert.deepEqual([icon.thumb, icon.html.includes('<img')], ['/static/images/projects/yaak.png', false])
    assert.deepEqual(await projects.projectBody('Words.', ''), { html: '<p>Words.</p>' })
  })

  test('goes out only when it is asked to, and then nobody is emailed and no post is touched', async () => {
    await s.rows(`INSERT INTO newsletter_subscribers (id, email, name) VALUES ('sub_reader000001', 'reader@example.com', '')`)
    const slugs = async () => (await projects.timeline()).years.flatMap((y) => y.projects.map((p) => p.slug))
    assert.ok(!(await slugs()).includes('atv-cutting-board'))
    const was = await s.rows('SELECT to_jsonb(p) AS row FROM blog_posts p ORDER BY id')
    const listed = (await posts.recentPosts(0)).map((p) => p.slug)
    const out = await call('publish_project', { project: 'atv-cutting-board' })
    assert.equal(out.published, true)
    assert.deepEqual(await call('publish_project', { project: 'atv-cutting-board' }), out, 'once')
    assert.ok((await slugs()).includes('atv-cutting-board'))
    assert.deepEqual(await s.rows('SELECT to_jsonb(p) AS row FROM blog_posts p ORDER BY id'), was)
    assert.deepEqual((await posts.recentPosts(0)).map((p) => p.slug), listed)
    assert.equal(recorder.sent.length, 0)
    assert.equal((await s.rows('SELECT 1 FROM newsletter_sends')).length, 0)
    assert.match(await refused('send_newsletter', { post: 'atv-cutting-board' }), /No post has/)
    assert.match(await refused('publish_post', { post: out.id }), /No post has/)
    assert.match(await refused('get_post', { post: 'atv-cutting-board' }), /No post has/)
    assert.match(await refused('update_project', { project: out.id, slug: 'another' }), /is published, so its slug cannot change/)
  })

  test('takes what is missing for what it is, and refuses what it cannot be', async () => {
    assert.match(await refused('publish_project', { project: (await call('create_project', { title: 'Only a name' })).id }), /nothing but a title/)
    assert.match(await refused('create_project', { title: 'X', started: 'about 2010' }), /is not a date/)
    assert.match(await refused('create_project', { title: 'X', started: '2020', ended: '2019' }), /ends before it starts/)
    assert.match(await refused('create_project', { title: 'X', website: 'javascript:alert(1)' }), /not a web address/)
    assert.match(await refused('create_project', { title: 'X', image: '/media/images/a/nope.jpg' }), /no file at/)
    assert.match(await refused('create_project', { title: 'X', linkPosts: ['nope'] }), /No post has the slug or id "nope"/)
    assert.equal((await call('list_projects', { query: 'x', drafts: 'only' })).projects.filter((p: { title: string }) => p.title === 'X').length, 0, 'and leaves nothing behind')
    const plain = await call('create_project', { title: 'Plain', website: 'example.com/plain' })
    assert.deepEqual([plain.website, plain.image, plain.made, plain.started], ['https://example.com/plain', '', '', ''])
  })

  test('is brought back from a version, and taken off', async () => {
    const was = await call('get_project', { project: 'atv-cutting-board' })
    await call('update_project', { project: was.id, content: 'Gone.', started: '', categories: [] })
    const version = await call('get_revision', { project: was.id, revision: 4 })
    assert.deepEqual([version.content, version.started, version.restore.changes.sort()], [content, '2022-12', ['categories', 'content', 'started']])
    const back = await call('restore_revision', { project: was.id, revision: 4, expectedUpdatedAt: version.restore.expectedUpdatedAt })
    assert.deepEqual({ ...back, updatedAt: '' }, { ...was, updatedAt: '' })
    assert.equal((await call('unpublish_project', { project: was.id })).published, false)
    assert.equal((await call('publish_project', { project: was.id })).published, true)
  })

  test('the upload address takes a photo, and nothing unsigned, changed or of another kind', async () => {
    const { uploadUrl, example } = await call('upload_image', { fileName: 'a photo.jpg' })
    assert.ok(example.startsWith("curl -T 'a photo.jpg' '"))
    const ask = async (url: string, body: Uint8Array<ArrayBuffer>) => (await put({ request: new Request(url, { method: 'PUT', body }), params: {} })).status
    const jpeg = new Uint8Array(await photo(20, 20, '#123'))
    assert.equal(await ask(uploadUrl.replace('a+photo', 'b+photo'), jpeg), 404)
    assert.equal(await ask(`${uploadUrl}&post=prj_software0001`, jpeg), 404)
    assert.equal(await ask('https://schier.test/api/upload/image?name=a.jpg', jpeg), 404)
    const video = await call('upload_video', { fileName: 'a.mov' })
    assert.equal(await ask(video.uploadUrl.replace('/video?', '/image?'), jpeg), 404)
    assert.equal(await ask(uploadUrl, new Uint8Array()), 400)
    assert.match(await refused('upload_image', { fileName: 'notes.txt' }), /not an image the site takes/)
    // As before, for a client that sends the bytes themselves.
    assert.match((await call('upload_image', { data: TINY_PNG.toString('base64'), contentType: 'image/png', fileName: 'x.png', project: 'atv-cutting-board' })).path, /^\/media\/images\/a\/\d+(-\d+)?\.png$/)
  })
})

describe('links', () => {
  test('are made and taken away from either side, each leaving the rest', async () => {
    const shelf = await call('create_project', { title: 'Shelf' })
    const bench = await call('create_project', { title: 'Bench' })
    const post = await call('create_post', { title: 'Two things', content: 'Words.', linkProjects: [shelf.slug] })
    assert.deepEqual(post.projects.map((p: { slug: string }) => p.slug), ['shelf'])
    // Made from the other side meanwhile, and a save that knows nothing of it.
    await call('update_project', { project: bench.id, linkPosts: [post.id] })
    const now = await call('update_post', { post: post.id, summary: 'Both.' })
    assert.deepEqual(now.projects.map((p: { slug: string }) => p.slug), ['bench', 'shelf'])
    assert.equal(now.updatedAt > post.updatedAt, true)
    const less = await call('update_post', { post: post.id, unlinkProjects: ['shelf'] })
    assert.deepEqual(less.projects.map((p: { slug: string }) => p.slug), ['bench'])
    assert.deepEqual((await call('list_revisions', { post: post.id })).revisions[0].changed, ['projects'])
    assert.deepEqual((await call('get_project', { project: 'shelf' })).posts, [])
    assert.deepEqual((await call('update_project', { project: 'bench', unlinkPosts: [post.slug] })).posts, [])
    assert.match(await refused('update_post', { post: post.id, linkProjects: ['nope'], title: 'Not saved' }), /No project has the slug or id "nope"/)
    assert.equal((await call('get_post', { post: post.id })).title, 'Two Things')
  })
})

describe('the editor', () => {
  const facts = { started: '', ended: '', ongoing: false, status: '', website: '', sourceUrl: '', revenue: '' }
  const fields = { title: 'A lamp', slug: '', content: 'Bent wood.', tags: ['woodworking'], image: '', summary: '', stage: 0, unlisted: false }

  test('writes a project as it writes a post, and every part of it is for the admin alone', async () => {
    const made = ok(await admin(() => editor.savePost({ ...fields, project: { ...facts, started: '2024-05' } })))
    assert.deepEqual([made.id.slice(0, 4), made.slug, made.title, made.tags, made.project?.started, made.published], ['prj_', 'a-lamp', 'A lamp', ['Woodworking'], '2024-05', false])
    const data = await admin(() => editor.editorData(made.id))
    assert.deepEqual([data?.isProject, data?.post, data?.newsletter], [true, made, null])
    assert.equal((await admin(() => editor.editorData('prj_new')))?.post, null)
    for (const ask of [() => editor.editorData(made.id), () => editor.editorData('prj_new'), () => editor.adminProjects(), () => editor.versionsData({ id: made.id })]) assert.equal(await admin<unknown>(ask, null), null)
    for (const ask of [() => editor.savePost({ ...fields, project: facts }), () => editor.publish(made.id), () => editor.remove(made.id)]) await assert.rejects(admin<unknown>(ask, null), /Not found/)

    const late = await admin(() => editor.savePost({ ...fields, id: made.id, project: facts, expectedUpdatedAt: '2020-01-01T00:00:00.000Z' }))
    assert.ok(!late.ok && late.current?.id === made.id && late.current.project?.started === '2024-05', 'and shows both when it was saved somewhere else')
    const copy = ok(await admin(() => editor.saveCopy({ ...fields, slug: 'a-lamp', project: facts })))
    assert.deepEqual([copy.id.slice(0, 4), copy.slug], ['prj_', 'a-lamp-2'])

    assert.equal(ok(await admin(() => editor.publish(made.id))).published, true)
    const edited = ok(await admin(() => editor.savePost({ ...fields, id: made.id, content: 'Steamed.', project: { ...facts, started: '2024' } })))
    const versions = await admin(() => editor.versionsData({ id: made.id, version: 1 }))
    assert.deepEqual(versions?.shown?.compared.fields, [{ name: 'Started', from: '2024', to: '2024-05' }])
    assert.equal(ok(await admin(() => editor.restoreVersion({ id: made.id, version: 1, expectedUpdatedAt: edited.updatedAt }))).content, 'Bent wood.')
    ok(await admin(() => editor.remove(copy.id)))
    ok(await admin(() => editor.remove(made.id)))
    assert.equal((await call('list_projects', { query: 'lamp' })).total, 0)
  })

  test('puts an upload in a project\'s tray', async () => {
    const { id } = await call('get_project', { project: 'atv-cutting-board' })
    const form = new FormData()
    form.append('file', new File([TINY_PNG], 'new.png', { type: 'image/png' }))
    const res = await upload({ request: new Request(`http://localhost/api/admin/upload?post=${id}`, { method: 'POST', body: form, headers: { cookie } }), params: {} })
    const { url } = (await res.json()) as { url: string }
    const tray = ok(await admin(() => editor.postTray({ id, content: '' })))
    assert.ok(tray.some((item) => item.path === url && !item.used))
  })

  test('saves a post from before there were links without touching them', async () => {
    const post = await call('create_post', { title: 'Linked before', content: 'Words.', linkProjects: ['yaak'] })
    const out = ok(await admin(() => editor.savePost({ ...fields, title: 'Linked before', slug: '', id: post.id, tags: [] })))
    assert.deepEqual(out.links.map((one) => one.slug), ['yaak'])
  })
})

describe('what readers are shown', () => {
  let server: Awaited<ReturnType<typeof devServer>>
  const page = async (path: string, as?: string) => {
    const res = await fetch(server.base + path, { headers: as ? { cookie: as } : {} })
    const html = await res.text()
    // What is drawn, without the data sent along for the script; that is
    // searched too, as it is as public.
    return { status: res.status, html, main: /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '' }
  }

  before(async () => {
    await call('create_project', { title: 'Secret build', started: '2026', content: 'Not yet.', categories: ['Secrets'] })
    const post = async (title: string, date: string, more: Record<string, unknown> = {}) => {
      const made = await call('create_post', { title, content: `${title} words.`, linkProjects: ['atv-cutting-board', 'secret-build'] })
      await s.rows('UPDATE blog_posts SET published = $2, unlisted = $3, date = $4 WHERE id = $1', [made.id, more.published ?? true, more.unlisted ?? false, date])
    }
    await post('Second story', '2026-02-01')
    await post('First story', '2025-02-01')
    await post('Hidden story', '2025-03-01', { unlisted: true })
    await post('Unfinished story', '2025-04-01', { published: false })
    await post('Third story', '2026-03-01')
    const featured = await send('second.jpg', await photo(800, 600, '#555'))
    await s.rows(`UPDATE blog_posts SET image = $1 WHERE slug = 'second-story'`, [featured])
    await s.rows(`UPDATE blog_posts SET image = '/media/images/a/gone.jpg' WHERE slug = 'third-story'`)
    server = await devServer({ DATABASE_URL: s.url, ASSETS_DIR: assets, ASSETS_FALLBACK_URL: '', RESEND_API_KEY: '' })
  })
  after(() => server?.stop())

  test('the timeline is by year made, the newest first, drafts nowhere in it', async () => {
    const { status, html, main } = await page('/projects')
    assert.equal(status, 200)
    assert.match(html, /<h1[^>]*>Things I’ve Made<\/h1>/)
    assert.match(html, /<title>Things I(&#x27;|')ve Made – Gregory Schier<\/title>/)
    assert.match(html, /<a href="\/projects" aria-current="page"[^>]*>Projects<\/a>/)
    assert.deepEqual([...main.matchAll(/<h[23][^>]*>(?:<a[^>]*>)?(?:<img[^>]*>)?([^<]+)/g)].map((m) => m[1]), [
      '2023', 'Yaak API Client', '2022', 'ATV cutting board', '2020', 'Kabook!', '2014', 'Insomnia', '2013', 'Platform Pixels', '2012', 'Forkjoy',
      'Date unknown', 'Code Salad', 'To Read', 'Victoria Bus', 'Plans4Ramps',
    ])
    assert.match(main, /\$5k\/month/)
    assert.doesNotMatch(html, /Secret|Plain|Only a name/)
  })

  test('software has its icon by its name on the timeline, and the place at the right is for a featured photo alone', async () => {
    const has = async (slug: string) => {
      const found = (await projects.timeline()).years.flatMap((y) => y.projects).find((p) => p.slug === slug)!
      return [found.icon, found.thumb]
    }
    const icon = (name: string) => `/static/images/projects/${name}.png`
    assert.deepEqual(await has('yaak'), [icon('yaak'), undefined])
    assert.deepEqual(await has('kabook'), [icon('readrally'), undefined])
    const featured = (await s.rows<{ image: string }>(`SELECT image FROM projects WHERE slug = 'atv-cutting-board'`))[0]!.image
    const small = `/media/variants${featured.slice('/media'.length)}/320.webp`
    assert.deepEqual(await has('atv-cutting-board'), [undefined, small])

    // Each of the software's icons, kept when a photo is featured instead,
    // is the one it came with.
    const was = await s.rows<{ id: string; slug: string; image: string }>(`SELECT id, slug, image FROM projects WHERE id LIKE 'prj_software%'`)
    assert.equal(was.length, 9)
    try {
      await s.rows(`UPDATE projects SET image = $1 WHERE id LIKE 'prj_software%'`, [featured])
      for (const { slug, image } of was) assert.deepEqual(await has(slug), [image, small], slug)
      await s.rows(`UPDATE projects SET image = '' WHERE slug = 'atv-cutting-board'`)
      assert.deepEqual(await has('atv-cutting-board'), [undefined, undefined])
    } finally {
      for (const { id, image } of was) await s.rows('UPDATE projects SET image = $2 WHERE id = $1', [id, image])
      await s.rows(`UPDATE projects SET image = $1 WHERE slug = 'atv-cutting-board'`, [featured])
    }
  })

  test('a category shows the same things, fewer of them, and only those that are out name one', async () => {
    const { html, main } = await page('/projects?category=software')
    assert.match(main, /aria-current="page"[^>]*>Software</)
    assert.match(main, /Yaak/)
    assert.doesNotMatch(main, /cutting board/)
    assert.deepEqual([...main.matchAll(/href="\/projects(?:\?category=(\w+))?"/g)].map((m) => m[1]), [undefined, 'gifts', 'software', 'woodworking'])
    assert.doesNotMatch(html, /[Ss]ecrets/)
    assert.match((await page('/projects?category=nothing')).main, /Nothing here yet/)
  })

  test('a project\'s page has what there is, and the published posts about it from the first', async () => {
    const { html, main } = await page('/projects/atv-cutting-board')
    assert.match(main, /Dec 2022/)
    assert.match(main, /href="\/projects\?category=woodworking"/)
    assert.deepEqual([...main.matchAll(/<h3[^>]*><a[^>]*>([^<]+)/g)].map((m) => m[1]), ['First Story', 'Second Story', 'Third Story'])
    assert.doesNotMatch(html, /Hidden Story|hidden-story|Unfinished|unfinished-story|putting-an-atv/)
    const yaak = (await page('/projects/yaak')).main
    assert.match(yaak, /href="https:\/\/yaak\.app"[^>]*>yaak\.app</)
    assert.doesNotMatch(yaak, /Related writing|>Source</)
  })

  test('a draft is a page for the admin alone', async () => {
    const draft = await page('/projects/secret-build')
    assert.equal(draft.status, 404)
    assert.doesNotMatch(draft.html, /Not yet|Secret build/)
    const mine = await page('/projects/secret-build', cookie)
    assert.equal(mine.status, 200)
    assert.match(mine.main, /<span>Draft<\/span>/)
    assert.equal((await page('/projects/nope')).status, 404)
    for (const path of ['/admin/projects', '/admin/projects/new']) {
      assert.equal((await page(path)).status, 404)
      assert.equal((await page(path, cookie)).status, 200)
    }
  })

  test('a post names the published projects it is about, and no draft', async () => {
    const { html, main } = await page('/blog/first-story')
    assert.match(main, /Project: .*<a href="\/projects\/atv-cutting-board"[^>]*>ATV cutting board<\/a>/)
    assert.doesNotMatch(html, /secret-build|Secret build/)
  })

  test('a post with a featured image has it in lists, and one without, or whose file is gone, has no place for one', async () => {
    const { main } = await page('/blog/page/1')
    const items = [...main.matchAll(/<li[\s\S]*?<\/li>/g)].map((m) => m[0])
    assert.match(items.find((li) => li.includes('Second Story'))!, /class="has-thumb"[\s\S]*src="\/media\/variants\/images\/a\/[\w-]+\.jpg\/320\.webp"/)
    for (const title of ['First Story', 'Third Story']) assert.doesNotMatch(items.find((li) => li.includes(title))!, /has-thumb|<img/)
    assert.doesNotMatch(main, /cutting board|Yaak API/i)
    assert.doesNotMatch((await page('/blog/rss.xml')).html, /cutting board|\/projects\//i)
    assert.doesNotMatch((await page('/')).main, /\/projects\//)
  })
})
