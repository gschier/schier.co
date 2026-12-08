import { createFileRoute } from '@tanstack/react-router'
import { textError } from '#/server/pages'
import { handleEvent, signedBy, webhookSecret } from '#/server/resendWebhook'

// Resend's webhook for bounces and complaints (BRIEF.md, Newsletter
// protection; src/server/resendWebhook.ts). Only an event signed with
// RESEND_WEBHOOK_SECRET is acted on; without the secret every request is
// refused.

/// Resend's events are a few kilobytes; anything far larger is not one.
const MAX_BODY = 256 * 1024

export const Route = createFileRoute('/api/webhooks/resend')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = webhookSecret()
        if (!secret) return textError(503, 'Not configured')
        const body = await request.text()
        if (body.length > MAX_BODY) return textError(413, 'Too large')
        if (!signedBy(secret, request.headers, body)) return textError(401, 'Bad signature')
        let event: unknown
        try {
          event = JSON.parse(body)
        } catch {
          return textError(400, 'Body must be JSON')
        }
        const done = await handleEvent(event as Parameters<typeof handleEvent>[0])
        console.log(`newsletter: Resend webhook ${request.headers.get('svix-id')}: ${done}`)
        return new Response(`${done}\n`, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })
      },
    },
  },
})
