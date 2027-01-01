// A post's accent color (BRIEF.md, Mono and post colors):
//   node --test test/accent.test.ts
//
// Over scratch databases it makes and drops: the migration on posts already
// there, choosing, changing and clearing a color in the web editor, saves
// that leave it out, its versions, and the pages from a dev server. What is
// made of a color is in test/palette.test.ts.

import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { devServer, scratch, signedIn, site, sql } from './help.ts'

const MIGRATION = '20261231120000_post_accent'

type Editor = typeof import('../src/server/editor.ts')
type Words = typeof import('../src/lib/versions.ts')

test('the migration gives every post and version no color, and the site before it runs on', async () => {
  const s = await scratch('accent_migration', MIGRATION)
  try {
    await s.rows("INSERT INTO blog_posts (id, slug, title, content, image, published) VALUES ('pst_a', 'a', 'A', 'Words.', '', true)")
    const version = "INSERT INTO post_revisions (post_id, number, saved_at, action, slug, title, content, summary, image, date, edited_at, stage, published, unlisted) VALUES ('pst_a', $1, now(), 'update', 'a', 'A', 'Words.', '', '', now(), now(), 0, true, false)"
    await s.rows(version, [1])
    const [before] = await s.rows('SELECT * FROM blog_posts')
    await s.db.query(sql(MIGRATION))
    assert.deepEqual(await s.rows('SELECT * FROM blog_posts'), [{ ...before, accent: '' }])
    // The old site, which does not name the columns, during a deploy.
    await s.rows(version, [2])
    await s.rows("INSERT INTO blog_posts (id, slug, title, content, image) VALUES ('pst_b', 'b', 'B', '', '')")
    assert.deepEqual(await s.rows('SELECT accent FROM post_revisions UNION ALL SELECT accent FROM blog_posts'), Array(4).fill({ accent: '' }))
  } finally {
    await s.drop()
  }
})

