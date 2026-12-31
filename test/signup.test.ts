// The newsletter's form, pages and webhook (BRIEF.md, Newsletter
// protection):
//   node --test test/signup.test.ts
//
// Over a scratch database it makes and drops, with a RecordingMailer in
// place of Resend and a fake in place of Cloudflare's siteverify (answering
// as Cloudflare documents its test secret keys do): the subscription form,
// the confirm and unsubscribe pages' POSTs and Resend's webhook through
// their route handlers; then the pages themselves, opened from a dev server
// of the site's own, to show a visit changes nothing. Nothing here reaches
// the network.

import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { devServer, handler, scratch, site } from './help.ts'

type Mail = typeof import('../src/server/mail.ts')
type Newsletter = typeof import('../src/server/newsletter.ts')
type Turnstile = typeof import('../src/server/turnstile.ts')
type Webhook = typeof import('../src/server/resendWebhook.ts')
type Db = typeof import('../src/server/db.ts')

let s: Awaited<ReturnType<typeof scratch>>
let app: Awaited<ReturnType<typeof site>>
let mail: Mail
let newsletter: Newsletter
let turnstile: Turnstile
let webhook: Webhook
let db: Db['db']
let newId: Db['newId']
let recorder: InstanceType<Mail['RecordingMailer']>

const BASE = 'https://schier.test'
const HOST = 'schier.test'

/// Cloudflare's documented test keys
/// (https://developers.cloudflare.com/turnstile/troubleshooting/testing/):
/// a secret that always passes and one that always fails, and the dummy
/// token their widgets hand out.
const PASSES = '1x0000000000000000000000000000000AA'
const FAILS = '2x0000000000000000000000000000000AA'
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX'

/// A made-up webhook secret in Resend's form.
const SECRET = 'whsec_' + Buffer.from('a webhook secret for the tests only').toString('base64')

const ENV = ['TURNSTILE_SECRET_KEY', 'TURNSTILE_SITE_KEY', 'RESEND_WEBHOOK_SECRET', 'RESEND_API_KEY'] as const
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))

before(async () => {
  for (const k of ENV) delete process.env[k]
  process.env.BASE_URL = BASE
  s = await scratch('signup')
  app = await site(s.url)
  mail = await app.load<Mail>('/src/server/mail.ts')
  newsletter = await app.load<Newsletter>('/src/server/newsletter.ts')
  turnstile = await app.load<Turnstile>('/src/server/turnstile.ts')
  webhook = await app.load<Webhook>('/src/server/resendWebhook.ts')
  ;({ db, newId } = await app.load<Db>('/src/server/db.ts'))
})

beforeEach(async () => {
  recorder = new mail.RecordingMailer()
  mail.setMailer(recorder)
  for (const k of ENV) delete process.env[k]
  await s.rows('DELETE FROM newsletter_subscribers')
  await s.rows('DELETE FROM newsletter_signups')
})

after(async () => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  mail?.setMailer(null)
  turnstile?.setTurnstileFetch(null)
  await app?.close()
  await s?.drop()
})

async function call(route: string, method: string, request: Request, params: Record<string, string> = {}) {
  return (await handler(app.load, route, method))({ request, params })
}

const SUBSCRIBE = '/src/routes/forms/newsletter/subscribe.ts'

/// [fields] posted to the form as a browser on the site's own page posts
/// them, unless [headers] say otherwise (null drops one).
function form(fields: Record<string, string>, headers: Record<string, string | null> = {}) {
  const all: Record<string, string | null> = {
    host: HOST,
    origin: BASE,
    'content-type': 'application/x-www-form-urlencoded',
    'x-real-ip': '203.0.113.9',
    ...headers,
  }
  return new Request(BASE + '/forms/newsletter/subscribe', {
    method: 'POST',
    headers: Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== null)),
    body: new URLSearchParams(fields).toString(),
  })
}

const subscribe = (fields: Record<string, string>, headers?: Record<string, string | null>) => call(SUBSCRIBE, 'POST', form(fields, headers))

const row = (email: string) => db.newsletterSubscriber.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })

async function confirmed(email: string, more: Record<string, unknown> = {}) {
  return db.newsletterSubscriber.create({ data: { id: newId('sub_'), email, name: '', ...more } })
}

/// The confirmation link's token in the last email to [to].
function tokenFor(to: string): string {
  const email = recorder.sent.filter((e) => e.to.toLowerCase() === to.toLowerCase()).at(-1)
  assert.ok(email, `no email to ${to}`)
  return /\/newsletter\/confirm\/([A-Za-z0-9_-]+)/.exec(email.text)![1]
}

