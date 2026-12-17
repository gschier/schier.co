// The newsletter and its mailer:
//   node --test test/newsletter.test.ts
//
// Over a scratch database it makes and drops, with a RecordingMailer in
// place of Resend: signing up, confirming, the throttles, expiry,
// unsubscribing, suppression and sending a post (src/server/newsletter.ts),
// and the migration that brought confirmation in. The Resend mailer
// (src/server/mail.ts) is checked against a fake fetch; nothing here
// reaches the network. The form, the pages and the webhook are in
// test/signup.test.ts.

import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { scratch, site, sql } from './help.ts'

type Mail = typeof import('../src/server/mail.ts')
type Newsletter = typeof import('../src/server/newsletter.ts')
type Emails = typeof import('../src/server/emails.ts')
type Db = typeof import('../src/server/db.ts')

let s: Awaited<ReturnType<typeof scratch>>
let app: Awaited<ReturnType<typeof site>>
let mail: Mail
let newsletter: Newsletter
let emails: Emails
let db: Db['db']
let newId: Db['newId']
let recorder: InstanceType<Mail['RecordingMailer']>

const BASE = 'https://schier.test'
const MIGRATION = '20261208120000_newsletter_protection'

before(async () => {
  delete process.env.RESEND_API_KEY
  process.env.BASE_URL = BASE + '/'
  s = await scratch('newsletter')
  app = await site(s.url)
  mail = await app.load<Mail>('/src/server/mail.ts')
  newsletter = await app.load<Newsletter>('/src/server/newsletter.ts')
  emails = await app.load<Emails>('/src/server/emails.ts')
  ;({ db, newId } = await app.load<Db>('/src/server/db.ts'))
})

beforeEach(async () => {
  recorder = new mail.RecordingMailer()
  mail.setMailer(recorder)
  await s.rows('DELETE FROM newsletter_sends')
  await s.rows('DELETE FROM newsletter_subscribers')
  await s.rows('DELETE FROM newsletter_signups')
  await s.rows('DELETE FROM blog_posts')
})

after(async () => {
  mail?.setMailer(null)
  await app?.close()
  await s?.drop()
})

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

async function post(slug: string, fields: { published?: boolean; date?: Date; summary?: string; content?: string } = {}) {
  return db.blogPost.create({
    data: {
      id: newId('pst_'),
      slug,
      title: `The post ${slug}`,
      content: fields.content ?? `# Heading\n\nSome **bold** words and a [link](https://example.com) in ${slug}.`,
      summary: fields.summary ?? '',
      image: '',
      published: fields.published ?? true,
      date: fields.date ?? new Date(Date.now() - HOUR),
    },
  })
}

/// Confirmed subscribers, as the list holds them, made directly.
async function subscribers(...emails: string[]) {
  for (const email of emails) await db.newsletterSubscriber.create({ data: { id: newId('sub_'), email, name: '' } })
}

const row = (email: string) => db.newsletterSubscriber.findFirstOrThrow({ where: { email: { equals: email, mode: 'insensitive' } } })

/// The confirmation link's token in the last email to [to].
function tokenFor(to: string): string {
  const email = recorder.sent.filter((e) => e.to.toLowerCase() === to.toLowerCase()).at(-1)
  assert.ok(email, `no email to ${to}`)
  const match = new RegExp(`${BASE}/newsletter/confirm/([A-Za-z0-9_-]+)`).exec(email.text)
  assert.ok(match, email.text)
  return match[1]
}

/// Moves every signup and confirmation email [ms] into the past, as if
/// that much time had gone by.
async function rewind(ms: number) {
  await s.rows(`UPDATE newsletter_signups SET created_at = created_at - $1 * interval '1 millisecond'`, [ms])
  await s.rows(`UPDATE newsletter_subscribers SET confirm_sent_at = confirm_sent_at - $1 * interval '1 millisecond', created_at = created_at - $1 * interval '1 millisecond'`, [ms])
}

// ---------------------------------------------------------------------------
// The migration

