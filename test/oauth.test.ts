// OAuth for the admin MCP (src/server/oauth.ts, BRIEF.md, OAuth for the MCP):
//   node --test test/oauth.test.ts
//
// Over a scratch database it makes and drops, from dev servers of the
// site's own: one with OAuth alone (no MCP_TOKEN), one with MCP_TOKEN alone
// (MCP_OAUTH=disable) and one with both and registration open. Requests are
// made as a browser and an app make them, and one whole connection is made by
// the MCP SDK's own client.

import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { devServer, scratch, signedIn, site, sql } from './help.ts'

const MIGRATION = '20261227120000_mcp_oauth'
const CALLBACK = 'https://app.example/callback'

let s: Awaited<ReturnType<typeof scratch>>
let alone: Awaited<ReturnType<typeof devServer>>
let tokenOnly: Awaited<ReturnType<typeof devServer>>
let both: Awaited<ReturnType<typeof devServer>>
let owner: Awaited<ReturnType<typeof signedIn>>
let other: Awaited<ReturnType<typeof signedIn>>

before(async () => {
  s = await scratch('oauth')
  owner = await signedIn(s)
  other = await signedIn(s)
  await s.rows('UPDATE users SET owner = true WHERE id = $1', [owner.userId])
  ;[alone, tokenOnly, both] = await Promise.all([
    devServer({ DATABASE_URL: s.url, MCP_TOKEN: '', MCP_OAUTH: '', REGISTRATION: '' }),
    devServer({ DATABASE_URL: s.url, MCP_TOKEN: 'the-token', MCP_OAUTH: 'disable', REGISTRATION: '' }),
    devServer({ DATABASE_URL: s.url, MCP_TOKEN: 'the-token', MCP_OAUTH: 'enable', REGISTRATION: 'enable' }),
  ])
})

beforeEach(async () => {
  await s.rows('DELETE FROM oauth_clients')
})

after(async () => {
  alone?.stop()
  tokenOnly?.stop()
  both?.stop()
  await s?.drop()
})

// ---------------------------------------------------------------------------
// As an app and a browser do it

const grants = () => s.rows<{ id: string; used_at: Date | null; revoked_at: Date | null }>('SELECT * FROM oauth_grants ORDER BY created_at')

const register = (body: unknown, ip = '203.0.113.1', base = alone.base) =>
  fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip }, body: typeof body === 'string' ? body : JSON.stringify(body) })

async function app(redirectUri = CALLBACK, base = alone.base): Promise<string> {
  const res = await register({ client_name: 'Test app', redirect_uris: [redirectUri] }, undefined, base)
  assert.equal(res.status, 201, await res.clone().text())
  return ((await res.json()) as { client_id: string }).client_id
}

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

type Fields = Record<string, string | undefined>
const query = (fields: Fields) => new URLSearchParams(Object.entries(fields).filter((e): e is [string, string] => e[1] !== undefined)).toString()

const request = (clientId: string, challenge: string, over: Fields = {}, base = alone.base): Fields => ({
  response_type: 'code',
  client_id: clientId,
  redirect_uri: CALLBACK,
  code_challenge: challenge,
  code_challenge_method: 'S256',
  state: 'some-state',
  scope: 'admin:mcp',
  resource: `${base}/mcp`,
  ...over,
})

const get = (url: string, cookie?: string) => fetch(url, { redirect: 'manual', headers: cookie ? { cookie } : {} })

const authorize = (fields: Fields, base = alone.base) => get(`${base}/oauth/authorize?${query(fields)}`)

/// The consent page's address for [fields], from /oauth/authorize.
async function consentUrl(fields: Fields, base = alone.base): Promise<string> {
  const res = await authorize(fields, base)
  assert.equal(res.status, 302, await res.clone().text())
  const url = new URL(res.headers.get('location')!, base)
  assert.equal(url.pathname, '/oauth/consent')
  return url.href
}

