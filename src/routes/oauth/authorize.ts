import { createFileRoute } from '@tanstack/react-router'
import { authorize } from '#/server/oauth'

// Where an app sends the owner to ask for access (src/server/oauth.ts):
// the request is checked and goes on to the consent page.
export const Route = createFileRoute('/oauth/authorize')({
  server: { handlers: { GET: ({ request }) => authorize(request) } },
})