test('the migration counts everyone already on the list as confirmed and changes nothing of theirs', async () => {
  const old = await scratch('newsletter_before', MIGRATION)
  try {
    await old.rows(
      `INSERT INTO newsletter_subscribers (id, created_at, updated_at, email, name, unsubscribed) VALUES
        ('sub_aaaaaaaaaaaa', '2019-01-02 03:04:05', '2020-01-02 03:04:05', 'Reader@Example.com', 'Reader', false),
        ('sub_bbbbbbbbbbbb', '2021-05-06 07:08:09', '2022-05-06 07:08:09', 'gone@example.com', '', true)`,
    )
    const before = await old.rows(`SELECT id, created_at, updated_at, email, name, unsubscribed FROM newsletter_subscribers ORDER BY id`)
    await old.db.query(sql(MIGRATION))
    const after = await old.rows(`SELECT * FROM newsletter_subscribers ORDER BY id`)
    assert.deepEqual(
      after.map(({ id, created_at, updated_at, email, name, unsubscribed }) => ({ id, created_at, updated_at, email, name, unsubscribed })),
      before,
    )
    for (const r of after) {
      assert.equal(r.pending, false)
      assert.equal(r.confirmed_at, null)
      assert.equal(r.confirm_token, null)
      assert.equal(r.suppressed_at, null)
      assert.equal(r.soft_bounces, 0)
    }

    // The one still subscribed is who a send goes to.
    const recipients = await old.rows(`SELECT email FROM newsletter_subscribers WHERE NOT pending AND NOT unsubscribed AND suppressed_at IS NULL`)
    assert.deepEqual(recipients, [{ email: 'Reader@Example.com' }])
  } finally {
    await old.drop()
  }
})

// ---------------------------------------------------------------------------
// Addresses

test('an address must be one plausible address, with nothing that could end a header', () => {
  for (const good of ['ann@example.com', ' Ann.B+news@Mail.Example.co.uk ', "o'brien@example.ie", 'josé@exämple.de', 'a@b.io']) {
    assert.equal(newsletter.validAddress(good), good.trim(), good)
  }
  const long = 'a'.repeat(65) + '@example.com'
  const huge = 'a@' + ['b', 'c', 'd', 'e', 'f'].map((l) => l.repeat(60)).join('.') + '.com'
  for (const bad of [
    '',
    'not an address',
    'ann@',
    '@example.com',
    'ann@example',
    'ann@@example.com',
    'ann@example.com, bob@example.com',
    'ann@example.com;bob@example.com',
    'ann@example.com bob@example.com',
    'ann@example.com\r\nBcc: victim@example.com',
    'ann@example.com\nSubject: hi',
    'ann\u0000@example.com',
    '"Ann" <ann@example.com>',
    'ann@exa_mple.com',
    'ann@-example.com',
    '.ann@example.com',
    'an..n@example.com',
    'ann@192.168.0.1',
    long,
    huge,
  ]) {
    assert.equal(newsletter.validAddress(bad), null, JSON.stringify(bad))
  }
})

// ---------------------------------------------------------------------------
// Signing up and confirming

