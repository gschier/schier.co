import { createFileRoute } from '@tanstack/react-router'
import { exchange } from '#/server/oauth'

// Where an app exchanges its code for an access token (src/server/oauth.ts).
export const Route = createFileRoute('/oauth/token')({
  server: { handlers: { POST: ({ request }) => exchange(request) } },
})