describe('an accent', () => {
  let s: Awaited<ReturnType<typeof scratch>>
  let app: Awaited<ReturnType<typeof site>>
  let editor: Editor
  let words: Words
  let agent: Client
  let cookie = ''

  before(async () => {
    delete process.env.RESEND_API_KEY
    process.env.BASE_URL = 'https://schier.test'
    s = await scratch('accent')
    cookie = (await signedIn(s)).cookie
    app = await site(s.url)
    editor = await app.load<Editor>('/src/server/editor.ts')
    words = await app.load<Words>('/src/lib/versions.ts')
    const { createAdminServer } = await app.load<typeof import('../src/server/mcp/server.ts')>('/src/server/mcp/server.ts')
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await createAdminServer().connect(serverSide)
    agent = new Client({ name: 'test', version: '0.0.0' })
    await agent.connect(clientSide)
  })
  beforeEach(async () => {
    await s.rows('DELETE FROM blog_posts')
  })
  after(async () => {
    await agent?.close()
    await app?.close()
    await s?.drop()
  })

  async function call<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = (await agent.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
    assert.ok(!result.isError, `${name} failed: ${result.content[0]?.text}`)
    return JSON.parse(result.content[0]!.text) as T
  }

  /// Runs [fn] in a request of Start's own (see test/admin.test.ts).
  function web<T>(fn: () => Promise<T>): Promise<T> {
    const storage = (globalThis as Record<symbol, { run: (store: unknown, fn: () => Promise<T>) => Promise<T> } | undefined>)[Symbol.for('tanstack-start:event-storage')]
    const request = new Request('http://localhost/_serverFn/x', { method: 'POST', headers: { cookie } })
    return storage!.run({ request, requestUrl: new URL(request.url) }, fn)
  }
  function ok<T>(out: { ok: true; value: T } | { ok: false; error: string }): T {
    assert.ok(out.ok, `refused: ${!out.ok && out.error}`)
    return out.value
  }

  /// What the editor sends; with no accent, what one from before there were
  /// colors sends.
  const fields = (more: Partial<Parameters<Editor['savePost']>[0]> = {}) => ({ title: 'Board', slug: 'board', content: 'Words.', tags: [], image: '', summary: '', stage: 0, unlisted: false, ...more })
  const save = (more: Parameters<typeof fields>[0]) => web(() => editor.savePost(fields(more)))
  const stored = async (id: string) => (await s.rows<{ accent: string }>('SELECT accent FROM blog_posts WHERE id = $1', [id]))[0]!.accent

  test('is chosen, changed and cleared in the editor', async () => {
    const post = ok(await save({}))
    assert.equal(post.accent, '')
    assert.equal(ok(await save({ id: post.id, accent: '#3B6EA5' })).accent, '#3b6ea5')
    assert.equal((await web(() => editor.editorData(post.id)))?.post?.accent, '#3b6ea5', 'and is there when the editor is opened again')
    assert.equal(ok(await save({ id: post.id, accent: '#8a5a2b' })).accent, '#8a5a2b')
    assert.equal(ok(await save({ id: post.id, accent: '' })).accent, '')
    assert.equal(await stored(post.id), '')
    assert.equal(ok(await save({ slug: 'another', accent: '#8a5a2b' })).accent, '#8a5a2b', 'on a new post too')
    assert.equal(ok(await web(() => editor.saveCopy(fields({ accent: '#8a5a2b' })))).accent, '#8a5a2b', 'and on a copy')
  })

  test('is left alone by a save that does not say, from an old editor, the app or the MCP', async () => {
    const post = ok(await save({ accent: '#3b6ea5' }))
    assert.equal(ok(await save({ id: post.id, content: 'An old tab.' })).accent, '#3b6ea5')
    const args = { title: 'Board', content: 'The app.', summary: '', image: '', unlisted: false, tags: [], slug: 'board' }
    assert.equal((await call('update_post', { post: post.id, ...args })).accent, '#3b6ea5')
    ok(await web(() => editor.publish(post.id)))
    await call('unlist_post', { post: post.id })
    await call('unpublish_post', { post: post.id })
    assert.equal(await stored(post.id), '#3b6ea5')
    assert.equal((await call('get_post', { post: post.id })).accent, '#3b6ea5')
  })

  test('is chosen, changed by itself and cleared over the MCP, as the app does', async () => {
    const post = await call('create_post', { title: 'From the app', content: 'Words.', accent: '#3B6EA5' })
    assert.equal(post.accent, '#3b6ea5')
    const changed = await call('update_post', { post: post.id, accent: '#8a5a2b', expectedUpdatedAt: post.updatedAt })
    assert.deepEqual([changed.accent, changed.content, changed.title], ['#8a5a2b', 'Words.', 'From the App'])
    assert.deepEqual((await call('list_posts', {})).posts.map((p: { accent: string }) => p.accent), ['#8a5a2b'])
    assert.equal((await call('update_post', { post: post.id, content: 'More words.' })).accent, '#8a5a2b', 'left out is left alone')
    assert.equal((await call('update_post', { post: post.id, accent: '' })).accent, '', 'and empty goes back to the site’s own')
    const { revisions } = await call('list_revisions', { post: post.id })
    assert.deepEqual(revisions.map((r: { changed: string[] }) => r.changed), [['accent'], ['content'], ['accent'], []])

    const refused = (await agent.callTool({ name: 'update_post', arguments: { post: post.id, content: 'Lost?', accent: 'red' } })) as { isError?: boolean; content: { text: string }[] }
    assert.ok(refused.isError)
    assert.match(refused.content[0]!.text, /is not a color/)
    assert.deepEqual(await s.rows('SELECT content, accent FROM blog_posts'), [{ content: 'More words.', accent: '' }])
  })

  test('is a color or refused, and then nothing is saved', async () => {
    const post = ok(await save({ accent: '#3b6ea5' }))
    for (const accent of ['red', '#abc', '#3b6ea5; --paper: red', 'url(https://example.com)']) {
      const out = await save({ id: post.id, content: 'Changed.', accent })
      assert.ok(!out.ok)
      assert.match(out.error, /is not a color/)
      assert.ok(!(await save({ slug: 'new', accent })).ok)
    }
    assert.deepEqual(await s.rows('SELECT slug, content, accent FROM blog_posts'), [{ slug: 'board', content: 'Words.', accent: '#3b6ea5' }])
  })

  test('is in the versions, and comes back with one', async () => {
    const post = ok(await save({}))
    ok(await save({ id: post.id, accent: '#3b6ea5' }))
    const cleared = ok(await save({ id: post.id, accent: '' }))
    const { revisions } = await call('list_revisions', { post: post.id })
    assert.deepEqual(revisions.map((r: { changed: string[] }) => r.changed), [['accent'], ['accent'], []])
    assert.equal(words.whatItDid(revisions[0]), 'Changed the accent color')

    const shown = (await web(() => editor.versionsData({ id: post.id, version: 2 })))?.shown
    assert.deepEqual(shown?.compared.fields, [{ name: 'Accent color', from: '', to: '#3b6ea5' }])
    assert.deepEqual(shown?.revision.restore.changes, ['accent'])
    const back = ok(await web(() => editor.restoreVersion({ id: post.id, version: 2, expectedUpdatedAt: cleared.updatedAt })))
    assert.equal(back.accent, '#3b6ea5')
    // One from before the color was chosen has none.
    assert.equal(ok(await web(() => editor.restoreVersion({ id: post.id, version: 1, expectedUpdatedAt: back.updatedAt }))).accent, '')
  })

  test('is on its own page from the first byte, and on no other', async () => {
    const [blue, plain, broken] = [ok(await save({ accent: '#164abe' })), ok(await save({ slug: 'plain' })), ok(await save({ slug: 'broken' }))]
    for (const { id } of [blue, plain, broken]) ok(await web(() => editor.publish(id)))
    // Past every check, by hand.
    await s.rows('UPDATE blog_posts SET accent = $2 WHERE id = $1', [broken.id, 'red"><script>'])
    const server = await devServer({ DATABASE_URL: s.url })
    try {
      const opening = async (path: string) => {
        const html = await (await fetch(server.base + path, { headers: { 'user-agent': 'a bot' } })).text()
        return /<html[^>]*>/.exec(html)![0]
      }
      const own = await opening('/blog/board')
      assert.match(own, /style="[^"]*--paper:light-dark\(#\w{6}, #\w{6}\)/)
      assert.match(own, /--link:light-dark\(#164abe, #\w{6}\)/)
      for (const path of ['/', '/blog/page/1', '/blog/plain', '/blog/broken', '/projects', '/nope']) assert.doesNotMatch(await opening(path), /style=/, path)
    } finally {
      server.stop()
    }
  })
})