const html = async (res: Response) => (await res.text()).replace(/ data-tsd-source="[^"]*"/g, '').replaceAll('<!-- -->', '')
const csrfIn = (page: string) => /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? ''

const answer = (url: string, fields: Fields, { cookie = owner.cookie, origin = new URL(url).origin }: { cookie?: string; origin?: string | null } = {}) =>
  fetch(url, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, ...(origin ? { origin } : {}) },
    body: query(fields),
  })

/// The owner opens [url] and presses [decision]: where the browser goes.
async function decide(url: string, decision: 'allow' | 'deny'): Promise<URL> {
  const page = await get(url, owner.cookie)
  assert.equal(page.status, 200)
  const res = await answer(url, { csrf: csrfIn(await html(page)), decision })
  assert.equal(res.status, 303, await res.clone().text())
  return new URL(res.headers.get('location')!)
}

const token = (fields: Fields, base = alone.base) =>
  fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: query(fields) })

/// A code the owner allowed, and the form that exchanges it.
async function allowed(over: Fields = {}): Promise<Fields> {
  const { verifier, challenge } = pkce()
  const clientId = await app(over.redirect_uri)
  const back = await decide(await consentUrl(request(clientId, challenge, over)), 'allow')
  return { grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id: clientId, redirect_uri: over.redirect_uri ?? CALLBACK, code_verifier: verifier, resource: `${alone.base}/mcp` }
}

async function accessToken(): Promise<string> {
  const res = await token(await allowed())
  assert.equal(res.status, 200, await res.clone().text())
  return ((await res.json()) as { access_token: string }).access_token
}

const mcp = (bearer: string | null, base = alone.base, call: object = { method: 'tools/list', params: {} }, cookie?: string) =>
  fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }), ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...call }),
  })

const refusal = async (res: Response) => ((await res.json()) as { error: string }).error

// ---------------------------------------------------------------------------

test('the migration makes the one account the owner, and nobody when there are none or two', async () => {
  for (const [accounts, owners] of [
    [0, 0],
    [1, 1],
    [2, 0],
  ]) {
    const old = await scratch(`oauth_owner${accounts}`, MIGRATION)
    try {
      for (let i = 0; i < accounts!; i++) await signedIn(old)
      await old.db.query(sql(MIGRATION))
      assert.equal((await old.rows('SELECT id FROM users WHERE owner')).length, owners, `${accounts} accounts`)
      await signedIn(old)
      assert.equal((await old.rows('SELECT id FROM users WHERE owner')).length, owners, 'an account made later is never the owner')
    } finally {
      await old.drop()
    }
  }
})

