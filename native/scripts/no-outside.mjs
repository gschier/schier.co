// Preloaded into the site that local-site.mjs runs, so nothing it does
// leaves this computer: an email to Resend is written to OUTBOX instead of
// sent, and a request to anywhere but localhost is refused.

import { appendFileSync } from 'node:fs'

const real = globalThis.fetch
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]'])

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (LOCAL.has(url.hostname) || url.protocol === 'file:' || url.protocol === 'data:') return real(input, init)
  if (url.hostname === 'api.resend.com' && process.env.OUTBOX) {
    const { to, subject } = JSON.parse(String(init?.body ?? '{}'))
    appendFileSync(process.env.OUTBOX, `${JSON.stringify({ at: new Date().toISOString(), to, subject })}\n`)
    return new Response(JSON.stringify({ id: 'stubbed' }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  throw new Error(`local-site: a request to ${url.hostname} was refused`)
}
