import { createFileRoute } from '@tanstack/react-router'
import { giveUp } from '#/server/oauth'

// Where an app gives its access token up (src/server/oauth.ts).
export const Route = createFileRoute('/oauth/revoke')({
  server: { handlers: { POST: ({ request }) => giveUp(request) } },
})
