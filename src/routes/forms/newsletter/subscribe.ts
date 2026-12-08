import { createFileRoute } from '@tanstack/react-router'
import { masked, requestSubscription, validAddress } from '#/server/newsletter'
import { clientAddress, fromOwnPage, redirect, textError } from '#/server/pages'
import { TOKEN_FIELD, turnstileOn, verifyTurnstile } from '#/server/turnstile'

// The subscription forms' target (BRIEF.md, Newsletter protection): from
// the site's own page only (an Origin header is required), past the
// Turnstile challenge when it is set up, with one plausible address. It
// asks for a confirmation email (src/server/newsletter.ts) and goes to the
// thanks page, which reads the same whether the address was new, pending,
// subscribed, unsubscribed or held by a throttle. A form with the hidden
// username filled in is a bot's, and goes there without anything sent.
export const Route = createFileRoute('/forms/newsletter/subscribe')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!fromOwnPage(request)) return textError(403, 'Forbidden')
        const form = await formOf(request)
        const field = (name: string) => (form.get(name) ?? '').toString()
        const email = field('email')
        if (!email.trim()) return textError(400, 'Email address required')
        const client = clientAddress(request)
        if (field('username') !== '') {
          console.log(`newsletter: signup caught by the honeypot: ${masked(email)} from ${client}`)
          return redirect('/newsletter/thanks', 303)
        }
        const address = validAddress(email)
        if (!address) return textError(400, 'That is not an email address. Go back and check it.')
        if (turnstileOn()) {
          const verdict = await verifyTurnstile(field(TOKEN_FIELD), client)
          if (!verdict.ok) {
            console.log(`newsletter: signup refused by Turnstile (${verdict.codes.join(', ')}): ${masked(address)} from ${client}`)
            return textError(403, 'The form could not check that a person sent it. Go back, wait a moment and try again.')
          }
        }
        await requestSubscription(address, { name: field('name'), client })
        return redirect('/newsletter/thanks', 303)
      },
    },
  },
})

async function formOf(request: Request): Promise<URLSearchParams | FormData> {
  const type = request.headers.get('content-type') ?? ''
  if (type.includes('multipart/form-data')) return request.formData()
  return new URLSearchParams(await request.text())
}
