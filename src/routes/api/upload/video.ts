import { createFileRoute } from '@tanstack/react-router'
import { error, json } from '#/server/http'
import { accessOf } from '#/server/oauth'
import { checkUploadUrl } from '#/server/uploadUrls'

// Where the MCP's upload_video sends a video: PUT the file as the body to the
// signed address it gave (src/server/uploadUrls.ts), within the hour
// (curl -T clip.mov '<url>'). Streamed to disk, up to 500 MB, then converted
// in the background like the editor's uploads (src/server/video.ts), and put
// in the media tray of the post or project the address was made for, if any.
// Answers { path: "/media/video/{id}.mp4" }. Anything without a good
// signature is a 404.

export const Route = createFileRoute('/api/upload/video')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        const { isVideoUpload, MAX_VIDEO_BYTES, uploadVideo, VideoRefusal } = await import('#/server/video')
        const url = new URL(request.url)
        const grant = url.searchParams.get('grant')
        const signed = checkUploadUrl('video', url, Date.now(), grant ? await accessOf(grant) : null)
        if (signed === null) return error(404, 'Not Found')
        const { name, post } = signed
        const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
        // curl -T sends no type; the name's extension says it then.
        if (!isVideoUpload(type, name) && !isVideoUpload('', name)) return error(415, `${name || 'The file'} is not a video the site takes (MP4, MOV or WebM)`)
        const length = Number(request.headers.get('content-length') ?? '')
        if (length > MAX_VIDEO_BYTES) return error(413, `${name || 'The video'} is ${length} bytes; at most ${MAX_VIDEO_BYTES} are taken`)
        if (!request.body) return error(400, `${name || 'The video'} is empty`)
        try {
          const { path, bytes } = await uploadVideo(request.body, name, post ?? undefined)
          return json({ path, bytes, status: 'processing' })
        } catch (e) {
          if (e instanceof VideoRefusal) return error(e.message.includes('larger') ? 413 : 415, e.message)
          throw e
        }
      },
    },
  },
})
