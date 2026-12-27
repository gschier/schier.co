import { createFileRoute } from '@tanstack/react-router'
import { metadata, serverMetadata } from '#/server/oauth'

// Where an app learns how to register, ask and exchange
// (src/server/oauth.ts).
export const Route = createFileRoute('/.well-known/oauth-authorization-server')({
  server: { handlers: { GET: () => metadata(serverMetadata) } },
})