test('signing up makes a pending subscriber and sends one plain confirmation; only confirming puts them on the list', async () => {
  const asked = await newsletter.requestSubscription(' Ann@Example.com ', { name: 'Buy cheap pills at spam.example', client: '203.0.113.1' })
  assert.deepEqual(asked, { sent: true, held: '' })

  const pending = await row('ann@example.com')
  assert.equal(pending.email, 'Ann@Example.com')
  assert.equal(pending.pending, true)
  assert.equal(pending.confirmedAt, null)
  assert.equal(newsletter.isRecipient(pending), false)
  assert.match(pending.id, /^sub_[a-z0-9]{12}$/)

  assert.equal(recorder.sent.length, 1)
  const [email] = recorder.sent
  assert.equal(email.to, 'Ann@Example.com')
  assert.equal(email.subject, 'Confirm your subscription')
  assert.equal(email.headers, undefined, 'no list headers: it is not the newsletter')
  for (const body of [email.text, email.html]) {
    assert.match(body, /Thanks for signing up! I’ll email you when I publish a new post on schier\.co\./)
    assert.match(body, /Confirm my subscription/)
    assert.match(body, /Didn’t sign up\? You can ignore this email\./)
    assert.doesNotMatch(body, /pills|spam\.example|unsubscribe/i, "nothing of the form's, and no other content")
  }
  const token = tokenFor('ann@example.com')
  const url = `${BASE}/newsletter/confirm/${token}`
  assert.ok(email.text.includes(`Confirm my subscription\n${url}\n`))
  assert.ok(email.html.includes(`<p><a href="${url}">Confirm my subscription</a></p>`))
  assert.ok(token.length >= 40)
  assert.equal(pending.confirmToken?.length, 64, 'kept as a hash')
  assert.notEqual(pending.confirmToken, token)

  // Looking the link up, as its page does, changes nothing.
  assert.equal((await newsletter.confirmationFor(token))?.id, pending.id)
  assert.equal((await row('ann@example.com')).pending, true)

  const confirmed = await newsletter.confirm(token)
  assert.equal(confirmed?.id, pending.id)
  assert.equal(confirmed?.pending, false)
  assert.ok(confirmed?.confirmedAt)
  assert.equal(confirmed?.confirmToken, null)
  assert.equal(newsletter.isRecipient(confirmed!), true)
  assert.equal(recorder.sent.length, 1, 'no welcome email')

  // A link works once.
  assert.equal(await newsletter.confirm(token), null)
  assert.equal(await newsletter.confirmationFor(token), null)
  assert.equal(await newsletter.confirm('not-a-token'), null)
  assert.equal(await newsletter.confirm(''), null)

  await assert.rejects(newsletter.requestSubscription('  '), /email address is required/)
})

test('signing up again sends nothing to an address on the list, and nothing more than once a day to a pending one', async () => {
  await subscribers('on@example.com')
  assert.deepEqual(await newsletter.requestSubscription('ON@example.com', { client: 'a' }), { sent: false, held: 'subscribed' })
  assert.equal(recorder.sent.length, 0)

  await newsletter.requestSubscription('wait@example.com', { client: 'a' })
  assert.deepEqual(await newsletter.requestSubscription('wait@example.com', { client: 'b' }), { sent: false, held: 'address' })
  assert.equal(recorder.sent.length, 1)
  assert.equal(await db.newsletterSubscriber.count({ where: { email: 'wait@example.com' } }), 1)

  // A day later a fresh link goes, and the first no longer works.
  const first = tokenFor('wait@example.com')
  await rewind(DAY + 1000)
  assert.deepEqual(await newsletter.requestSubscription('wait@example.com', { client: 'a' }), { sent: true, held: '' })
  const second = tokenFor('wait@example.com')
  assert.notEqual(first, second)
  assert.equal(await newsletter.confirm(first), null)
  assert.equal((await newsletter.confirm(second))?.pending, false)

  const signups = await s.rows<{ email: string; sent: boolean; held: string }>(`SELECT email, sent, held FROM newsletter_signups ORDER BY id`)
  assert.deepEqual(signups, [
    { email: 'on@example.com', sent: false, held: 'subscribed' },
    { email: 'wait@example.com', sent: true, held: '' },
    { email: 'wait@example.com', sent: false, held: 'address' },
    { email: 'wait@example.com', sent: true, held: '' },
  ])
})

test('someone who unsubscribed is never put back by signing up, only by confirming again', async () => {
  await subscribers('cat@example.com')
  const cat = await row('cat@example.com')
  const gone = await newsletter.unsubscribe(cat.id)
  assert.equal(gone?.unsubscribed, true)
  assert.equal(gone?.email, 'cat@example.com')
  assert.equal((await newsletter.unsubscribe(cat.id))?.unsubscribed, true)
  assert.equal(await newsletter.unsubscribe('sub_nobody'), null)

  assert.deepEqual(await newsletter.requestSubscription('cat@example.com'), { sent: true, held: '' })
  const asked = await row('cat@example.com')
  assert.equal(asked.unsubscribed, true, 'still unsubscribed')
  assert.equal(newsletter.isRecipient(asked), false)
  assert.equal(recorder.sent[0].subject, 'Confirm your subscription')

  const back = await newsletter.confirm(tokenFor('cat@example.com'))
  assert.equal(back?.id, cat.id)
  assert.equal(back?.unsubscribed, false)
  assert.equal(newsletter.isRecipient(back!), true)
})

