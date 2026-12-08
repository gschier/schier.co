// Resend's webhook (https://resend.com/docs/dashboard/webhooks/introduction):
// what happened to the mail the site sent. A hard bounce or a spam
// complaint suppresses the address, so no more mail goes to it; a soft
// bounce is counted and nothing more (BRIEF.md, Newsletter protection).
//
// Resend signs each event as Svix does (https://docs.svix.com/receiving/verifying-payloads/how-manual):
// an HMAC-SHA256, keyed by the base64 after whsec_ in RESEND_WEBHOOK_SECRET,
// of `{svix-id}.{svix-timestamp}.{body}`, in svix-signature as `v1,{base64}`,
// space separated if there are several. Without the secret nothing is
// accepted.

import { createHmac, timingSafeEqual } from 'node:crypto'
import { suppress, softBounce } from '#/server/newsletter'

/// How far an event's timestamp may be from now, either way, before it is
/// refused as a replay.
export const TOLERANCE_S = 5 * 60

export const webhookSecret = () => process.env.RESEND_WEBHOOK_SECRET?.trim() || undefined

/// Whether [body] was signed with [secret], per the svix-* [headers], at a
/// time within the tolerance of [now] (seconds).
export function signedBy(secret: string, headers: Headers, body: string, now = Date.now() / 1000): boolean {
  const id = headers.get('svix-id')
  const timestamp = headers.get('svix-timestamp')
  const signatures = headers.get('svix-signature')
  if (!id || !timestamp || !signatures || !/^\d{1,12}$/.test(timestamp)) return false
  if (Math.abs(now - Number(timestamp)) > TOLERANCE_S) return false
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  if (!key.length) return false
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest()
  return signatures.split(' ').some((entry) => {
    const [version, signature] = entry.split(',', 2)
    if (version !== 'v1' || !signature) return false
    const given = Buffer.from(signature, 'base64')
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
}

/// The signature Resend would send for [body], for tests.
export function sign(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`
}

type Event = {
  type?: unknown
  data?: { to?: unknown; bounce?: { type?: unknown; subType?: unknown; message?: unknown } }
}

const recipients = (event: Event): string[] => {
  const to = event.data?.to
  return (Array.isArray(to) ? to : typeof to === 'string' ? [to] : []).filter((t): t is string => typeof t === 'string')
}

/// Acts on one verified event, returning what was done, for the log and the
/// answer. Resend's email.bounced is a permanent bounce unless its bounce
/// type says Transient or Undetermined, which is a soft bounce. Other events
/// are ignored.
export async function handleEvent(event: Event): Promise<string> {
  const type = typeof event.type === 'string' ? event.type : ''
  const to = recipients(event)
  if (type === 'email.complained') {
    for (const address of to) await suppress(address, 'complaint')
    return `complaint: ${to.length} suppressed`
  }
  if (type === 'email.bounced') {
    const bounce = event.data?.bounce ?? {}
    const kind = typeof bounce.type === 'string' ? bounce.type : ''
    if (/^(transient|undetermined)$/i.test(kind)) {
      for (const address of to) await softBounce(address)
      return `soft bounce: ${to.length} counted`
    }
    const detail = [kind, bounce.subType, bounce.message].filter((p) => typeof p === 'string' && p).join(', ')
    for (const address of to) await suppress(address, `hard bounce${detail ? `: ${detail}` : ''}`.slice(0, 500))
    return `hard bounce: ${to.length} suppressed`
  }
  return `ignored ${type || 'an event with no type'}`
}
