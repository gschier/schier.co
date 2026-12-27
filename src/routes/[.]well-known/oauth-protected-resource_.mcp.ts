import { createFileRoute } from '@tanstack/react-router'
import { metadata, resourceMetadata } from '#/server/oauth'

// What /mcp's 401 points to: who lets an app in (src/server/oauth.ts), at
// the address RFC 9728 gives a resource with a path.
export const Route = createFileRoute('/.well-known/oauth-protected-resource_/mcp')({
  server: { handlers: { GET: () => metadata(resourceMetadata) } },
})
