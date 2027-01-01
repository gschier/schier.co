// Upload addresses, for the MCP.
//
// An MCP call is one JSON body that an agent writes out, no place for a
// 500 MB video or even a phone's photo, so upload_video and upload_image
// hand out an address the file is PUT to instead (curl -T), good for an hour
// and signed (src/routes/api/upload): with MCP_TOKEN, or for an app the
// owner allowed (src/server/oauth.ts) with its grant's key, so the address
// stops working when the grant does.

import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Access } from '#/server/oauth'

export type UploadKind = 'video' | 'image'

const UPLOAD_URL_MS = 60 * 60 * 1000

const signature = (kind: UploadKind, name: string, expires: number, secret: string) => createHmac('sha256', secret).update(`${kind}-upload\n${name}\n${expires}`).digest('base64url')

/// Where a [kind] of file named [name] may be PUT for the next hour, under
/// [base], or null when there is nothing to sign with: neither [access] (the
/// app asking) nor MCP_TOKEN. With [post] (a post's or a project's id), it
/// is put in that one's media tray; the id is signed with the rest.
export function uploadUrl(kind: UploadKind, base: string, name: string, now = Date.now(), post?: string, access?: Access | null): { url: string; expires: Date } | null {
  const secret = access?.key ?? process.env.MCP_TOKEN
  if (!secret) return null
  const expires = now + UPLOAD_URL_MS
  const url = new URL(`/api/upload/${kind}`, base)
  if (access) url.searchParams.set('grant', access.grantId)
  url.searchParams.set('name', name)
  if (post) url.searchParams.set('post', post)
  url.searchParams.set('expires', String(expires))
  url.searchParams.set('sig', signature(kind, post ? `${name}\n${post}` : name, expires, secret))
  return { url: url.href, expires: new Date(expires) }
}

/// Whether [url] is one uploadUrl made for a [kind] of file and still good:
/// its name and the post it is for, or null. One made for an app needs the
/// [access] its grant gives now.
export function checkUploadUrl(kind: UploadKind, url: URL, now = Date.now(), access: Access | null = null): { name: string; post: string | null } | null {
  const secret = url.searchParams.has('grant') ? access?.key : process.env.MCP_TOKEN
  const name = url.searchParams.get('name') ?? ''
  const post = url.searchParams.get('post') || null
  const expires = Number(url.searchParams.get('expires'))
  const sig = url.searchParams.get('sig') ?? ''
  if (!secret || !Number.isFinite(expires) || expires < now) return null
  const want = Buffer.from(signature(kind, post ? `${name}\n${post}` : name, expires, secret))
  const got = Buffer.from(sig)
  return want.length === got.length && timingSafeEqual(want, got) ? { name, post } : null
}
