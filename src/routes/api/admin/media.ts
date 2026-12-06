import { createFileRoute } from '@tanstack/react-router'
import { mediaKey } from '#/lib/media'
import { isAdminRequest } from '#/server/admin'
import { error, json } from '#/server/http'
import { textError } from '#/server/pages'
import { mediaInfo } from '#/server/media'

// What the editor shows under an image or video line
// (src/components/editor/codemirror.ts): GET /api/admin/media?url=/media/...
// answers what the site knows of it (src/lib/media.ts, MediaInfo): its size,
// and for a video whether it plays yet, its poster and why it failed. An
// image never seen before is probed now. Admin only; a 404 otherwise.

export const Route = createFileRoute('/api/admin/media')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!(await isAdminRequest(request))) return textError(404, 'Not Found')
        const key = mediaKey(new URL(request.url).searchParams.get('url') ?? '')
        if (!key) return error(400, 'Give a /media/ path as url')
        const info = (await mediaInfo([key])).get(key)
        return json(info ?? null, { headers: { 'cache-control': 'no-store' } })
      },
    },
  },
})
