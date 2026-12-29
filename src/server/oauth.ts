// OAuth for the admin MCP (BRIEF.md, OAuth for the MCP), after Yaak's: an
// app finds its way from /mcp's 401 to the metadata, registers itself, sends
// the owner to sign in and allow it, and exchanges the code it is sent back
// with for an access token. The routes are src/routes/oauth and
// src/routes/[.]well-known; src/routes/mcp.ts takes the token.
//
// Every address here comes from BASE_URL, never from a request's headers.
// There is one resource (/mcp) and one scope, and only the site's owner
// (users.owner) can allow an app: that is checked when the consent page is
// drawn, when it is answered, at the exchange and on every MCP request.
// Codes and tokens are random and kept only as hashes.

import { createHash, createHmac, randomBytes } from 'node:crypto'
import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { currentUser, sessionIdOf, type SignedIn } from '#/server/auth'
import { db, newId } from '#/server/db'
import { json, sameSecret } from '#/server/http'
import { clientAddress, redirect, textError } from '#/server/pages'

/// All an access token can be for: everything the admin MCP does.
export const SCOPE = 'admin:mcp'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/// How long a code can wait to be exchanged.
export const CODE_MS = 5 * MINUTE_MS
/// How long an access token lasts; then the app asks again.
export const TOKEN_MS = 30 * DAY_MS
/// At most this many apps registered in an hour from one address, and in all.
export const REGISTER_PER_ADDRESS = 10
export const REGISTER_PER_SITE = 100
/// How long an app nobody ever allowed is kept.
export const UNUSED_CLIENT_MS = 7 * DAY_MS

const MAX_BODY = 16 * 1024
/// Of an authorization request's whole query: it is carried through sign-in
/// in an address.
const MAX_QUERY = 4096
const MAX_REDIRECTS = 10
const MAX_REDIRECT = 1024
const MAX_NAME = 100

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const secret = (prefix: string) => prefix + randomBytes(32).toString('base64url')

// ---------------------------------------------------------------------------
// Whether it is on

export type OAuth = {
  /// The site's origin, as BASE_URL has it.
  issuer: string
  /// The MCP's address, which tokens are for.
  resource: string
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/// The site's origin from BASE_URL, or null unless it is a plain https
/// origin (or http on this computer, for dev).
function trustedOrigin(): string | null {
  const url = URL.parse(process.env.BASE_URL?.trim() ?? '')
  if (!url || url.pathname !== '/' || url.search || url.hash || url.username || url.password) return null
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) ? url.origin : null
}

/// Where OAuth lives, or null while it is off: with MCP_OAUTH set to
/// anything but "enable", without a usable BASE_URL, and on a site with no
/// owner (a fresh install).
export async function oauth(): Promise<OAuth | null> {
  if ((process.env.MCP_OAUTH?.trim() || 'enable') !== 'enable') return null
  const issuer = trustedOrigin()
  if (!issuer || !(await db.user.findFirst({ where: { owner: true }, select: { id: true } }))) return null
  return { issuer, resource: `${issuer}/mcp` }
}

/// Whether the user [id] is the site's owner. Being signed in is not enough.
const isOwner = async (id: string) => !!(await db.user.findFirst({ where: { id, owner: true }, select: { id: true } }))

// ---------------------------------------------------------------------------
// Discovery

/// The MCP's protected resource metadata (RFC 9728).
export const resourceMetadata = ({ issuer, resource }: OAuth) => ({
  resource,
  authorization_servers: [issuer],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ['header'],
  resource_name: 'schier.co admin',
})

/// The authorization server's metadata (RFC 8414).
export const serverMetadata = ({ issuer }: OAuth) => ({
  issuer,
  authorization_endpoint: `${issuer}/oauth/authorize`,
  token_endpoint: `${issuer}/oauth/token`,
  registration_endpoint: `${issuer}/oauth/register`,
  revocation_endpoint: `${issuer}/oauth/revoke`,
  response_types_supported: ['code'],
  response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  revocation_endpoint_auth_methods_supported: ['none'],
  scopes_supported: [SCOPE],
  authorization_response_iss_parameter_supported: true,
})