test('an app connects by itself: 401, discovery, registration, sign-in, consent, exchange, and a tool call', async () => {
  let client: OAuthClientInformationMixed | undefined
  let tokens: OAuthTokens | undefined
  let verifier = ''
  let sentTo: URL | undefined
  const provider: OAuthClientProvider = {
    redirectUrl: 'http://localhost:7777/callback',
    clientMetadata: { client_name: 'SDK app', redirect_uris: ['http://localhost:7777/callback'], token_endpoint_auth_method: 'none' },
    state: () => 'sdk-state',
    clientInformation: () => client,
    saveClientInformation: (c) => void (client = c),
    tokens: () => tokens,
    saveTokens: (t) => void (tokens = t),
    redirectToAuthorization: (url) => void (sentTo = url),
    saveCodeVerifier: (v) => void (verifier = v),
    codeVerifier: () => verifier,
  }
  const address = new URL(`${alone.base}/mcp`)
  const first = new StreamableHTTPClientTransport(address, { authProvider: provider })
  await assert.rejects(new Client({ name: 'test', version: '0' }).connect(first), /Unauthorized/)
  assert.ok(sentTo, 'the browser was sent to ask')
  assert.equal(sentTo.origin + sentTo.pathname, `${alone.base}/oauth/authorize`)
  assert.equal(sentTo.searchParams.get('scope'), 'admin:mcp')
  assert.equal(sentTo.searchParams.get('resource'), address.href)

  // Signed out: to the consent page, then to sign in, then back to it.
  const consent = new URL((await get(sentTo.href)).headers.get('location')!, alone.base)
  const toLogin = await get(consent.href)
  assert.equal(toLogin.status, 303)
  const login = new URL(toLogin.headers.get('location')!, alone.base)
  assert.equal(login.pathname, '/login')
  assert.equal((await get(login.href)).status, 200)
  const signIn = await fetch(login, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: alone.base },
    body: query({ email: owner.email, password: owner.password }),
  })
  assert.equal(signIn.status, 303)
  assert.equal(new URL(signIn.headers.get('location')!, alone.base).href, consent.href)

  const back = await decide(consent.href, 'allow')
  assert.equal(back.origin + back.pathname, 'http://localhost:7777/callback')
  assert.equal(back.searchParams.get('state'), 'sdk-state')
  assert.equal(back.searchParams.get('iss'), alone.base)
  await first.finishAuth(back.searchParams.get('code')!)
  assert.equal(tokens?.token_type, 'Bearer')
  assert.equal(tokens?.expires_in, 30 * 24 * 60 * 60)

  const connected = new Client({ name: 'test', version: '0' })
  await connected.connect(new StreamableHTTPClientTransport(address, { authProvider: provider }))
  try {
    assert.ok((await connected.listTools()).tools.some((t) => t.name === 'create_post'))
    const result = (await connected.callTool({ name: 'list_posts', arguments: {} })) as { content: { text: string }[] }
    assert.equal(JSON.parse(result.content[0]!.text).total, 0)
  } finally {
    await connected.close()
  }

  // Only hashes are kept.
  const kept = JSON.stringify(await grants())
  assert.ok(!kept.includes(tokens!.access_token) && !kept.includes(back.searchParams.get('code')!))
})

describe('discovery', () => {
  test('the 401 names the metadata, and says when a token was no good', async () => {
    const metadata = `resource_metadata="${alone.base}/.well-known/oauth-protected-resource/mcp", scope="admin:mcp"`
    const none = await mcp(null)
    assert.equal(none.status, 401)
    assert.equal(none.headers.get('www-authenticate'), `Bearer realm="schier-co-admin", ${metadata}`)
    const bad = await mcp('sco_wrong')
    assert.equal(bad.status, 401)
    assert.equal(bad.headers.get('www-authenticate'), `Bearer realm="schier-co-admin", error="invalid_token", ${metadata}`)
  })

  test('the metadata names BASE_URL, whatever host the request claims', async () => {
    for (const path of ['oauth-protected-resource', 'oauth-protected-resource/mcp']) {
      const res = await fetch(`${alone.base}/.well-known/${path}`, { headers: { 'x-forwarded-host': 'evil.example' } })
      assert.equal(res.status, 200, path)
      const body = (await res.json()) as Record<string, unknown>
      assert.equal(body.resource, `${alone.base}/mcp`)
      assert.deepEqual(body.authorization_servers, [alone.base])
    }
    const res = await fetch(`${alone.base}/.well-known/oauth-authorization-server`, { headers: { 'x-forwarded-host': 'evil.example' } })
    const body = (await res.json()) as Record<string, unknown>
    assert.equal(body.issuer, alone.base)
    assert.equal(body.authorization_endpoint, `${alone.base}/oauth/authorize`)
    assert.equal(body.token_endpoint, `${alone.base}/oauth/token`)
    assert.equal(body.registration_endpoint, `${alone.base}/oauth/register`)
    assert.equal(body.revocation_endpoint, `${alone.base}/oauth/revoke`)
    assert.deepEqual(body.code_challenge_methods_supported, ['S256'])
    assert.deepEqual(body.scopes_supported, ['admin:mcp'])
  })
})

