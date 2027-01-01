import { createFileRoute } from '@tanstack/react-router'
import { error, json } from '#/server/http'
import { BusyError } from '#/server/images'
import { accessOf } from '#/server/oauth'
import { imageType, MAX_IMAGE_BYTES, uploadImage, UploadRefusal } from '#/server/uploads'
import { checkUploadUrl } from '#/server/uploadUrls'

// Where the MCP's upload_image sends a photo it was not given the bytes of:
// PUT the file as the body to the signed address it gave, within the hour
// (curl -T photo.jpg '<url>'). Cleaned and kept as the editor's uploads are
// (src/server/uploads.ts), and put in the media tray of the post or project
// the address was made for, if any. Answers { path: "/media/images/a/..." }.
// Anything without a good signature is a 404.

export const Route = createFileRoute('/api/upload/image')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        const url = new URL(request.url)
        const grant = url.searchParams.get('grant')
        const signed = checkUploadUrl('image', url, Date.now(), grant ? await accessOf(grant) : null)
        if (signed === null) return error(404, 'Not Found')
        const { name, post } = signed
        const tooLarge = (bytes: number) => error(413, `${name} is ${bytes} bytes; at most ${MAX_IMAGE_BYTES} are taken`)
        const length = Number(request.headers.get('content-length') ?? '')
        if (length > MAX_IMAGE_BYTES) return tooLarge(length)
        const bytes = new Uint8Array(await request.arrayBuffer())
        if (!bytes.byteLength) return error(400, `${name} is empty`)
        if (bytes.byteLength > MAX_IMAGE_BYTES) return tooLarge(bytes.byteLength)
        try {
          return json({ path: await uploadImage(bytes, imageType(name) ?? '', name, post ?? undefined), bytes: bytes.byteLength })
        } catch (e) {
          if (e instanceof UploadRefusal) return error(422, e.message)
          if (e instanceof BusyError) return json({ error: 'The server is busy with other images; try again in a moment' }, { status: 503, headers: { 'retry-after': '5' } })
          throw e
        }
      },
    },
  },
})