test('confirmation emails are throttled per client and site-wide, in the database, and what is held is sent nothing', async () => {
  const lines: string[] = []
  const log = console.log
  console.log = (...args: unknown[]) => void lines.push(args.join(' '))
  try {
    for (let i = 0; i < newsletter.PER_CLIENT_PER_HOUR; i++) assert.equal((await newsletter.requestSubscription(`c${i}@example.com`, { client: '198.51.100.7' })).sent, true)
    assert.deepEqual(await newsletter.requestSubscription('one-more@example.com', { client: '198.51.100.7' }), { sent: false, held: 'client' })
    assert.equal(await db.newsletterSubscriber.count({ where: { email: 'one-more@example.com' } }), 0, 'and no pending row is made')
    assert.ok(lines.some((l) => /no confirmation email to o\*\*\*@example\.com from 198\.51\.100\.7: held \(client\)/.test(l)), lines.join('\n'))

    // Other clients go on, up to the site's cap.
    let n = newsletter.PER_CLIENT_PER_HOUR
    for (; n < newsletter.SITE_PER_HOUR; n++) assert.equal((await newsletter.requestSubscription(`s${n}@example.com`, { client: `10.0.0.${n}` })).sent, true)
    assert.deepEqual(await newsletter.requestSubscription('late@example.com', { client: '10.9.9.9' }), { sent: false, held: 'site' })
    assert.equal(recorder.sent.length, newsletter.SITE_PER_HOUR)

    // An hour on, both open again.
    await rewind(HOUR + 1000)
    assert.equal((await newsletter.requestSubscription('one-more@example.com', { client: '198.51.100.7' })).sent, true)
  } finally {
    console.log = log
  }
})

test('pending signups and confirmation links last a week', async () => {
  await subscribers('old@example.com')
  await newsletter.requestSubscription('stale@example.com')
  const staleToken = tokenFor('stale@example.com')
  await newsletter.unsubscribe((await row('old@example.com')).id)
  await newsletter.requestSubscription('old@example.com')
  const oldToken = tokenFor('old@example.com')
  // A confirmation that bounced: kept, so the address is never mailed again.
  await newsletter.requestSubscription('bounced@example.com')
  await newsletter.suppress('bounced@example.com', 'hard bounce')

  await rewind(7 * DAY + 1000)
  await newsletter.requestSubscription('fresh@example.com')
  const bounced = await row('bounced@example.com')
  assert.ok(bounced.pending && bounced.suppressedAt, 'a suppressed signup outlives the week')
  assert.deepEqual(await newsletter.requestSubscription('bounced@example.com'), { sent: false, held: 'suppressed' })

  // Touching the list deleted the week-old pending signup, forgot the
  // week-old link of the one who unsubscribed and kept them, and dropped
  // week-old rows of the signup log.
  assert.equal(await db.newsletterSubscriber.count({ where: { email: 'stale@example.com' } }), 0)
  const old = await row('old@example.com')
  assert.equal(old.unsubscribed, true)
  assert.equal(old.confirmToken, null)
  assert.equal(await newsletter.confirm(staleToken), null)
  assert.equal(await newsletter.confirm(oldToken), null)
  assert.deepEqual(await s.rows(`SELECT email, held FROM newsletter_signups ORDER BY id`), [
    { email: 'fresh@example.com', held: '' },
    { email: 'bounced@example.com', held: 'suppressed' },
  ])
  assert.equal((await row('fresh@example.com')).pending, true)

  // A link six days old still works.
  await rewind(6 * DAY)
  assert.equal((await newsletter.confirm(tokenFor('fresh@example.com')))?.pending, false)
})

// ---------------------------------------------------------------------------
// Bounces and complaints