describe('registering', () => {
  test('makes a public client, whatever it asked to be, and gives no access', async () => {
    const res = await register({ client_name: 'An‮ app\n', redirect_uris: [CALLBACK, 'http://127.0.0.1/cb'], token_endpoint_auth_method: 'client_secret_basic', grant_types: ['refresh_token'] })
    assert.equal(res.status, 201)
    const made = (await res.json()) as Record<string, unknown>
    assert.match(String(made.client_id), /^oac_[a-z0-9]{12}$/)
    assert.equal(made.client_name, 'An app')
    assert.equal(made.token_endpoint_auth_method, 'none')
    assert.deepEqual(made.grant_types, ['authorization_code'])
    assert.equal('client_secret' in made, false)
    assert.equal((await mcp(String(made.client_id))).status, 401)
  })

  test('refuses redirect URIs that are not https or this computer’s', async () => {
    for (const uri of [
      'http://app.example/cb',
      'https://app.example/cb#part',
      'https://app.example/cb#',
      'https://user:pass@app.example/cb',
      'https://user@app.example/cb',
      'https:\\\\app.example/cb',
      'https:app.example/cb',
      'https://app.example/c b',
      'https://app.example/\ncb',
      'http://localhost.evil.example/cb',
      'http://localhost@evil.example/cb',
      'javascript:alert(1)',
      'data:text/html,hi',
      'myapp://cb',
      '/cb',
      '',
      `https://app.example/${'a'.repeat(1100)}`,
    ]) {
      const res = await register({ redirect_uris: [CALLBACK, uri] })
      assert.equal(res.status, 400, uri)
      assert.equal(await refusal(res), 'invalid_redirect_uri', uri)
    }
    for (const body of ['not json', '[]', {}, { redirect_uris: [] }, { redirect_uris: Array(11).fill(CALLBACK) }, { redirect_uris: CALLBACK }]) {
      const res = await register(body)
      assert.equal(res.status, 400)
      assert.equal(await refusal(res), 'invalid_client_metadata')
    }
    assert.equal((await register({ redirect_uris: [CALLBACK], client_name: 'a'.repeat(20_000) })).status, 413)
    assert.deepEqual(await s.rows('SELECT id FROM oauth_clients'), [])
  })

  test('is limited by the hour per address and in all, in a burst too, and forgets apps nobody allowed', async () => {
    const burst = await Promise.all(Array.from({ length: 14 }, () => register({ redirect_uris: [CALLBACK] })))
    assert.equal(burst.filter((r) => r.status === 201).length, 10)
    const held = burst.find((r) => r.status === 429)!
    assert.equal(held.headers.get('retry-after'), '3600')
    assert.equal((await register({ redirect_uris: [CALLBACK] }, '203.0.113.2')).status, 201, 'another address may')

    await s.rows(`INSERT INTO oauth_clients (id, name, redirect_uris, address) SELECT 'oac_many' || n, 'x', '{}', 'many' || n FROM generate_series(1, 89) n`)
    assert.equal((await register({ redirect_uris: [CALLBACK] }, '203.0.113.3')).status, 429, 'the site’s limit')

    await s.rows(`UPDATE oauth_clients SET created_at = created_at - interval '8 days'`)
    assert.equal((await register({ redirect_uris: [CALLBACK] })).status, 201)
    assert.equal((await s.rows('SELECT id FROM oauth_clients')).length, 1, 'week-old ones with no grant are gone')
  })

  test('an app the owner allowed is kept', async () => {
    await allowed()
    await s.rows(`UPDATE oauth_clients SET created_at = created_at - interval '80 days'`)
    await app()
    assert.equal((await s.rows('SELECT id FROM oauth_clients')).length, 2)
  })
})