/// A response as the reader sees it: its status, where it goes, and what it says.
const answer = async (res: Response) => ({ status: res.status, location: res.headers.get('location'), body: await res.text() })

// ---------------------------------------------------------------------------

describe('the subscription form', () => {
  test('signs up an address: a pending subscriber, one confirmation email, and the thanks page', async () => {
    const res = await subscribe({ email: 'reader@example.com', username: '' })
    assert.equal(res.status, 303)
    assert.equal(res.headers.get('location'), '/newsletter/thanks')
    const subscriber = await row('reader@example.com')
    assert.equal(subscriber?.pending, true)
    assert.deepEqual(recorder.sent.map((e) => [e.to, e.subject]), [['reader@example.com', 'Confirm your subscription']])
    assert.deepEqual(await s.rows('SELECT email, client, sent FROM newsletter_signups'), [{ email: 'reader@example.com', client: '203.0.113.9', sent: true }])
  })

  test('answers the same whether the address is new, pending, subscribed, unsubscribed or throttled', async () => {
    await confirmed('on@example.com')
    await confirmed('gone@example.com', { unsubscribed: true })
    await subscribe({ email: 'waiting@example.com' })
    const expected = await answer(await subscribe({ email: 'new@example.com' }))
    assert.deepEqual(expected, { status: 303, location: '/newsletter/thanks', body: '' })
    for (const email of ['waiting@example.com', 'ON@example.com', 'gone@example.com', 'new@example.com']) {
      assert.deepEqual(await answer(await subscribe({ email })), expected, email)
    }
    // Sent: the two new addresses, and the one that unsubscribed, which
    // returns only by confirming.
    assert.deepEqual(recorder.sent.map((e) => e.to).sort(), ['gone@example.com', 'new@example.com', 'waiting@example.com'])
    assert.equal((await row('gone@example.com'))?.unsubscribed, true)
  })

  test('is refused without an Origin, or from another site', async () => {
    for (const origin of [null, 'https://evil.example', 'null', 'http://schier.test.evil.example']) {
      const res = await subscribe({ email: 'victim@example.com' }, { origin })
      assert.equal(res.status, 403, String(origin))
    }
    assert.equal(await row('victim@example.com'), null)
    assert.equal(recorder.sent.length, 0)
  })

  test('refuses what is not one plausible address, and sends nothing', async () => {
    assert.equal((await subscribe({ email: '' })).status, 400)
    for (const email of ['not an address', 'a@example.com, b@example.com', 'a@example.com\r\nBcc: b@example.com', 'x'.repeat(250) + '@example.com']) {
      const res = await subscribe({ email })
      assert.equal(res.status, 400, JSON.stringify(email))
      assert.match(await res.text(), /not an email address/)
    }
    assert.equal(await db.newsletterSubscriber.count(), 0)
    assert.equal(recorder.sent.length, 0)
  })

  test('a filled-in honeypot goes to the thanks page and sends nothing', async () => {
    const res = await subscribe({ email: 'bot@example.com', username: 'gotcha' })
    assert.equal(res.status, 303)
    assert.equal(res.headers.get('location'), '/newsletter/thanks')
    assert.equal(await row('bot@example.com'), null)
    assert.equal(recorder.sent.length, 0)
  })

  test('with Turnstile set up, a signup needs a token Cloudflare passes (its test keys)', async () => {
    const asked: URLSearchParams[] = []
    // Answers as Cloudflare does for its test secrets.
    turnstile.setTurnstileFetch((async (url: string | URL | Request, init?: RequestInit) => {
      assert.equal(String(url), 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
      const body = new URLSearchParams(String(init!.body))
      asked.push(body)
      const success = body.get('secret') === PASSES
      return Response.json({ success, 'error-codes': success ? [] : ['invalid-input-response'] })
    }) as typeof fetch)
    try {
      process.env.TURNSTILE_SITE_KEY = '1x00000000000000000000BB'

      process.env.TURNSTILE_SECRET_KEY = PASSES
      const passed = await subscribe({ email: 'person@example.com', 'cf-turnstile-response': DUMMY_TOKEN })
      assert.equal(passed.status, 303)
      assert.equal((await row('person@example.com'))?.pending, true)
      assert.equal(asked.length, 1)
      assert.equal(asked[0].get('response'), DUMMY_TOKEN)
      assert.equal(asked[0].get('remoteip'), '203.0.113.9')

      // No token at all: refused without asking Cloudflare.
      const none = await subscribe({ email: 'script@example.com' })
      assert.equal(none.status, 403)
      assert.match(await none.text(), /could not check that a person sent it/)
      assert.equal(asked.length, 1)

      process.env.TURNSTILE_SECRET_KEY = FAILS
      const failed = await subscribe({ email: 'bot@example.com', 'cf-turnstile-response': DUMMY_TOKEN })
      assert.equal(failed.status, 403)
      assert.equal(asked.length, 2)

      // Cloudflare out of reach: refused too.
      turnstile.setTurnstileFetch((async () => {
        throw new Error('offline')
      }) as typeof fetch)
      process.env.TURNSTILE_SECRET_KEY = PASSES
      assert.equal((await subscribe({ email: 'later@example.com', 'cf-turnstile-response': DUMMY_TOKEN })).status, 403)

      assert.deepEqual(recorder.sent.map((e) => e.to), ['person@example.com'])
      assert.equal(await row('bot@example.com'), null)
    } finally {
      turnstile.setTurnstileFetch(null)
    }
  })
})

// ---------------------------------------------------------------------------

describe('the confirm and unsubscribe pages', () => {
  const CONFIRM = '/src/routes/newsletter/confirm/$token.tsx'
  const UNSUBSCRIBE = '/src/routes/newsletter/unsubscribe/$id.tsx'
  const post = (path: string, body = '', headers: Record<string, string> = { host: HOST, origin: BASE, 'content-type': 'application/x-www-form-urlencoded' }) =>
    new Request(BASE + path, { method: 'POST', headers, body })

  test('only a fresh confirmation challenge from our page can consume a link', async (t) => {
    const email = 'ann@example.com'
    await subscribe({ email })
    const token = tokenFor(email)
    const path = `/newsletter/confirm/${token}`
    const body = 'cf-turnstile-response=' + DUMMY_TOKEN
    const send = (request = post(path, body)) => call(CONFIRM, 'POST', request, { token })
    const checked: string[] = []
    let answer: { success: boolean; action?: string } = { success: true, action: 'newsletter-confirm' }
    turnstile.setTurnstileFetch((async (_url, init) => {
      const fields = new URLSearchParams(String(init?.body))
      checked.push(fields.get('response')!)
      assert.equal(fields.get('secret'), PASSES)
      assert.ok(!String(init?.body).includes(token))
      return Response.json(answer)
    }) as typeof fetch)
    t.after(() => turnstile.setTurnstileFetch(null))

    process.env.TURNSTILE_SECRET_KEY = PASSES
    assert.equal((await send()).status, 403)
    delete process.env.TURNSTILE_SECRET_KEY
    process.env.TURNSTILE_SITE_KEY = '1x00000000000000000000BB'
    assert.equal((await send()).status, 403)
    assert.equal((await subscribe({ email: 'other@example.com' })).status, 403)
    process.env.TURNSTILE_SECRET_KEY = PASSES
    assert.equal((await send(post(path))).status, 403)
    assert.equal((await send(post(path, body, { host: HOST }))).status, 403)
    assert.equal((await send(post(path, body, { host: HOST, origin: 'https://evil.example' }))).status, 403)
    assert.deepEqual(checked, [])
    for (answer of [{ success: false }, { success: true }, { success: true, action: 'signup' }]) {
      assert.equal((await send()).status, 403)
      assert.equal((await row(email))?.pending, true)
    }
    answer = { success: true, action: 'newsletter-confirm' }
    assert.equal((await send(post(path, 'cf-turnstile-response=fresh'))).status, 204)
    assert.deepEqual(checked, [DUMMY_TOKEN, DUMMY_TOKEN, DUMMY_TOKEN, 'fresh'])
    assert.equal((await row(email))?.pending, false)
    assert.equal((await send()).status, 410)
  })

  test('expiry during verification still prevents confirmation', async (t) => {
    const email = 'late@example.com'
    await subscribe({ email })
    const token = tokenFor(email)
    process.env.TURNSTILE_SITE_KEY = '1x00000000000000000000BB'
    process.env.TURNSTILE_SECRET_KEY = PASSES
    turnstile.setTurnstileFetch((async () => {
      await s.rows("UPDATE newsletter_subscribers SET confirm_sent_at = now() - interval '8 days' WHERE email = $1", [email])
      return Response.json({ success: true, action: 'newsletter-confirm' })
    }) as typeof fetch)
    t.after(() => turnstile.setTurnstileFetch(null))
    const res = await call(CONFIRM, 'POST', post(`/newsletter/confirm/${token}`, 'cf-turnstile-response=fresh'), { token })
    assert.equal(res.status, 410)
    assert.equal(await row(email), null)
  })

  test("without keys the Confirm button's POST puts the address on the list and a dead link goes back to its page", async () => {
    await subscribe({ email: 'ann@example.com' })
    const token = tokenFor('ann@example.com')
    const path = `/newsletter/confirm/${token}`

    const res = await call(CONFIRM, 'POST', post(path), { token })
    assert.equal(res.status, 303)
    assert.equal(res.headers.get('location'), '/newsletter/confirmed')
    assert.equal((await row('ann@example.com'))?.pending, false)

    const again = await call(CONFIRM, 'POST', post(path), { token })
    assert.equal(again.status, 303)
    assert.equal(again.headers.get('location'), path)

    const foreign = await call(CONFIRM, 'POST', post(path, '', { host: HOST, origin: 'https://evil.example' }), { token })
    assert.equal(foreign.status, 403)
  })

  test('the Unsubscribe button and a mail app’s one-click POST both unsubscribe', async () => {
    const one = await confirmed('one@example.com')
    const two = await confirmed('two@example.com')

    const button = await call(UNSUBSCRIBE, 'POST', post(`/newsletter/unsubscribe/${one.id}`), { id: one.id })
    assert.equal(button.status, 303)
    assert.equal(button.headers.get('location'), `/newsletter/unsubscribe/${one.id}`)
    assert.equal((await row('one@example.com'))?.unsubscribed, true)

    // RFC 8058: from the mail provider's servers, with no Origin.
    const oneClick = await call(UNSUBSCRIBE, 'POST', post(`/newsletter/unsubscribe/${two.id}`, 'List-Unsubscribe=One-Click', { 'content-type': 'application/x-www-form-urlencoded' }), { id: two.id })
    assert.equal(oneClick.status, 200)
    assert.equal((await row('two@example.com'))?.unsubscribed, true)

    const foreign = await call(UNSUBSCRIBE, 'POST', post(`/newsletter/unsubscribe/${one.id}`, '', { host: HOST, origin: 'https://evil.example' }), { id: one.id })
    assert.equal(foreign.status, 403)
    const nobody = await call(UNSUBSCRIBE, 'POST', post('/newsletter/unsubscribe/sub_nobody00000', 'List-Unsubscribe=One-Click'), { id: 'sub_nobody00000' })
    assert.equal(nobody.status, 404)
  })
})

// ---------------------------------------------------------------------------

describe("Resend's webhook", () => {
  const ROUTE = '/src/routes/api/webhooks/resend.ts'
  const now = () => Math.floor(Date.now() / 1000)
  const event = (type: string, to: string, more: Record<string, unknown> = {}) =>
    JSON.stringify({ type, created_at: new Date().toISOString(), data: { email_id: 'em_1', from: 'Greg <greg@mail.schier.co>', to: [to], subject: 'A post', ...more } })

  function hook(body: string, { secret = SECRET, id = 'msg_1', at = now(), signature }: { secret?: string; id?: string; at?: number; signature?: string } = {}) {
    return call(
      ROUTE,
      'POST',
      new Request(BASE + '/api/webhooks/resend', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': String(at), 'svix-signature': signature ?? webhook.sign(secret, id, at, body) },
        body,
      }),
    )
  }

  test('without RESEND_WEBHOOK_SECRET refuses everything', async () => {
    await confirmed('one@example.com')
    const res = await hook(event('email.complained', 'one@example.com'))
    assert.equal(res.status, 503)
    assert.equal((await row('one@example.com'))?.suppressedAt, null)
  })

  test('refuses a wrong signature, another secret, a changed body and a stale timestamp', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET
    await confirmed('one@example.com')
    const body = event('email.complained', 'one@example.com')
    const other = 'whsec_' + Buffer.from('someone else').toString('base64')
    for (const [name, res] of [
      ['no signature', await hook(body, { signature: '' })],
      ['garbage', await hook(body, { signature: 'v1,bm90IGEgc2lnbmF0dXJl' })],
      ['another secret', await hook(body, { signature: webhook.sign(other, 'msg_1', now(), body) })],
      ['a changed body', await hook(body, { signature: webhook.sign(SECRET, 'msg_1', now(), body.replace('one@', 'two@')) })],
      ['stale', await hook(body, { at: now() - 600 })],
    ] as const) {
      assert.equal(res.status, 401, name)
    }
    assert.equal((await row('one@example.com'))?.suppressedAt, null)
  })

  test('a hard bounce and a complaint suppress; a soft bounce is counted; anything else is ignored', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET
    await confirmed('hard@example.com')
    await confirmed('angry@example.com')
    await confirmed('soft@example.com')

    const hard = await hook(event('email.bounced', 'hard@example.com', { bounce: { type: 'Permanent', subType: 'General', message: 'mailbox does not exist' } }))
    assert.equal(hard.status, 200)
    const h = (await row('hard@example.com'))!
    assert.ok(h.suppressedAt)
    assert.equal(h.suppressedReason, 'hard bounce: Permanent, General, mailbox does not exist')

    // Several signatures, the good one among them, as during a key rotation.
    const body = event('email.complained', 'Angry@Example.com')
    const at = now()
    assert.equal((await hook(body, { at, signature: `v1,AAAA ${webhook.sign(SECRET, 'msg_1', at, body)}` })).status, 200)
    const a = (await row('angry@example.com'))!
    assert.ok(a.suppressedAt)
    assert.equal(a.suppressedReason, 'complaint')

    assert.equal((await hook(event('email.bounced', 'soft@example.com', { bounce: { type: 'Transient', subType: 'MailboxFull', message: 'full' } }))).status, 200)
    assert.equal((await hook(event('email.delivered', 'soft@example.com'))).status, 200)
    const soft = (await row('soft@example.com'))!
    assert.equal(soft.softBounces, 1)
    assert.equal(soft.suppressedAt, null)

    assert.deepEqual(await newsletter.subscriberCounts(), { confirmed: 1, pending: 0, unsubscribed: 0, suppressed: 2 })
  })
})

