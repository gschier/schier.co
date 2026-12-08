// Cloudflare Turnstile, the challenge in front of the newsletter's signup
// form (BRIEF.md, Newsletter protection): the browser gets a token from
// Cloudflare's widget, and the form's handler asks Cloudflare whether it is
// good (https://developers.cloudflare.com/turnstile/get-started/server-side-validation/).
//
// TURNSTILE_SITE_KEY (public, given to the page by the root loader) and
// TURNSTILE_SECRET_KEY turn it on. Without the secret, as in local dev and
// tests, the check is skipped; with it, a signup without a good token is
// refused, and so is one Cloudflare cannot be asked about. Tests put a fake
// in place of Cloudflare with setTurnstileFetch.

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
/// The form field Cloudflare's widget puts its token in.
export const TOKEN_FIELD = 'cf-turnstile-response'
/// Cloudflare's tokens are at most 2048 characters.
const MAX_TOKEN = 2048
const TIMEOUT_MS = 10_000

const env = (name: string) => process.env[name]?.trim() || undefined

/// The widget's public key, for the page; undefined when it is off.
export const turnstileSiteKey = () => env('TURNSTILE_SITE_KEY')

/// Whether signups must pass the challenge.
export const turnstileOn = () => !!env('TURNSTILE_SECRET_KEY')

let fetcher: typeof fetch | null = null

/// Puts [f] in place of the network for siteverify (tests); null goes back.
export function setTurnstileFetch(f: typeof fetch | null) {
  fetcher = f
}

export type Verdict = { ok: boolean; codes: string[] }

/// What Cloudflare says of [token], from the client at [ip]. A missing or
/// malformed token fails without asking; a Cloudflare that cannot be reached
/// or answers oddly fails too.
export async function verifyTurnstile(token: string | null | undefined, ip?: string): Promise<Verdict> {
  const secret = env('TURNSTILE_SECRET_KEY')
  if (!secret) return { ok: true, codes: ['off'] }
  if (!token || token.length > MAX_TOKEN) return { ok: false, codes: ['missing-input-response'] }
  const body = new URLSearchParams({ secret, response: token })
  if (ip && ip !== 'unknown') body.set('remoteip', ip)
  try {
    const response = await (fetcher ?? fetch)(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) return { ok: false, codes: [`http-${response.status}`] }
    const said = (await response.json()) as { success?: unknown; 'error-codes'?: unknown }
    const codes = Array.isArray(said['error-codes']) ? said['error-codes'].map(String) : []
    return { ok: said.success === true, codes }
  } catch (error) {
    return { ok: false, codes: [`unreachable: ${error instanceof Error ? error.message : String(error)}`] }
  }
}