describe('asking', () => {
  test('a request that is not in order is refused here, and sends nobody anywhere', async () => {
    const id = await app()
    const { challenge, verifier } = pkce()
    const cases: [string, Fields][] = [
      ['an unknown app', { client_id: 'oac_nosuchclient' }],
      ['no app', { client_id: undefined }],
      ['another redirect', { redirect_uri: 'https://evil.example/callback' }],
      ['a longer redirect', { redirect_uri: `${CALLBACK}/more` }],
      ['a redirect with a query', { redirect_uri: `${CALLBACK}?x=1` }],
      ['another port on https', { redirect_uri: 'https://app.example:8443/callback' }],
      ['no redirect', { redirect_uri: undefined }],
      ['another response type', { response_type: 'token' }],
      ['no PKCE', { code_challenge: undefined, code_challenge_method: undefined }],
      ['plain PKCE', { code_challenge: verifier, code_challenge_method: 'plain' }],
      ['PKCE with no method', { code_challenge_method: undefined }],
      ['a short challenge', { code_challenge: 'abc' }],
      ['another scope', { scope: 'admin:mcp everything' }],
      ['another resource', { resource: 'https://other.example/mcp' }],
      ['a huge state', { state: 'a'.repeat(5000) }],
    ]
    for (const [what, over] of cases) {
      const fields = request(id, challenge, over)
      const res = await authorize(fields)
      assert.equal(res.status, 400, what)
      assert.equal(res.headers.get('location'), null, what)
      // The consent page checks again, not trusting where it was reached from.
      const direct = await get(`${alone.base}/oauth/consent?request=${Buffer.from(query(fields)).toString('base64url')}`, owner.cookie)
      assert.equal(direct.status, 400, `${what}, straight to the consent page`)
    }
    const twice = await get(`${alone.base}/oauth/authorize?${query(request(id, challenge))}&redirect_uri=https%3A%2F%2Fevil.example`)
    assert.equal(twice.status, 400)
    assert.equal((await get(`${alone.base}/oauth/consent`, owner.cookie)).status, 400)
  })

  test('an app on this computer may come back on another port, and nothing else', async () => {
    const id = await app('http://127.0.0.1:5000/callback')
    const { challenge } = pkce()
    assert.equal((await authorize(request(id, challenge, { redirect_uri: 'http://127.0.0.1:6000/callback' }))).status, 302)
    for (const uri of ['http://localhost:5000/callback', 'http://127.0.0.1:5000/other', 'https://127.0.0.1:5000/callback']) {
      assert.equal((await authorize(request(id, challenge, { redirect_uri: uri }))).status, 400, uri)
    }
  })
})