/// A metadata route's answer: [of] what is on, or a 404 while OAuth is off.
export async function metadata(of: (on: OAuth) => object): Promise<Response> {
  const on = await oauth()
  return on ? json(of(on)) : textError(404, 'Not found')
}

/// The WWW-Authenticate of /mcp's 401, which starts an app on its way.
export const challenge = ({ issuer }: OAuth, badToken: boolean) =>
  `Bearer realm="schier-co-admin", ${badToken ? 'error="invalid_token", ' : ''}resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"`

// ---------------------------------------------------------------------------
// The endpoints' requests and refusals

const noStore = { 'cache-control': 'no-store' }

const refuse = (code: string, description: string, status = 400, headers: Record<string, string> = {}) =>
  json({ error: code, error_description: description }, { status, headers: { ...noStore, ...headers } })

/// The body as text, or null once it is past MAX_BODY, without reading on.
async function smallBody(request: Request): Promise<string | null> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of (request.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength
    if (size > MAX_BODY) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/// A posted form's fields, or null if it is not one, is too large or says
/// anything twice.
async function smallForm(request: Request): Promise<URLSearchParams | null> {
  if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(request.headers.get('content-type') ?? '')) return null
  const body = await smallBody(request)
  if (body === null) return null
  const fields = new URLSearchParams(body)
  return repeats(fields) ? null : fields
}

const repeats = (params: URLSearchParams) => new Set(params.keys()).size !== [...params.keys()].length

// ---------------------------------------------------------------------------
// Registering (RFC 7591)

