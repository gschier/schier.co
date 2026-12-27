import { createFileRoute } from '@tanstack/react-router'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { createAdminServer } from '#/server/mcp/server'
import { error, sameSecret } from '#/server/http'
import { accessFor, challenge, oauth, type Access } from '#/server/oauth'

/// The admin MCP (src/server/mcp/server.ts) over streamable HTTP,
/// stateless: a fresh server and transport per request, answered in JSON.
/// Auth is a bearer: MCP_TOKEN, or an access token the owner allowed an app
/// (src/server/oauth.ts). Without the one set and with the other off, the
/// MCP is off.
async function handle(request: Request): Promise<Response> {
  const token = process.env.MCP_TOKEN
  const auth = request.headers.get('authorization') ?? ''
  const given = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : ''
  let access: Access | null = null
  if (!token || !given || !sameSecret(given, token)) {
    const on = await oauth()
    if (!token && !on) return error(503, 'MCP_TOKEN is not configured')
    access = given && on ? await accessFor(given) : null
    if (!access) {
      return new Response('Unauthorized', {
        status: 401,
        headers: { 'www-authenticate': on ? challenge(on, !!given) : 'Bearer realm="schier-co-admin"' },
      })
    }
  }
  const server = createAdminServer(access)
  // Stateless and JSON-bodied: each call is one request and response, which
  // is all the admin tools need and keeps curl and proxies simple.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  try {
    return await transport.handleRequest(request)
  } finally {
    void transport.close()
  }
}

export const Route = createFileRoute('/mcp')({
  server: {
    handlers: {
      GET: ({ request }) => handle(request),
      POST: ({ request }) => handle(request),
      DELETE: ({ request }) => handle(request),
    },
  },
})