describe('the consent page', () => {
  test('says who asks, as whom, for what and where it goes; opening it allows nothing', async () => {
    const res = await register({ client_name: '<b>Nice</b> app', redirect_uris: [CALLBACK] })
    const id = ((await res.json()) as { client_id: string }).client_id
    const page = await get(await consentUrl(request(id, pkce().challenge)), owner.cookie)
    assert.equal(page.status, 200)
    assert.equal(page.headers.get('x-frame-options'), 'DENY')
    assert.match(page.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/)
    assert.equal(page.headers.get('cache-control'), 'no-store')
    assert.equal(page.headers.get('referrer-policy'), 'same-origin')
    const body = await html(page)
    assert.match(body, /<strong>&lt;b&gt;Nice&lt;\/b&gt; app<\/strong> wants to manage this site/)
    assert.ok(body.includes(`<code>${owner.email}</code>`))
    assert.match(body, /<strong>app\.example<\/strong>/)
    assert.ok(body.includes(CALLBACK))
    assert.match(body, /Write, publish, unlist and delete posts/)
    assert.match(body, /value="deny"[^>]*>Deny</)
    assert.match(body, /value="allow"[^>]*>Allow</)
    assert.deepEqual(await grants(), [])
  })

  test('Deny goes back with access_denied and the state, and makes no code', async () => {
    const back = await decide(await consentUrl(request(await app(), pkce().challenge)), 'deny')
    assert.equal(back.origin + back.pathname, CALLBACK)
    assert.deepEqual(Object.fromEntries(back.searchParams), { error: 'access_denied', state: 'some-state', iss: alone.base })
    assert.deepEqual(await grants(), [])
  })

  test('the state comes back exactly as it was sent, or not at all, and the redirect keeps its query', async () => {
    const id = await app(`${CALLBACK}?a=b%20c`)
    for (const state of ['1.0', '007', 'true', '{"a": 1}', '"x"', 'a b+c&d=e%20é', '']) {
      const back = await decide(await consentUrl(request(id, pkce().challenge, { state, redirect_uri: `${CALLBACK}?a=b%20c` })), 'deny')
      assert.equal(back.searchParams.get('state'), state)
      assert.ok(back.href.startsWith(`${CALLBACK}?a=b%20c&`))
    }
    const without = await decide(await consentUrl(request(id, pkce().challenge, { state: undefined, redirect_uri: `${CALLBACK}?a=b%20c` })), 'deny')
    assert.equal(without.searchParams.has('state'), false)
  })

  test('an answer needs the site’s own page, the token on it, and a choice', async () => {
    const id = await app()
    const url = await consentUrl(request(id, pkce().challenge))
    const csrf = csrfIn(await html(await get(url, owner.cookie)))
    assert.ok(csrf)
    const elsewhere = await consentUrl(request(id, pkce().challenge))
    for (const [what, res] of [
      ['another site', answer(url, { csrf, decision: 'allow' }, { origin: 'https://evil.example' })],
      ['no origin', answer(url, { csrf, decision: 'allow' }, { origin: null })],
      ['no token', answer(url, { decision: 'allow' })],
      ['a wrong token', answer(url, { csrf: 'x', decision: 'allow' })],
      ['another request’s token', answer(elsewhere, { csrf, decision: 'allow' })],
    ] as const) {
      assert.equal((await res).status, 403, what)
    }
    assert.equal((await answer(url, { csrf })).status, 400)
    assert.equal((await answer(url, { csrf, decision: 'allow' }, { cookie: 'sid=ses_nosuchsession000000' })).headers.get('location')?.startsWith('/login?to='), true)
    assert.deepEqual(await grants(), [])
  })

  test('another account cannot see it or allow anything', async () => {
    const url = await consentUrl(request(await app(), pkce().challenge))
    const page = await get(url, other.cookie)
    assert.equal(page.status, 403)
    assert.doesNotMatch(await page.text(), /csrf/)
    const csrf = csrfIn(await html(await get(url, owner.cookie)))
    assert.equal((await answer(url, { csrf, decision: 'allow' }, { cookie: other.cookie })).status, 403)
    assert.deepEqual(await grants(), [])
  })

  test('nor can one made at /register, though it is signed in at once', async () => {
    const id = await app(CALLBACK, both.base)
    const url = await consentUrl(request(id, pkce().challenge, {}, both.base), both.base)
    const res = await fetch(`${both.base}/register?to=${encodeURIComponent(url.slice(both.base.length))}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: both.base },
      body: query({ email: 'new@example.com', name: 'New', password: 'a password' }),
    })
    assert.equal(res.status, 303)
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('sid='))!.split(';')[0]!
    assert.equal((await get(url, cookie)).status, 403)
    assert.deepEqual(await s.rows('SELECT owner FROM users WHERE email = $1', ['new@example.com']), [{ owner: false }])
  })
})

describe('the exchange', () => {
  test('gives a token once; the code again is refused and ends the access it gave', async () => {
    const fields = await allowed()
    const res = await token(fields)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const { access_token } = (await res.json()) as { access_token: string }
    assert.equal((await mcp(access_token)).status, 200)

    const again = await token(fields)
    assert.equal(again.status, 400)
    assert.equal(await refusal(again), 'invalid_grant')
    assert.equal((await mcp(access_token)).status, 401)
  })

  test('two at once with one code leave no access', async () => {
    const fields = await allowed()
    const answers = await Promise.all([token(fields), token(fields), token(fields)])
    const won = answers.filter((r) => r.status === 200)
    assert.equal(won.length, 1)
    assert.equal((await mcp(((await won[0]!.json()) as { access_token: string }).access_token)).status, 401)
  })

  test('refuses what the code was not made for, and leaves the code for its own app', async () => {
    const fields = await allowed()
    const stranger = await app()
    for (const [what, over, error] of [
      ['a wrong verifier', { code_verifier: pkce().verifier }, 'invalid_grant'],
      ['no verifier', { code_verifier: undefined }, 'invalid_grant'],
      ['another app', { client_id: stranger }, 'invalid_grant'],
      ['no app', { client_id: undefined }, 'invalid_request'],
      ['another redirect', { redirect_uri: 'https://evil.example/callback' }, 'invalid_grant'],
      ['no redirect', { redirect_uri: undefined }, 'invalid_grant'],
      ['another resource', { resource: 'https://other.example/mcp' }, 'invalid_target'],
      ['a wrong code', { code: 'scc_wrong' }, 'invalid_grant'],
      ['another grant type', { grant_type: 'client_credentials' }, 'unsupported_grant_type'],
    ] as const) {
      const res = await token({ ...fields, ...over })
      assert.equal(res.status, 400, what)
      assert.equal(await refusal(res), error, what)
    }
    const json = await fetch(`${alone.base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields) })
    assert.equal(await refusal(json), 'invalid_request')
    assert.equal((await token(fields)).status, 200)
  })

  test('refuses an expired code, a revoked one, and one whose user is no longer the owner', async () => {
    const expired = await allowed()
    await s.rows(`UPDATE oauth_grants SET code_expires_at = '2020-01-01'`)
    assert.equal(await refusal(await token(expired)), 'invalid_grant')

    const revoked = await allowed()
    await s.rows('UPDATE oauth_grants SET revoked_at = now()')
    assert.equal(await refusal(await token(revoked)), 'invalid_grant')

    const demoted = await allowed()
    await s.rows('UPDATE users SET owner = (id = $1)', [other.userId])
    try {
      assert.equal(await refusal(await token(demoted)), 'invalid_grant')
    } finally {
      await s.rows('UPDATE users SET owner = (id = $1)', [owner.userId])
    }
  })
})