/// [uri] parsed if an app may be sent back to it: https, or http on the
/// reader's own computer, with no fragment, no user and nothing a browser
/// would read differently than it is written.
function redirectTarget(uri: string): URL | null {
  if (uri.length > MAX_REDIRECT || !/^[\x21-\x7e]+$/.test(uri) || /[\\#"<>]/.test(uri) || !/^https?:\/\/[^/]/i.test(uri)) return null
  const url = URL.parse(uri)
  if (!url || url.username || url.password) return null
  return url.protocol === 'https:' || LOOPBACK.has(url.hostname) ? url : null
}

/// Whether [asked] is one of the [registered] addresses: to the letter, but
/// for the port of one on the reader's own computer, which an app picks each
/// time it listens (RFC 8252, 7.3).
function isRegistered(asked: string, registered: string[]): boolean {
  if (registered.includes(asked)) return true
  const portless = (uri: string) => {
    const url = redirectTarget(uri)
    if (url?.protocol !== 'http:') return null
    url.port = ''
    return url.href
  }
  const wanted = portless(asked)
  return wanted !== null && registered.some((uri) => portless(uri) === wanted)
}

const Registration = z.object({ redirect_uris: z.array(z.string()).min(1).max(MAX_REDIRECTS), client_name: z.string().optional() })

/// A name with nothing in it that hides or reorders text, cut to fit.
const cleanName = (name = '') => [...name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim()].slice(0, MAX_NAME).join('') || 'An unnamed app'

/// Any number will do, as long as nothing else in the database takes the
/// same advisory lock.
const REGISTER_LOCK = 720_812_002

/// Registers an app that asks to. Anyone can, so it is limited by the hour,
/// and it gives no access: that takes the owner's Allow. Every app is a
/// public one (PKCE and no secret), whatever it asked to be.
export async function register(request: Request): Promise<Response> {
  if (!(await oauth())) return textError(404, 'Not found')
  const body = await smallBody(request)
  if (body === null) return refuse('invalid_client_metadata', 'The request is too large', 413)
  let raw: unknown
  try {
    raw = JSON.parse(body)
  } catch {
    return refuse('invalid_client_metadata', 'The body must be JSON')
  }
  const asked = Registration.safeParse(raw)
  if (!asked.success) return refuse('invalid_client_metadata', `redirect_uris must be 1 to ${MAX_REDIRECTS} addresses, and client_name text`)
  const redirectUris = asked.data.redirect_uris
  if (!redirectUris.every(redirectTarget)) {
    return refuse('invalid_redirect_uri', 'Each redirect URI must be https, or http on localhost, with no fragment and no user')
  }
  const name = cleanName(asked.data.client_name)
  const address = clientAddress(request).slice(0, 100)

  // One at a time, so a burst cannot pass the limits.
  const client = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${REGISTER_LOCK})`)
    const now = Date.now()
    await tx.oAuthClient.deleteMany({ where: { createdAt: { lt: new Date(now - UNUSED_CLIENT_MS) }, grants: { none: {} } } })
    const createdAt = { gte: new Date(now - HOUR_MS) }
    if ((await tx.oAuthClient.count({ where: { createdAt, address } })) >= REGISTER_PER_ADDRESS) return null
    if ((await tx.oAuthClient.count({ where: { createdAt } })) >= REGISTER_PER_SITE) return null
    return tx.oAuthClient.create({ data: { id: newId('oac_'), name, redirectUris, address } })
  })
  if (!client) {
    console.log(`oauth: registration from ${address} held (too many this hour)`)
    return refuse('temporarily_unavailable', 'Too many apps registered this hour; try again later', 429, { 'retry-after': '3600' })
  }
  return json(
    {
      client_id: client.id,
      client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
      scope: SCOPE,
    },
    { status: 201, headers: noStore },
  )
}

// ---------------------------------------------------------------------------
// Asking for access

/// An authorization request that has been checked.
export type Ask = { clientId: string; clientName: string; redirectUri: string; state: string | null; codeChallenge: string; scope: string; resource: string }

/// The authorization request in [params], checked, or why it is refused. A
/// refusal is told to the reader and never sent on to the redirect URI:
/// anyone can register one, which would make the site's address a way to
/// send people anywhere (RFC 9700, 4.11.2).
async function checkAsk(on: OAuth, params: URLSearchParams): Promise<Ask | string> {
  if (params.toString().length > MAX_QUERY) return 'The request is too long'
  if (repeats(params)) return 'The request says something twice'
  const get = (name: string) => params.get(name) ?? ''
  const client = /^oac_[a-z0-9]{12}$/.test(get('client_id')) ? await db.oAuthClient.findUnique({ where: { id: get('client_id') } }) : null
  if (!client) return 'No app is registered with this client_id; remove it from the app and connect it again'
  const redirectUri = get('redirect_uri')
  if (!isRegistered(redirectUri, client.redirectUris)) return 'The redirect_uri is not one the app registered'
  if (get('response_type') !== 'code') return 'The response_type must be code'
  if (get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(get('code_challenge'))) return 'A PKCE code_challenge with the S256 method is required'
  if ((get('scope') || SCOPE) !== SCOPE) return `The only scope is ${SCOPE}`
  // Apps from before resource indicators name none; there is only one.
  if ((get('resource') || on.resource) !== on.resource) return `The only resource is ${on.resource}`
  return { clientId: client.id, clientName: client.name, redirectUri, state: params.get('state'), codeChallenge: get('code_challenge'), scope: SCOPE, resource: on.resource }
}

const ASK_FIELDS = ['client_id', 'redirect_uri', 'state', 'response_type', 'code_challenge', 'code_challenge_method', 'scope', 'resource']

/// /oauth/authorize: a request that is in order goes on to the consent
/// page, packed into one parameter. The router reads the parameters of a
/// page's address as JSON and writes them its own way (a state of 1.0
/// becomes 1), and state must go back exactly as it came.
export async function authorize(request: Request): Promise<Response> {
  const on = await oauth()
  if (!on) return textError(404, 'Not found')
  const params = new URL(request.url).searchParams
  const ask = await checkAsk(on, params)
  if (typeof ask === 'string') return textError(400, ask)
  const kept = new URLSearchParams(ASK_FIELDS.flatMap((name) => (params.has(name) ? [[name, params.get(name)!]] : [])))
  const response = redirect(`/oauth/consent?request=${Buffer.from(kept.toString()).toString('base64url')}`, 302)
  response.headers.set('cache-control', 'no-store')
  return response
}

/// What the consent page shows.
export type Consent = { app: string; email: string; redirectUri: string; destination: string; local: boolean; days: number; csrf: string }

/// The form's token: made from the session and the request on the page, so
/// what is allowed is what was shown, to whoever was shown it.
const csrfFor = (sessionId: string, packed: string) => createHmac('sha256', sessionId).update(`oauth-consent\n${packed}`).digest('base64url')

/// The consent request at [request]'s address and the owner asking to see
/// it, or the answer to give instead: sign in first, or a refusal.
async function consentFor(request: Request): Promise<Response | { on: OAuth; ask: Ask; user: SignedIn; csrf: string }> {
  const on = await oauth()
  if (!on) return textError(404, 'Not found')
  const packed = new URL(request.url).searchParams.get('request') ?? ''
  const ask = await checkAsk(on, new URLSearchParams(Buffer.from(packed, 'base64url').toString('utf8')))
  if (typeof ask === 'string') return textError(400, ask)
  const user = await currentUser()
  const sessionId = sessionIdOf(request)
  if (!user || !sessionId) return redirect(`/login?to=${encodeURIComponent(`/oauth/consent?request=${packed}`)}`, 303)
  if (!(await isOwner(user.id))) return textError(403, 'Only the owner of this site can give an app access to it')
  return { on, ask, user, csrf: csrfFor(sessionId, packed) }
}

// The page's GET handler leaves what it checked here for the page it then
// draws, in the same request.
const shown = new WeakMap<Request, Consent>()

/// What the page being drawn shows; null if its handler did not run.
export const consentShown = (): Consent | null => shown.get(getRequest()) ?? null

/// Before the consent page is drawn: null to draw it, or the answer to give
/// instead.
export async function openConsent(request: Request): Promise<Response | null> {
  const got = await consentFor(request)
  if (got instanceof Response) return got
  const target = new URL(got.ask.redirectUri)
  shown.set(request, {
    app: got.ask.clientName,
    email: got.user.email,
    redirectUri: got.ask.redirectUri,
    destination: target.host,
    local: LOOPBACK.has(target.hostname),
    days: TOKEN_MS / DAY_MS,
    csrf: got.csrf,
  })
  return null
}

/// Back to the app with [params], its state as it gave it, and who is
/// answering (RFC 9207).
function sendBack(on: OAuth, ask: Ask, params: Record<string, string>): Response {
  const query = new URLSearchParams(params)
  if (ask.state !== null) query.set('state', ask.state)
  query.set('iss', on.issuer)
  const response = redirect(`${ask.redirectUri}${ask.redirectUri.includes('?') ? '&' : '?'}${query}`, 303)
  response.headers.set('cache-control', 'no-store')
  return response
}

/// The consent page's Allow or Deny. Taken only from the site's own page
/// and with the token that page was given.
export async function answerConsent(request: Request): Promise<Response> {
  const got = await consentFor(request)
  if (got instanceof Response) return got
  const { on, ask, user } = got
  if (request.headers.get('origin') !== on.issuer) return textError(403, 'Forbidden')
  const fields = await smallForm(request)
  if (!fields || !sameSecret(fields.get('csrf') ?? '', got.csrf)) return textError(403, 'Forbidden')
  if (fields.get('decision') === 'deny') return sendBack(on, ask, { error: 'access_denied' })
  if (fields.get('decision') !== 'allow') return textError(400, 'Choose Allow or Deny')
  const code = secret('scc_')
  const { clientId, redirectUri, resource, scope, codeChallenge } = ask
  const grant = await db.oAuthGrant.create({
    data: { id: newId('oag_'), userId: user.id, clientId, redirectUri, resource, scope, codeChallenge, codeHash: sha256(code), codeExpiresAt: new Date(Date.now() + CODE_MS) },
  })
  console.log(`oauth: ${user.id} allowed ${clientId} (${grant.id})`)
  return sendBack(on, ask, { code })
}

// ---------------------------------------------------------------------------
// Tokens

const revoke = (where: { id: string } | { tokenHash: string; clientId?: string }) => db.oAuthGrant.updateMany({ where: { ...where, revokedAt: null }, data: { revokedAt: new Date() } })

/// /oauth/token: a code for an access token, once, for the app, redirect
/// URI and resource it was made for, and only with the PKCE verifier. A code
/// that comes a second time has leaked, so the access it gave ends.
export async function exchange(request: Request): Promise<Response> {
  const on = await oauth()
  if (!on) return textError(404, 'Not found')
  const fields = await smallForm(request)
  if (!fields) return refuse('invalid_request', 'Send a URL-encoded form that says each thing once')
  const get = (name: string) => fields.get(name) ?? ''
  if (get('grant_type') !== 'authorization_code') return refuse('unsupported_grant_type', 'The grant_type must be authorization_code')
  if (!get('client_id')) return refuse('invalid_request', 'The client_id is required')

  const bad = refuse('invalid_grant', 'The code does not work: it is wrong, used, expired or made for another request')
  const grant = await db.oAuthGrant.findUnique({ where: { codeHash: sha256(get('code')) } })
  if (!grant || grant.clientId !== get('client_id')) return bad
  const replayed = async () => {
    await revoke({ id: grant.id })
    console.warn(`oauth: the code of ${grant.id} came again; its access is revoked`)
    return bad
  }
  if (grant.usedAt) return replayed()
  if (grant.codeExpiresAt.getTime() <= Date.now() || grant.revokedAt || grant.redirectUri !== get('redirect_uri')) return bad
  if (grant.resource !== on.resource || (get('resource') || on.resource) !== on.resource) return refuse('invalid_target', `The only resource is ${on.resource}`)
  const verifier = get('code_verifier')
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !sameSecret(createHash('sha256').update(verifier).digest('base64url'), grant.codeChallenge)) return bad
  if (!(await isOwner(grant.userId))) return bad

  const token = secret('sco_')
  const { count } = await db.oAuthGrant.updateMany({
    where: { id: grant.id, usedAt: null, revokedAt: null },
    data: { usedAt: new Date(), tokenHash: sha256(token), tokenExpiresAt: new Date(Date.now() + TOKEN_MS) },
  })
  if (!count) return replayed()
  return json({ access_token: token, token_type: 'Bearer', expires_in: TOKEN_MS / 1000, scope: grant.scope }, { headers: noStore })
}

/// /oauth/revoke (RFC 7009): an app giving its token up. The answer is the
/// same whether there was such a token.
export async function giveUp(request: Request): Promise<Response> {
  if (!(await oauth())) return textError(404, 'Not found')
  const fields = await smallForm(request)
  const token = fields?.get('token')
  if (!token) return refuse('invalid_request', 'The token is required')
  await revoke({ tokenHash: sha256(token), clientId: fields?.get('client_id') || undefined })
  return new Response(null, { status: 200, headers: noStore })
}

/// What a grant that works right now lets in: the grant's id, a secret only
/// the server has, for signing an upload address in its name, and what the
/// app calls itself, which nothing checks.
export type Access = { grantId: string; key: string; client: string }

/// The access the grant found by [where] gives, or null unless its token is
/// live, for this MCP, and its user still the owner.
async function live(where: { tokenHash: string } | { id: string }): Promise<Access | null> {
  const on = await oauth()
  if (!on) return null
  const grant = await db.oAuthGrant.findUnique({ where, include: { user: { select: { owner: true } }, client: { select: { name: true } } } })
  if (!grant?.tokenHash || !grant.tokenExpiresAt || grant.revokedAt || grant.tokenExpiresAt.getTime() <= Date.now()) return null
  if (!grant.user.owner || grant.resource !== on.resource || grant.scope !== SCOPE) return null
  return { grantId: grant.id, key: grant.tokenHash, client: grant.client.name }
}

/// The access the bearer [token] gives, or null. Only a token made by the
/// exchange: a session's id or an app's is none.
export const accessFor = (token: string) => live({ tokenHash: sha256(token) })

/// The access of the grant [id], while its token works.
export const accessOf = (id: string) => live({ id })