test('a hard bounce or complaint suppresses an address, keeping why and when; a soft bounce is only counted', async () => {
  await subscribers('hard@example.com', 'soft@example.com')
  assert.equal(await newsletter.suppress('HARD@example.com', 'hard bounce: Permanent'), true)
  assert.equal(await newsletter.suppress('hard@example.com', 'complaint'), true)
  const hard = await row('hard@example.com')
  assert.ok(hard.suppressedAt)
  assert.equal(hard.suppressedReason, 'hard bounce: Permanent', 'the first reason stays')
  assert.equal(newsletter.isRecipient(hard), false)

  assert.equal(await newsletter.softBounce('soft@example.com'), true)
  assert.equal(await newsletter.softBounce('soft@example.com'), true)
  const soft = await row('soft@example.com')
  assert.equal(soft.softBounces, 2)
  assert.equal(soft.suppressedAt, null)
  // A complaint about an address with no row (a signup deleted after its
  // week) is kept as a suppressed row of its own.
  assert.equal(await newsletter.suppress('late@example.com', 'complaint'), false)
  const late = await row('late@example.com')
  assert.equal(late.suppressedReason, 'complaint')
  assert.equal(newsletter.isRecipient(late), false)
  assert.equal(await newsletter.suppress('not an address', 'complaint'), false)

  // A suppressed address signing up again is sent nothing.
  assert.deepEqual(await newsletter.requestSubscription('hard@example.com'), { sent: false, held: 'suppressed' })
  assert.deepEqual(await newsletter.requestSubscription('late@example.com'), { sent: false, held: 'suppressed' })
  assert.equal(recorder.sent.length, 0)

  assert.deepEqual(await newsletter.subscriberCounts(), { confirmed: 1, pending: 0, unsubscribed: 0, suppressed: 2 })
})

// ---------------------------------------------------------------------------
// Sending