// ---------------------------------------------------------------------------

describe('the pages, from a dev server', () => {
  let server: Awaited<ReturnType<typeof devServer>>
  const page = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(server.base + path, { redirect: 'manual', ...init })
    return { status: res.status, html: (await res.text()).replace(/ data-tsd-source="[^"]*"/g, '') }
  }

  before(async () => {
    server = await devServer({ DATABASE_URL: s.url, RESEND_API_KEY: '', TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '' })
  })

  after(() => server?.stop())

  test('without keys a confirmation link shows a Confirm button and confirms nothing', async () => {
    await subscribe({ email: 'ann@example.com' })
    const token = tokenFor('ann@example.com')
    const { status, html } = await page(`/newsletter/confirm/${token}`)
    assert.equal(status, 200)
    assert.match(html, /Confirm your subscription/)
    assert.match(html, /<code>ann@example\.com<\/code>/)
    assert.match(html, /<form method="post"><button class="btn">Confirm<\/button><\/form>/)
    assert.match(html, /<meta name="robots" content="noindex"/)
    assert.ok(!html.split('</head>')[0].includes(token))
    const { scrubText } = await app.load<typeof import('../src/lib/scrub.ts')>('/src/lib/scrub.ts')
    assert.equal(scrubText(`/newsletter/confirm/${token}?cf-turnstile-response=private`), '/newsletter/confirm/[Filtered]?cf-turnstile-response=[Filtered]')
    assert.equal((await row('ann@example.com'))?.pending, true, 'a visit confirms nothing')

    const dead = await page('/newsletter/confirm/not-a-real-token')
    assert.match(dead.html, /This link no longer works/)
    assert.doesNotMatch(dead.html, /class="btn"/)
  })

  test("an old unsubscribe link lands on the button page and changes nothing; a mail app's one-click POST works", async () => {
    const one = await confirmed('one@example.com')
    const { status, html } = await page(`/newsletter/unsubscribe/${one.id}`)
    assert.equal(status, 200)
    assert.match(html, /Stop sending newsletter emails to <code>one@example\.com<\/code>\?/)
    assert.match(html, /<button class="btn">Unsubscribe<\/button>/)
    assert.equal((await row('one@example.com'))?.unsubscribed, false, 'a visit unsubscribes no one')

    const oneClick = await fetch(`${server.base}/newsletter/unsubscribe/${one.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    })
    assert.equal(oneClick.status, 200)
    assert.equal((await row('one@example.com'))?.unsubscribed, true)
    assert.match((await page(`/newsletter/unsubscribe/${one.id}`)).html, /You will no longer receive newsletter emails to <code>one@example\.com<\/code>/)

    assert.equal((await page('/newsletter/unsubscribe/sub_nobody00000')).status, 404)
  })

  test('without a Turnstile key the form loads no script of Cloudflare’s', async () => {
    const { html } = await page('/newsletter')
    assert.match(html, /action="\/forms\/newsletter\/subscribe"/)
    assert.doesNotMatch(html, /challenges\.cloudflare\.com|subscription-form__challenge/)
  })
})