describe('an access token', () => {
  test('stops when it expires, when it is revoked, and when its user is no longer the owner', async () => {
    const bearer = await accessToken()
    assert.equal((await mcp(bearer)).status, 200)
    await s.rows('UPDATE users SET owner = (id = $1)', [other.userId])
    try {
      assert.equal((await mcp(bearer)).status, 401)
    } finally {
      await s.rows('UPDATE users SET owner = (id = $1)', [owner.userId])
    }
    assert.equal((await mcp(bearer)).status, 200)
    await s.rows(`UPDATE oauth_grants SET token_expires_at = '2020-01-01'`)
    assert.equal((await mcp(bearer)).status, 401)

    const second = await accessToken()
    await s.rows('UPDATE oauth_grants SET revoked_at = now()')
    assert.equal((await mcp(second)).status, 401)
  })

  test('is given up at /oauth/revoke, which says nothing of whether it was one', async () => {
    const revoke = (fields: Fields) => fetch(`${alone.base}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: query(fields) })
    const bearer = await accessToken()
    assert.equal((await revoke({ token: 'sco_unknown' })).status, 200)
    assert.equal((await revoke({ token: bearer, client_id: 'oac_someoneelse0' })).status, 200)
    assert.equal((await mcp(bearer)).status, 200, 'another app cannot give it up')
    assert.equal((await revoke({ token: bearer })).status, 200)
    assert.equal((await mcp(bearer)).status, 401)
    assert.equal((await revoke({})).status, 400)
  })

  test('is for the MCP alone, and a session is no token', async () => {
    const bearer = await accessToken()
    assert.equal((await get(`${alone.base}/admin`, `sid=${bearer}`)).status, 404)
    assert.equal((await mcp(owner.sessionId)).status, 401)
    assert.equal((await mcp(null, alone.base, undefined, owner.cookie)).status, 401)
  })

  test('for another address of the site is refused', async () => {
    assert.equal((await mcp(await accessToken(), both.base)).status, 401)
  })

  test('gets a video’s upload address without MCP_TOKEN, good only while the access is', async () => {
    const bearer = await accessToken()
    const res = await mcp(bearer, alone.base, { method: 'tools/call', params: { name: 'upload_video', arguments: { fileName: 'clip.mov' } } })
    const { uploadUrl } = JSON.parse(((await res.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as { uploadUrl: string }
    const put = async (url: string) => (await fetch(url, { method: 'PUT', body: 'not a video' })).status
    assert.equal(await put(uploadUrl), 415, 'let in, and refused for what it is')
    assert.equal(await put(uploadUrl.replace('clip.mov', 'other.mov')), 404)
    assert.equal(await put(uploadUrl.replace(/grant=[^&]*&/, '')), 404)
    await s.rows('UPDATE oauth_grants SET revoked_at = now()')
    assert.equal(await put(uploadUrl), 404)
  })
})

describe('switches', () => {
  test('MCP_OAUTH=disable takes OAuth away, tokens given before too, and leaves MCP_TOKEN as it was', async () => {
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/oauth/authorize', '/oauth/consent']) {
      assert.equal((await get(tokenOnly.base + path, owner.cookie)).status, 404, path)
    }
    for (const path of ['register', 'token', 'revoke', 'consent']) {
      assert.equal((await fetch(`${tokenOnly.base}/oauth/${path}`, { method: 'POST', body: '{}' })).status, 404, path)
    }
    assert.equal((await mcp('the-token', tokenOnly.base)).status, 200)
    const refused = await mcp(await accessToken(), tokenOnly.base)
    assert.equal(refused.status, 401)
    assert.equal(refused.headers.get('www-authenticate'), 'Bearer realm="schier-co-admin"')
  })

  test('MCP_TOKEN works beside OAuth, and is no way in where it is not set', async () => {
    assert.equal((await mcp('the-token', both.base)).status, 200)
    assert.equal((await mcp('the-token')).status, 401)
    assert.equal((await mcp('')).status, 401)
  })

  test('it is off without an owner, without a usable BASE_URL, and for any MCP_OAUTH but enable', async () => {
    const fresh = await scratch('oauth_fresh')
    const saved = { url: process.env.BASE_URL, oauth: process.env.MCP_OAUTH, token: process.env.MCP_TOKEN, database: process.env.DATABASE_URL }
    const code = await site(fresh.url)
    try {
      const { oauth } = await code.load<typeof import('../src/server/oauth.ts')>('/src/server/oauth.ts')
      delete process.env.MCP_OAUTH
      process.env.BASE_URL = 'https://schier.test/'
      await signedIn(fresh)
      assert.equal(await oauth(), null, 'an account, and no owner')
      await fresh.rows('UPDATE users SET owner = true')
      assert.deepEqual(await oauth(), { issuer: 'https://schier.test', resource: 'https://schier.test/mcp' })
      for (const url of ['', 'schier.test', 'http://schier.test', 'https://schier.test/blog', 'https://me@schier.test']) {
        process.env.BASE_URL = url
        assert.equal(await oauth(), null, url)
      }
      process.env.BASE_URL = 'https://schier.test/'
      for (const value of ['disable', 'off', 'false', '0']) {
        process.env.MCP_OAUTH = value
        assert.equal(await oauth(), null, value)
      }
    } finally {
      for (const [name, value] of Object.entries({ BASE_URL: saved.url, MCP_OAUTH: saved.oauth, MCP_TOKEN: saved.token, DATABASE_URL: saved.database })) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      await code.close()
      await fresh.drop()
    }
  })
})