test('a send goes to confirmed subscribers only, with List-Unsubscribe, is recorded, and is refused a second time', async () => {
  await post('fresh', { summary: 'What the post is about.' })
  await subscribers('one@example.com', 'two@example.com', 'gone@example.com', 'bounced@example.com')
  await newsletter.unsubscribe((await row('gone@example.com')).id)
  await newsletter.suppress('bounced@example.com', 'complaint')
  await newsletter.requestSubscription('pending@example.com')
  recorder.sent.length = 0

  assert.deepEqual(await newsletter.subscriberCounts(), { confirmed: 2, pending: 1, unsubscribed: 1, suppressed: 1 })
  assert.deepEqual(await newsletter.sendStatus(await db.blogPost.findUniqueOrThrow({ where: { slug: 'fresh' } })), { send: null, canSend: true, reason: null })

  const result = await newsletter.sendPost('fresh')
  assert.equal(result.recipients, 2)
  assert.equal(result.failed, 0)
  assert.equal(result.dryRun, false)
  assert.deepEqual(recorder.sent.map((e) => e.to).sort(), ['one@example.com', 'two@example.com'])

  const one = await row('one@example.com')
  const email = recorder.sent.find((e) => e.to === 'one@example.com')!
  assert.equal(email.subject, 'The post fresh')
  const unsubscribe = `${BASE}/newsletter/unsubscribe/${one.id}`
  for (const body of [email.text, email.html]) {
    assert.ok(body.includes(`${BASE}/blog/fresh`))
    assert.ok(body.includes('What the post is about.'))
    assert.ok(body.includes(unsubscribe))
  }
  assert.deepEqual(email.headers, { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' })
  assert.deepEqual(result.sample?.to, 'one@example.com')

  assert.deepEqual(await s.rows(`SELECT key, description, recipients FROM newsletter_sends`), [
    { key: 'post:fresh', description: 'The post fresh', recipients: 2 },
  ])

  await assert.rejects(newsletter.sendPost('fresh'), /already went out for "fresh"/)
  await assert.rejects(newsletter.sendPost('fresh', { dryRun: true }), /already went out/)
  assert.equal(recorder.sent.length, 2)
  const status = await newsletter.sendStatus(await db.blogPost.findUniqueOrThrow({ where: { slug: 'fresh' } }))
  assert.equal(status.canSend, false)
  assert.equal(status.send?.key, 'post:fresh')
})

test('with email not set up a send is refused and nothing recorded; a dry run still works', async () => {
  await post('fresh')
  await subscribers('one@example.com')
  mail.setMailer(null) // no RESEND_API_KEY: the console mailer
  try {
    assert.equal(mail.mailConfigured(), false)
    await assert.rejects(newsletter.sendPost('fresh'), /Email is not set up on this site \(RESEND_API_KEY is not set\), so a send would reach nobody/)
    await assert.rejects(newsletter.sendPost('fresh', { to: 'one@example.com' }), /Email is not set up/)
    assert.equal((await newsletter.sendPost('fresh', { dryRun: true })).recipients, 1)
    assert.deepEqual(await s.rows(`SELECT 1 FROM newsletter_sends`), [])
  } finally {
    mail.setMailer(recorder)
  }
  assert.equal(mail.mailConfigured(), true)
  assert.equal((await newsletter.sendPost('fresh')).recipients, 1)
})

test('a dry run renders the first email and counts, and sends and records nothing', async () => {
  await post('fresh', { content: '## Intro\n\n```js\nconst code = 1\n```\n\nThe **_first_** words of the [post](/x) --- here. ![img](/a.png) <b>More</b>.' })
  await subscribers('one@example.com', 'two@example.com')

  const result = await newsletter.sendPost('fresh', { dryRun: true })
  assert.equal(result.dryRun, true)
  assert.equal(result.recipients, 2)
  assert.equal(result.failed, 0)
  assert.equal(result.sample?.to, 'one@example.com')
  assert.ok(result.sample?.text.includes('Intro The first words of the post — here. More.'), result.sample?.text)
  assert.equal(recorder.sent.length, 0)
  assert.deepEqual(await s.rows(`SELECT 1 FROM newsletter_sends`), [])

  // Nothing was claimed, so the real send still goes.
  assert.equal((await newsletter.sendPost('fresh')).recipients, 2)
})

test('a post is refused when missing, unpublished, too old, or sent by the Go site', async () => {
  await subscribers('one@example.com')
  await post('draft', { published: false })
  await post('old', { date: new Date(Date.now() - 25 * HOUR) })
  const legacy = await post('legacy')
  await db.newsletterSend.create({ data: { id: newId('snd_'), key: legacy.id, description: 'Blog Post: legacy', recipients: 100 } })

  await assert.rejects(newsletter.sendPost('nope'), /No post has the slug "nope"/)
  await assert.rejects(newsletter.sendPost('draft'), /"draft" is not published/)
  await assert.rejects(newsletter.sendPost('draft', { dryRun: true }), /not published/)
  await assert.rejects(newsletter.sendPost('old'), /dated more than a day ago/)
  await assert.rejects(newsletter.sendPost('legacy'), /already went out for "legacy"/)
  assert.equal(recorder.sent.length, 0)
  assert.equal((await s.rows(`SELECT 1 FROM newsletter_sends`)).length, 1)
})

test('a failed email is counted and the rest still go; if all fail nothing is recorded', async () => {
  await post('fresh')
  await subscribers('one@example.com', 'bad@example.com', 'three@example.com')

  recorder.fail = () => true
  await assert.rejects(newsletter.sendPost('fresh'), /Every email for "fresh" failed \(3\).*recording mailer refused/)
  assert.deepEqual(await s.rows(`SELECT 1 FROM newsletter_sends`), [])

  recorder.fail = (e) => e.to === 'bad@example.com'
  const result = await newsletter.sendPost('fresh')
  assert.equal(result.recipients, 2)
  assert.equal(result.failed, 1)
  assert.deepEqual(await s.rows(`SELECT key, recipients FROM newsletter_sends`), [{ key: 'post:fresh', recipients: 2 }])
})

test('a test send goes to one confirmed subscriber and does not block the real send', async () => {
  await post('fresh')
  await subscribers('greg@example.com', 'two@example.com')
  await newsletter.requestSubscription('pending@example.com')
  recorder.sent.length = 0

  const result = await newsletter.sendPost('fresh', { to: 'greg@example.com' })
  assert.equal(result.recipients, 1)
  assert.deepEqual(recorder.sent.map((e) => e.to), ['greg@example.com'])
  const [sent] = await s.rows<{ key: string }>(`SELECT key FROM newsletter_sends`)
  assert.match(sent.key, /^TEST:greg@example\.com:\d+:post:fresh$/)
  await assert.rejects(newsletter.sendPost('fresh', { to: 'stranger@example.com' }), /No subscriber has the address/)
  await assert.rejects(newsletter.sendPost('fresh', { to: 'pending@example.com' }), /has not confirmed/)

  assert.equal((await newsletter.sendPost('fresh')).recipients, 2)
})

test('a summary falls back to the first fifty words of the content', () => {
  const words = Array.from({ length: 80 }, (_, i) => `w${i}`).join(' ')
  const summary = emails.postSummary({ summary: '', content: `# Title\n\n${words}` })
  assert.equal(summary, 'Title ' + words.split(' ').slice(0, 49).join(' ') + '…')
  assert.equal(emails.postSummary({ summary: '  Given.  ', content: words }), 'Given.')
  assert.equal(emails.readMinutes(words), 1)
})

test("a post's email carries its words, not a gallery's markdown (the email has no post images)", () => {
  const content = '```gallery\n![A](/media/images/a/1.jpg)\n![B](/media/video/1-ab.mp4)\n```\n\nThe opening words of the post.\n\nMore.'
  const email = emails.newPostEmail({ slug: 'a-post', title: 'A Post', summary: '', content }, { id: 'sub_x', name: 'Reader' })
  assert.match(email.text, /The opening words of the post\. More\./)
  assert.doesNotMatch(email.text + email.html, /gallery|!\[|\/media\//)
})

test('the Resend mailer posts the email as JSON, with its headers, and throws on a refusal', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  let answer = new Response('{"id":"x"}', { status: 200 })
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! })
    return answer
  }) as typeof fetch

  const resend = new mail.ResendMailer({ key: 're_test', fetch: fake })
  const email = { to: 'one@example.com', subject: 'Hello', text: 'Hi there', html: '<p>Hi there</p>' }
  await resend.send(email)

  assert.equal(calls.length, 1)
  const [{ url, init }] = calls
  assert.equal(url, 'https://api.resend.com/emails')
  assert.equal(init.method, 'POST')
  const headers = init.headers as Record<string, string>
  assert.equal(headers.Authorization, 'Bearer re_test')
  assert.equal(headers['Content-Type'], 'application/json')
  assert.ok(init.signal instanceof AbortSignal)
  assert.deepEqual(JSON.parse(init.body as string), {
    from: 'Gregory Schier <greg@mail.schier.co>',
    reply_to: 'greg@schier.co',
    to: ['one@example.com'],
    subject: 'Hello',
    text: 'Hi there',
    html: '<p>Hi there</p>',
  })

  calls.length = 0
  const list = { 'List-Unsubscribe': '<https://schier.test/newsletter/unsubscribe/sub_x>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
  await resend.send({ ...email, headers: list })
  assert.deepEqual(JSON.parse(calls[0].init.body as string).headers, list)

  answer = new Response('{"statusCode":422,"message":"Invalid `from` field."}', { status: 422 })
  await assert.rejects(resend.send(email), /Resend answered 422: .*Invalid `from` field/)

  const broken = new mail.ResendMailer({ key: 're_test', fetch: (async () => { throw new Error('connection refused') }) as typeof fetch })
  await assert.rejects(broken.send(email), /Resend: connection refused/)

  const custom = new mail.ResendMailer({ key: 'k', from: 'Someone <a@b.c>', replyTo: 'r@b.c', fetch: fake })
  calls.length = 0
  answer = new Response('{}', { status: 200 })
  await custom.send(email)
  const body = JSON.parse(calls[0].init.body as string)
  assert.equal(body.from, 'Someone <a@b.c>')
  assert.equal(body.reply_to, 'r@b.c')
})

test('the environment picks the mailer: Resend with a key, else the console', () => {
  const saved = { ...process.env }
  try {
    delete process.env.RESEND_API_KEY
    assert.ok(mail.mailerFromEnv() instanceof mail.LogMailer)
    process.env.RESEND_API_KEY = ' re_key '
    process.env.MAIL_FROM = 'Greg <g@mail.example.com>'
    process.env.REPLY_TO = ''
    const m = mail.mailerFromEnv()
    assert.ok(m instanceof mail.ResendMailer)
    assert.equal((m as InstanceType<Mail['ResendMailer']>).from, 'Greg <g@mail.example.com>')
    assert.equal((m as InstanceType<Mail['ResendMailer']>).replyTo, 'greg@schier.co')
  } finally {
    for (const name of ['RESEND_API_KEY', 'MAIL_FROM', 'REPLY_TO']) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  }
})
