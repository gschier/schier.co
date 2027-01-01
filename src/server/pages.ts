// What the page loaders share on the server.

import { setResponseStatus } from '@tanstack/react-start/server'
import type { ListedView } from '#/lib/views'
import { recentPosts } from '#/server/posts'
import { cards } from '#/server/views'

export type NotFoundData = { notFound: true; posts: ListedView[] }

/// The 404 page's data, with the response's status set to 404: the six
/// newest posts, as Go's routeNotFound listed them.
export async function notFoundData(): Promise<NotFoundData> {
  setResponseStatus(404)
  return { notFound: true, posts: await cards(await recentPosts(6)) }
}

/// A redirect as Go's http.Redirect answered it, to a path on this site or
/// an address elsewhere.
export function redirect(location: string, status: 301 | 302 | 303): Response {
  return new Response(null, { status, headers: { location } })
}

/// A plain-text error as Go's http.Error wrote one.
export function textError(status: number, message: string): Response {
  return new Response(`${message}\n`, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' } })
}

/// Whether a browser sent this from the site's own page: Go checked a CSRF
/// token; the port turns away a request whose Origin is another site's.
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (!origin) return true
  return originIsOurs(request, origin)
}

/// Whether a browser sent this from the site's own page, strictly: as
/// sameOrigin, but a request with no Origin at all is turned away too, as a
/// script's would be. Every browser sends Origin with a form's POST.
export function fromOwnPage(request: Request): boolean {
  const origin = request.headers.get('origin')
  return !!origin && originIsOurs(request, origin)
}

/// The client's IP address, as the proxy in front of the site saw it:
/// X-Real-IP, else the last X-Forwarded-For entry (the one the nearest proxy
/// added), else "unknown".
export function clientAddress(request: Request): string {
  const real = request.headers.get('x-real-ip')?.trim()
  if (real) return real
  const forwarded = request.headers.get('x-forwarded-for')?.split(',').map((a) => a.trim()).filter(Boolean)
  return forwarded?.length ? forwarded[forwarded.length - 1] : 'unknown'
}

function originIsOurs(request: Request, origin: string): boolean {
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}
