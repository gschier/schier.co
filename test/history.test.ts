// A post's saved versions (BRIEF.md, Saves and versions):
//   node --test test/history.test.ts
//
// Over scratch databases it makes and drops: the migration on posts already
// there, a version for every save by the web editor, an app and the MCP,
// saves at the same moment, saves that fail, restoring, and who can see any
// of it. The web's functions run in a request of Start's own, as in
// test/admin.test.ts; the MCP through its SDK's client, as in
// test/mcp.test.ts.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { diff } from '../src/lib/diff.ts'
import type { Revision, RevisionSummary } from '../src/server/postHistory.ts'
import { devServer, handler, scratch, signedIn, site, sql } from './help.ts'

const MIGRATION = '20261228180000_post_revisions'

type Editor = typeof import('../src/server/editor.ts')
type Actions = typeof import('../src/server/postActions.ts')
type Words = typeof import('../src/lib/versions.ts')
type Post = Awaited<ReturnType<Actions['getPost']>>

/// What a post says, for comparing one with a version of it.
const STATE = 'title, slug, content, summary, image, tags, date, edited_at, stage, published, unlisted'

test('the migration keeps every post as its first version and changes none of them', async () => {
  const s = await scratch('history_migration', MIGRATION)
  try {
    const post = (id: string, more: Record<string, unknown> = {}) => {
      const row = { id, slug: id, title: `Post ${id}`, content: '', image: '', published: false, ...more }
      return s.rows(`INSERT INTO blog_posts (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row))
    }
    const content = 'Tabs\tand trailing spaces.  \r\n\r\n```widget hello@1\ncount: 3\n```\n\n![A](/media/images/a/1.jpg)\n<div>It’s 𝒪ld</div>\n\n'
    await post('pst_old', { title: '  An odd title ', content, tags: ['b', 'a'], summary: 'Short.', image: '/media/images/a/2.jpg', published: true, unlisted: true, stage: 3, views: 40, date: '2015-03-04T05:06:07.089Z', edited_at: '2016-01-01', updated_at: '2017-02-03T04:05:06.789Z' })
    await post('pst_draft')
    await s.rows(`INSERT INTO post_media (post_id, key, position) VALUES ('pst_old', 'images/a/9.jpg', 1), ('pst_old', 'images/a/1.jpg', 0)`)
    const before = await s.rows('SELECT * FROM blog_posts ORDER BY id')

    await s.db.query(sql(MIGRATION))
    assert.deepEqual(await s.rows('SELECT * FROM blog_posts ORDER BY id'), before, 'the posts are as they were')
    assert.deepEqual(await s.rows(`SELECT ${STATE}, updated_at FROM blog_posts ORDER BY id`), await s.rows(`SELECT ${STATE}, saved_at AS updated_at FROM post_revisions ORDER BY post_id`), 'to the letter')
    const [old, draft] = [before.find((p) => p.id === 'pst_old')!, before.find((p) => p.id === 'pst_draft')!]
    const rows = await s.rows('SELECT post_id, number, action, source, client, restored, changed, media FROM post_revisions ORDER BY post_id DESC')
    const base = { number: 1, action: 'baseline', source: '', client: '', restored: null, changed: [] }
    assert.deepEqual(rows, [
      { post_id: old.id, ...base, media: ['images/a/1.jpg', 'images/a/9.jpg'] },
      { post_id: draft.id, ...base, media: [] },
    ])

    // The site before this one goes on working over it: it knows nothing of
    // versions, and deleting a post takes them along.
    await s.rows("UPDATE blog_posts SET content = 'Saved by the old site' WHERE id = 'pst_draft'")
    await s.rows("DELETE FROM blog_posts WHERE id = 'pst_draft'")
    assert.deepEqual(await s.rows('SELECT post_id FROM post_revisions'), [{ post_id: 'pst_old' }])
  } finally {
    await s.drop()
  }
})

test('the migration that fails leaves nothing behind', async () => {
  const s = await scratch('history_rollback', MIGRATION)
  try {
    await s.rows("INSERT INTO blog_posts (id, slug, title, content, image) VALUES ('pst_a', 'a', 'A', '', '')")
    // Prisma sends the file whole, as this does.
    await assert.rejects(s.db.query(`${sql(MIGRATION)}\nSELECT 1 / 0;`), /division by zero/)
    assert.deepEqual(await s.rows("SELECT to_regclass('post_revisions') AS found"), [{ found: null }])
    await s.db.query(sql(MIGRATION))
    assert.equal((await s.rows('SELECT 1 FROM post_revisions')).length, 1)
  } finally {
    await s.drop()
  }
})

// ---------------------------------------------------------------------------

describe('versions', () => {
  let s: Awaited<ReturnType<typeof scratch>>
  let app: Awaited<ReturnType<typeof site>>
  let editor: Editor
  let words: Words
  let cookie = ''
  let agent: Client
  let phone: Client
  let assets = ''

  before(async () => {
    delete process.env.RESEND_API_KEY
    assets = await mkdtemp(join(tmpdir(), 'sc-history-media-'))
    process.env.ASSETS_DIR = assets
    process.env.BASE_URL = 'https://schier.test'
    s = await scratch('history')
    cookie = (await signedIn(s)).cookie
    app = await site(s.url)
    editor = await app.load<Editor>('/src/server/editor.ts')
    words = await app.load<Words>('/src/lib/versions.ts')
    const { createAdminServer } = await app.load<typeof import('../src/server/mcp/server.ts')>('/src/server/mcp/server.ts')
    const connect = async (server: ReturnType<typeof createAdminServer>) => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
      await server.connect(serverSide)
      const client = new Client({ name: 'test', version: '0.0.0' })
      await client.connect(clientSide)
      return client
    }
    agent = await connect(createAdminServer())
    phone = await connect(createAdminServer({ grantId: 'oag_x', key: 'k', client: 'schier.co for iPhone' }))
  })

  beforeEach(async () => {
    await s.rows('DELETE FROM blog_posts')
    await s.rows('DELETE FROM newsletter_sends')
  })

  after(async () => {
    await agent?.close()
    await phone?.close()
    await app?.close()
    await s?.drop()
    if (assets) await rm(assets, { recursive: true, force: true })
  })

  type Result = { isError?: boolean; content: { text: string }[] }
  async function call<T = any>(name: string, args: Record<string, unknown>, client = agent): Promise<T> {
    const result = (await client.callTool({ name, arguments: args })) as Result
    assert.ok(!result.isError, `${name} failed: ${result.content[0]?.text}`)
    return JSON.parse(result.content[0]!.text) as T
  }
  async function refused(name: string, args: Record<string, unknown>): Promise<string> {
    const result = (await agent.callTool({ name, arguments: args })) as Result
    assert.equal(result.isError, true, `${name} was not refused`)
    return result.content[0]!.text
  }

  /// Runs [fn] in a request of Start's own (see test/admin.test.ts).
  function as<T>(who: string | null, fn: () => Promise<T>): Promise<T> {
    const storage = (globalThis as Record<symbol, { run: (store: unknown, fn: () => Promise<T>) => Promise<T> } | undefined>)[Symbol.for('tanstack-start:event-storage')]
    const request = new Request('http://localhost/_serverFn/x', { method: 'POST', headers: who ? { cookie: who } : {} })
    return storage!.run({ request, requestUrl: new URL(request.url) }, fn)
  }
  const web = <T>(fn: () => Promise<T>) => as(cookie, fn)
  function ok<T>(out: { ok: true; value: T } | { ok: false; error: string }): T {
    assert.ok(out.ok, `refused: ${!out.ok && out.error}`)
    return out.value
  }

  const fields = (more: Partial<Parameters<Editor['savePost']>[0]> = {}) => ({ title: 'Shared', slug: 'shared', content: 'Words.', tags: ['go'], image: '', summary: '', stage: 0, unlisted: false, ...more })

  const versions = async (post: string) => (await call<{ revisions: RevisionSummary[] }>('list_revisions', { post, limit: 200 })).revisions
  const version = (post: string, revision: number) => call<Revision>('get_revision', { post, revision })
  /// The latest version is the post itself, to the letter and the moment.
  async function matches(id: string) {
    const [now] = await s.rows(`SELECT ${STATE}, updated_at FROM blog_posts WHERE id = $1`, [id])
    const [last] = await s.rows(`SELECT ${STATE}, saved_at AS updated_at FROM post_revisions WHERE post_id = $1 ORDER BY number DESC LIMIT 1`, [id])
    assert.deepEqual(last, now)
  }

  test('every save makes one, whichever way it comes, and says how', async () => {
    const post = await call<Post>('create_post', { title: 'one post', content: 'From the phone.', tags: ['go'] }, phone)
    await matches(post.id)
    await call('update_post', { post: post.id, content: 'From an agent.', summary: 'Short.' })
    await matches(post.id)
    ok(await web(() => editor.savePost(fields({ id: post.id, title: 'One Post', slug: post.slug, content: 'From the desk.\r\n', summary: 'Short.', stage: 2 }))))
    await matches(post.id)
    ok(await web(() => editor.publish(post.id)))
    await matches(post.id)
    await call('unlist_post', { post: post.id }, phone)
    ok(await web(() => editor.setListed({ id: post.id, unlisted: false })))
    await call('unpublish_post', { post: post.id })
    // Asked for what is already so, nothing is saved and nothing is kept.
    await call('unpublish_post', { post: post.id })
    await call('unlist_post', { post: post.id, unlisted: false })
    await matches(post.id)

    const list = await versions(post.id)
    assert.deepEqual(
      list.map((r) => [r.revision, r.action, r.source, r.client, r.changed]),
      [
        [7, 'unpublish', 'mcp', '', ['published']],
        [6, 'list', 'web', '', ['unlisted']],
        [5, 'unlist', 'mcp', 'schier.co for iPhone', ['unlisted']],
        [4, 'publish', 'web', '', ['published']],
        [3, 'update', 'web', '', ['content', 'stage']],
        [2, 'update', 'mcp', '', ['content', 'summary']],
        [1, 'create', 'mcp', 'schier.co for iPhone', []],
      ],
    )
    assert.ok(list.every((r) => !('content' in r)))
    assert.deepEqual(list.map((r) => [words.whatItDid(r), words.whoDidIt(r)]).slice(4), [
      ['Changed the text and stage', 'Web editor'],
      ['Changed the text and summary', 'MCP'],
      ['Created', 'schier.co for iPhone'],
    ])
    assert.equal((await version(post.id, 2)).content, 'From an agent.')
    assert.equal((await version(post.id, 3)).content, 'From the desk.\n', 'as the site saved it')

    // A page at a time, older ones after.
    const page = await call('list_revisions', { post: post.slug, limit: 2, before: 6 })
    assert.equal(page.total, 7)
    assert.deepEqual(page.revisions.map((r: RevisionSummary) => r.revision), [5, 4])
    assert.match(await refused('get_revision', { post: post.id, revision: 99 }), /"one-post" has no version 99/)
    assert.match(await refused('list_revisions', { post: 'nope' }), /No post has the slug or id/)
  })

  test('a version has the markdown to the letter, its files and its widget pins', async () => {
    const content = 'Trailing  \n\ttabs, **bold** and &amp;.\n\n![One](/media/images/a/1.jpg)\n\n```gallery\n![Two](/media/images/a/2.jpg)\n```\n\n```widget hello@1\ncount: 3\n```\n\n```widget dial@2\n```\n\n\n'
    const post = await call<Post>('create_post', { title: 'All of it', content, image: '/media/images/a/3.jpg' })
    await s.rows("INSERT INTO post_media (post_id, key, position) VALUES ($1, 'images/a/spare.jpg', 9)", [post.id])
    await call('update_post', { post: post.id, content: 'Gone.' })
    const first = await version(post.id, 1)
    assert.equal(first.content, content)
    assert.deepEqual(first.media, ['/media/images/a/1.jpg', '/media/images/a/2.jpg'])
    assert.deepEqual(first.widgets, ['hello@1', 'dial@2'])
    assert.equal(first.image, '/media/images/a/3.jpg')
    assert.equal(first.savedAt, post.updatedAt)
    const second = await version(post.id, 2)
    assert.deepEqual(second.media, ['/media/images/a/1.jpg', '/media/images/a/2.jpg', '/media/images/a/spare.jpg'], 'the tray, shown or not')
  })

  test('a save that is refused or fails keeps no version, and neither happens without the other', async () => {
    const post = await call<Post>('create_post', { title: 'Steady', content: 'One.' })
    await call('create_post', { title: 'Taken' })
    for (const args of [{ slug: 'taken' }, { date: 'tomorrow' }, { slug: 'Not A Slug' }]) await refused('update_post', { post: post.id, content: 'Two.', ...args })
    await refused('publish_post', { post: 'taken' })
    assert.equal((await versions(post.id)).length, 1)

    // The version cannot be written, so the save is not made either.
    await s.rows("ALTER TABLE post_revisions ADD CONSTRAINT no_room CHECK (content <> 'Two.')")
    try {
      await refused('update_post', { post: post.id, content: 'Two.' })
      assert.equal((await call('get_post', { post: post.id })).content, 'One.')
      await refused('create_post', { title: 'Never made', content: 'Two.' })
      await refused('get_post', { post: 'never-made' })
    } finally {
      await s.rows('ALTER TABLE post_revisions DROP CONSTRAINT no_room')
    }
    await matches(post.id)
  })

  test('saves at the same moment are each kept in turn, and of two from one reading one gets in', async () => {
    const post = await call<Post>('create_post', { title: 'Busy', content: 'Start.' })
    await Promise.all(Array.from({ length: 8 }, (_, i) => call('update_post', { post: post.id, content: `Save ${i}.` })))
    let list = await versions(post.id)
    assert.deepEqual(list.map((r) => r.revision), [9, 8, 7, 6, 5, 4, 3, 2, 1])
    assert.equal(new Set(list.map((r) => r.savedAt)).size, 9, 'no two at the same moment')
    await matches(post.id)

    const now = await call<Post>('get_post', { post: post.id })
    const both = await Promise.all([
      phone.callTool({ name: 'update_post', arguments: { post: post.id, content: 'Phone.', expectedUpdatedAt: now.updatedAt } }) as Promise<Result>,
      web(() => editor.savePost(fields({ id: post.id, title: 'Busy', slug: 'busy', content: 'Desk.', expectedUpdatedAt: String(now.updatedAt) }))),
      agent.callTool({ name: 'restore_revision', arguments: { post: post.id, revision: 1, expectedUpdatedAt: now.updatedAt } }) as Promise<Result>,
    ])
    assert.equal([!both[0].isError, both[1].ok, !both[2].isError].filter(Boolean).length, 1)
    list = await versions(post.id)
    assert.equal(list.length, 10)
    await matches(post.id)
  })

  test('the web editor is told what the post says now when it was saved somewhere else, and can keep both', async () => {
    const post = ok(await web(() => editor.savePost(fields())))
    await call('update_post', { post: post.id, content: 'From the phone.' }, phone)
    const mine = fields({ id: post.id, content: 'From the desk.', expectedUpdatedAt: post.updatedAt })
    const out = await web(() => editor.savePost(mine))
    assert.ok(!out.ok)
    assert.match(out.error, /has changed since/)
    assert.equal(out.current?.content, 'From the phone.')
    assert.equal((await call('get_post', { post: post.id })).content, 'From the phone.')

    const copy = ok(await web(() => editor.saveCopy(mine)))
    assert.notEqual(copy.id, post.id)
    assert.equal(copy.slug, 'shared-2')
    assert.equal(copy.content, 'From the desk.')
    assert.equal(copy.published, false)
    assert.equal(ok(await web(() => editor.saveCopy(mine))).slug, 'shared-3')
    // Or over it, once it has been seen; the other stays a version.
    ok(await web(() => editor.savePost({ ...mine, expectedUpdatedAt: out.current!.updatedAt })))
    assert.equal((await version(post.id, 2)).content, 'From the phone.')
    // An editor from before this, which does not say, saves as it did.
    ok(await web(() => editor.savePost(fields({ id: post.id, content: 'An old tab.' }))))
  })

  test('a post changed past all this is kept as it was found before the next save', async () => {
    const post = await call<Post>('create_post', { title: 'Found', content: 'One.' })
    await s.rows("UPDATE blog_posts SET content = 'By a script.' WHERE id = $1", [post.id])
    await call('update_post', { post: post.id, content: 'Three.' })
    assert.deepEqual((await versions(post.id)).map((r) => [r.action, r.changed]), [['update', ['content']], ['baseline', ['content']], ['create', []]])
    assert.equal((await version(post.id, 2)).content, 'By a script.')
    // And one with no versions at all, saved by the old site mid-deploy.
    await s.rows('DELETE FROM post_revisions WHERE post_id = $1', [post.id])
    await call('publish_post', { post: post.id })
    assert.deepEqual((await versions(post.id)).map((r) => r.action), ['publish', 'baseline'])
    assert.equal((await version(post.id, 1)).content, 'Three.')
  })

  test('restoring brings back what a draft said, as a new version, and can be undone', async () => {
    const post = await call<Post>('create_post', { title: 'First name', content: 'One.\n\n![](/media/images/a/1.jpg)', tags: ['a'], summary: 'S', stage: 1, unlisted: true })
    const later = await call<Post>('update_post', { post: post.id, title: 'Second name', slug: '', content: 'Two.', tags: ['b'], summary: '', stage: 4, unlisted: false })
    await s.rows('DELETE FROM post_media WHERE post_id = $1', [post.id])
    const { restore } = await version(post.id, 1)
    assert.deepEqual(restore, { expectedUpdatedAt: later.updatedAt, changes: ['title', 'content', 'summary', 'tags', 'stage', 'slug', 'unlisted'], keeps: [], problem: null })
    assert.equal((await call('get_post', { post: post.id })).content, 'Two.', 'looking changes nothing')

    await new Promise((r) => setTimeout(r, 5))
    const back = await call<Post>('restore_revision', { post: post.id, revision: 1, expectedUpdatedAt: later.updatedAt })
    assert.deepEqual([back.title, back.slug, back.content, back.summary, back.tags, back.stage, back.unlisted, back.published], ['First Name', 'first-name', post.content, 'S', ['a'], 1, true, false])
    assert.ok(new Date(back.editedAt) > new Date(later.editedAt))
    assert.deepEqual(await s.rows('SELECT key FROM post_media WHERE post_id = $1', [post.id]), [{ key: 'images/a/1.jpg' }], 'its photo is back in the tray')
    const list = await versions(post.id)
    assert.deepEqual([list[0]!.action, list[0]!.restored, list[0]!.revision, list.length], ['restore', 1, 3, 3])
    assert.equal(words.whatItDid(list[0]!), 'Restored version 1')
    await matches(post.id)

    // Asked again because the answer was lost, it is the same one restore.
    assert.deepEqual(await call('restore_revision', { post: post.id, revision: 1, expectedUpdatedAt: later.updatedAt }), back)
    assert.equal((await versions(post.id)).length, 3)
    // And back again.
    const undone = await call<Post>('restore_revision', { post: post.id, revision: 2, expectedUpdatedAt: back.updatedAt })
    assert.equal(undone.content, 'Two.')
    assert.equal(undone.slug, 'second-name')
    assert.equal((await versions(post.id)).length, 4)
  })

  test('restoring is refused when the post was saved since it was looked at', async () => {
    const post = await call<Post>('create_post', { title: 'Raced', content: 'One.' })
    const two = await call<Post>('update_post', { post: post.id, content: 'Two.' })
    await call('update_post', { post: post.id, content: 'Three.' }, phone)
    assert.match(await refused('restore_revision', { post: post.id, revision: 1, expectedUpdatedAt: two.updatedAt }), /has changed since/)
    assert.match(await refused('restore_revision', { post: post.id, revision: 1 }), /expectedUpdatedAt/, 'it has to be said')
    assert.match(await refused('restore_revision', { post: post.id, revision: 9, expectedUpdatedAt: two.updatedAt }), /has no version 9/)
    const out = await web(() => editor.restoreVersion({ id: post.id, version: 1, expectedUpdatedAt: String(two.updatedAt) }))
    assert.equal(!out.ok && out.current?.content, 'Three.')
    assert.equal((await call('get_post', { post: post.id })).content, 'Three.')
    assert.equal((await versions(post.id)).length, 3)
  })

  test('a published post gets back its words and nothing its readers already had', async () => {
    const post = await call<Post>('create_post', { title: 'Early', content: 'One.', unlisted: true })
    await call('update_post', { post: post.id, title: 'Out There', slug: '', content: 'Two.', unlisted: false })
    const out = await call<Post>('publish_post', { post: post.id })
    await s.rows("INSERT INTO newsletter_sends (id, key, recipients) VALUES ('snd_1', 'post:out-there', 2)")
    const { restore } = await version(post.id, 1)
    assert.deepEqual(restore.changes, ['title', 'content'])
    assert.deepEqual(restore.keeps.map((k) => k.field), ['slug', 'unlisted', 'published'])

    const back = await call<Post>('restore_revision', { post: post.id, revision: 1, expectedUpdatedAt: out.updatedAt })
    assert.deepEqual([back.title, back.content], ['Early', 'One.'])
    assert.deepEqual([back.slug, back.published, back.unlisted, back.date], ['out-there', true, false, out.date], 'address, state, listing and date stay')
    assert.equal((await s.rows('SELECT 1 FROM newsletter_sends')).length, 1)

    // Unpublished since, going back to when it was out does not put it out.
    const draft = await call<Post>('unpublish_post', { post: post.id })
    const again = await call<Post>('restore_revision', { post: post.id, revision: 3, expectedUpdatedAt: draft.updatedAt })
    assert.deepEqual([again.content, again.published], ['Two.', false])
  })

  test('readers are never given a version publishing would refuse, and a taken address stays taken', async () => {
    const post = await call<Post>('create_post', { title: 'Grew', content: '' })
    await call('update_post', { post: post.id, content: '```widget hello@dev\n```' })
    await call('update_post', { post: post.id, content: 'Words.', slug: 'grown' })
    const out = await call<Post>('publish_post', { post: post.id })
    assert.match((await version(post.id, 1)).restore.problem!, /has no content/)
    assert.match(await refused('restore_revision', { post: post.id, revision: 1, expectedUpdatedAt: out.updatedAt }), /has no content/)
    assert.match(await refused('restore_revision', { post: post.id, revision: 2, expectedUpdatedAt: out.updatedAt }), /pins hello@dev/)

    const draft = await call<Post>('unpublish_post', { post: post.id })
    await call('create_post', { title: 'Newcomer', slug: 'grew', content: 'Mine now.' })
    const { restore } = await version(post.id, 2)
    assert.deepEqual(restore.keeps.map((k) => [k.field, k.why]), [['slug', 'Another post has the address "grew" now']])
    const back = await call<Post>('restore_revision', { post: post.id, revision: 2, expectedUpdatedAt: draft.updatedAt })
    assert.deepEqual([back.slug, back.content], ['grown', '```widget hello@dev\n```'])
  })

  test('deleting a post takes its versions with it, and no other post\'s', async () => {
    const [a, b] = [await call<Post>('create_post', { title: 'A' }), await call<Post>('create_post', { title: 'B' })]
    await call('delete_post', { post: a.id })
    assert.deepEqual(await s.rows('SELECT post_id FROM post_revisions'), [{ post_id: b.id }])
  })

  test('only a signed-in session sees or restores a version', async () => {
    const post = await call<Post>('create_post', { title: 'Private', content: 'One.' })
    const now = await call<Post>('update_post', { post: post.id, content: 'Two.' })
    assert.equal(await as(null, () => editor.versionsData({ id: post.id })), null)
    assert.equal(await as('sid=ses_nobody', () => editor.versionsData({ id: post.id, version: 1 })), null)
    await assert.rejects(as(null, () => editor.restoreVersion({ id: post.id, version: 1, expectedUpdatedAt: String(now.updatedAt) })), { name: 'NotAdmin' })
    await assert.rejects(as(null, () => editor.saveCopy(fields())), { name: 'NotAdmin' })
    assert.equal((await call('get_post', { post: post.id })).content, 'Two.')

    const data = (await web(() => editor.versionsData({ id: post.id, version: 1 })))!
    assert.equal(data.total, 2)
    assert.deepEqual(data.shown!.compared, {
      fields: [],
      rows: [
        { kind: 'removed', text: 'Two.' },
        { kind: 'added', text: 'One.' },
      ],
    })
    for (const input of [{ id: post.id, version: 9 }, { id: post.slug }, { id: 'pst_nosuchpost00' }, { id: post.id, version: -1 }]) assert.equal(await web(() => editor.versionsData(input)), null, JSON.stringify(input))

    // Over /mcp there is no way in without a token.
    process.env.MCP_TOKEN = 'the-secret'
    try {
      const route = await handler(app.load, '/src/routes/mcp.ts', 'POST')
      const ask = (auth: string) =>
        route({ request: new Request('http://localhost/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: auth }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_revisions', arguments: { post: post.id } } }) }), params: {} })
      assert.equal((await ask('Bearer wrong')).status, 401)
      assert.equal((await ask('Bearer the-secret')).status, 200)
    } finally {
      delete process.env.MCP_TOKEN
    }
  })

  test('the page is the 404 signed out, and the public pages say nothing of versions', async () => {
    const post = await call<Post>('create_post', { title: 'On the Page', content: 'The old words.' })
    await call('update_post', { post: post.id, content: 'The new words.' })
    await call('publish_post', { post: post.id })
    const server = await devServer({ DATABASE_URL: s.url, MCP_TOKEN: '' })
    try {
      const get = async (path: string, who?: string) => {
        const res = await fetch(server.base + path, { redirect: 'manual', headers: who ? { cookie: who } : {} })
        // Without the dev server's own marks.
        return [res.status, (await res.text()).replace(/ data-tsd-source="[^"]*"/g, '')] as const
      }
      const page = `/admin/versions/${post.id}`
      for (const path of [page, `${page}?version=1`]) {
        const [status, html] = await get(path)
        assert.equal(status, 404, path)
        assert.doesNotMatch(html, /old words/)
      }
      assert.equal((await get(`${page}?version=9`, cookie))[0], 404)
      const [status, html] = await get(`${page}?version=1`, cookie)
      assert.equal(status, 200)
      assert.match(html, /<title>Versions of On the Page/)
      assert.match(html, /<meta name="robots" content="noindex"/)
      assert.match(html, /The <del>new<\/del><ins>old<\/ins> words\./)
      assert.match(html, /Restore this version/)
      for (const path of ['/blog/on-the-page', '/blog', '/blog/rss.xml', '/']) assert.doesNotMatch((await get(path))[1], /old words|admin\/versions/, path)
    } finally {
      server.stop()
    }
  })

  test('the fields that differ are told in words', () => {
    const said = { title: 'A', slug: 'a', content: 'x', summary: '', image: '', tags: ['a'], stage: 0, unlisted: false, accent: '' }
    assert.deepEqual(words.compare(said, { ...said, title: 'B', tags: [], unlisted: true }), {
      fields: [
        { name: 'Title', from: 'A', to: 'B' },
        { name: 'Tags', from: 'a', to: '' },
        { name: 'Listing', from: 'Listed', to: 'Unlisted' },
      ],
      rows: [],
    })
  })
})

// ---------------------------------------------------------------------------

test('what changed is told line by line and word by word, as the app tells it', () => {
  const part = (p: { kind: string; text: string }) => (p.kind === 'removed' ? `[-${p.text}-]` : p.kind === 'added' ? `{+${p.text}+}` : p.text)
  const text = (row: ReturnType<typeof diff>[number]) => (row.kind === 'skipped' ? `skipped ${row.lines}` : row.kind === 'changed' ? `changed ${row.parts.map(part).join('')}` : `${row.kind} ${row.text}`)
  const cases = JSON.parse(readFileSync(new URL('./diff.json', import.meta.url), 'utf8')) as { name: string; from: string; to: string; rows: string[] }[]
  for (const { name, from, to, rows } of cases) assert.deepEqual(diff(from, to).map(text), rows, name)

  // Long texts with nothing in common are quick to give up on.
  const long = (word: string) => Array.from({ length: 5000 }, (_, i) => `${word}${i}`).join('\n')
  assert.equal(diff(long('a'), long('b')).length, 10_000)
})
