import { createFileRoute } from '@tanstack/react-router'
import { metadata, resourceMetadata } from '#/server/oauth'

// Where an app that asks at the site's root learns who lets it into /mcp
// (src/server/oauth.ts). The address /mcp names is the one under it.
export const Route = createFileRoute('/.well-known/oauth-protected-resource')({
  server: { handlers: { GET: () => metadata(resourceMetadata) } },
})
