import { createFileRoute } from '@tanstack/react-router'
import { isProjectId } from '#/lib/projectIds'
import { isAdminRequest } from '#/server/admin'
import { error, json } from '#/server/http'
import { sameOrigin, textError } from '#/server/pages'
import { BusyError } from '#/server/images'
import { MAX_IMAGE_BYTES, uploadImage, UploadRefusal } from '#/server/uploads'

// The editor's upload (Go's PUT /api/blog/assets), answering
// { url: "/media/..." } for the post's markdown or featured image:
// - an image as a multipart form, in a field named `file`, up to 25 MB,
//   cleaned and kept as images/a/{unix}{ext} (src/server/uploads.ts);
// - a video (MP4, MOV or WebM) as the request's body itself, with its type
//   as Content-Type and its file name in `?name=`, up to 500 MB, streamed to
//   disk rather than read into memory, and converted in the background
//   (src/server/video.ts); its url is /media/video/{id}.mp4.
// With `?post={id}`, the file goes in the media tray of the post, or the
// project, with that id (src/server/postMedia.ts).
// Without a signed-in session this is a 404, like every admin page.

export const Route = createFileRoute('/api/admin/upload')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isAdminRequest(request))) return textError(404, 'Not Found')
        if (!sameOrigin(request)) return textError(403, 'Forbidden')
        const post = await postOf(request)
        if (post === false) return error(404, 'Nothing has that id; save it again')
        const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
        if (type !== 'multipart/form-data') return video(request, type, post)
        let form: FormData
        try {
          form = await request.formData()
        } catch {
          return error(400, 'Send the image as multipart form data, in a field named file')
        }
        const file = form.get('file')
        if (!(file instanceof File)) return error(400, 'Send the image in a field named file')
        const fileType = file.type.trim().toLowerCase()
        if (!/^image\/[a-z0-9.+-]+$/.test(fileType)) return error(415, `${file.name || 'The file'} is not an image; send a video as the request's body`)
        if (!file.size) return error(400, `${file.name || 'The image'} is empty`)
        if (file.size > MAX_IMAGE_BYTES) return error(413, `${file.name || 'The image'} is ${file.size} bytes; at most ${MAX_IMAGE_BYTES} are taken`)
        try {
          return json({ url: await uploadImage(new Uint8Array(await file.arrayBuffer()), fileType, file.name, post) })
        } catch (e) {
          if (e instanceof UploadRefusal) return error(422, e.message)
          if (e instanceof BusyError) return json({ error: 'The server is busy with other images; try again in a moment' }, { status: 503, headers: { 'retry-after': '5' } })
          throw e
        }
      },
    },
  },
})

/// The post or project `?post=` names, by id, whose media tray the upload
/// goes in: undefined when none is named, false when nothing has that id.
async function postOf(request: Request): Promise<string | undefined | false> {
  const id = new URL(request.url).searchParams.get('post')?.slice(0, 25)
  if (!id) return undefined
  const { db } = await import('#/server/db')
  const one = { where: { id }, select: { id: true } }
  const found = isProjectId(id) ? await db.project.findUnique(one) : await db.blogPost.findUnique(one)
  return found?.id ?? false
}

async function video(request: Request, type: string, post: string | undefined): Promise<Response> {
  const { isVideoUpload, MAX_VIDEO_BYTES, uploadVideo, VideoRefusal } = await import('#/server/video')
  const name = new URL(request.url).searchParams.get('name') ?? ''
  if (!isVideoUpload(type, name)) return error(415, `${name || 'The file'} is not a video the site takes (MP4, MOV or WebM); send an image as multipart form data`)
  const length = Number(request.headers.get('content-length') ?? '')
  if (length > MAX_VIDEO_BYTES) return error(413, `${name || 'The video'} is ${length} bytes; at most ${MAX_VIDEO_BYTES} are taken`)
  if (!request.body) return error(400, `${name || 'The video'} is empty`)
  try {
    const { path } = await uploadVideo(request.body, name, post)
    return json({ url: path })
  } catch (e) {
    if (e instanceof VideoRefusal) return error(e.message.includes('larger') ? 413 : 415, e.message)
    throw e
  }
}
