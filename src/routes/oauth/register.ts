import { createFileRoute } from '@tanstack/react-router'
import { register } from '#/server/oauth'

// Where an app registers itself (src/server/oauth.ts).
export const Route = createFileRoute('/oauth/register')({
  server: { handlers: { POST: ({ request }) => register(request) } },
})
