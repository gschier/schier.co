import { createServerFn } from '@tanstack/react-start'
import { notFoundData } from '#/server/pages'
import {
  attachToTray,
  detachFromTray,
  editorData,
  newsletterStatus,
  postTray,
  prepareWidgets,
  preview,
  publish,
  remove,
  restoreVersion,
  saveCopy,
  savePost,
  sendNewsletter,
  setListed,
  unpublish,
  versionsData,
  type SaveInput,
  type VersionsInput,
} from '#/server/editor'

// The admin pages' server functions, each a call into src/server/editor.ts,
// which checks a signed-in session and the input. In the browser these are
// fetches to the server; the module they call is never sent there.

/// The editor's post or project, or nothing for a new one (editorData); the
/// site's 404 signed out or for an id nothing has.
export const getEditor = createServerFn({ method: 'GET' })
  .validator((id: string | null) => id)
  .handler(async ({ data }) => (await editorData(data)) ?? notFoundData())

export const savePostFn = createServerFn({ method: 'POST' })
  .validator((input: SaveInput) => input)
  .handler(({ data }) => savePost(data))

export const saveCopyFn = createServerFn({ method: 'POST' })
  .validator((input: SaveInput) => input)
  .handler(({ data }) => saveCopy(data))

/// A post's saved versions; the site's 404 as getEditor's.
export const getVersions = createServerFn({ method: 'GET' })
  .validator((input: VersionsInput) => input)
  .handler(async ({ data }) => (await versionsData(data)) ?? notFoundData())

export const restoreVersionFn = createServerFn({ method: 'POST' })
  .validator((input: { id: string; version: number; expectedUpdatedAt: string }) => input)
  .handler(({ data }) => restoreVersion(data))

export const publishFn = createServerFn({ method: 'POST' })
  .validator((id: string) => id)
  .handler(({ data }) => publish(data))

export const unpublishFn = createServerFn({ method: 'POST' })
  .validator((id: string) => id)
  .handler(({ data }) => unpublish(data))

export const setListedFn = createServerFn({ method: 'POST' })
  .validator((input: { id: string; unlisted: boolean }) => input)
  .handler(({ data }) => setListed(data))

export const deleteFn = createServerFn({ method: 'POST' })
  .validator((id: string) => id)
  .handler(({ data }) => remove(data))

export const previewFn = createServerFn({ method: 'POST' })
  .validator((input: { markdown: string; date?: string; image?: string }) => input)
  .handler(({ data }) => preview(data))

export const newsletterStatusFn = createServerFn({ method: 'GET' })
  .validator((id: string) => id)
  .handler(({ data }) => newsletterStatus(data))

export const sendNewsletterFn = createServerFn({ method: 'POST' })
  .validator((input: { id: string; to?: string; dryRun?: boolean }) => input)
  .handler(({ data }) => sendNewsletter(data))

export const postTrayFn = createServerFn({ method: 'POST' })
  .validator((input: { id: string; content: string }) => input)
  .handler(({ data }) => postTray(data))

export const attachFn = createServerFn({ method: 'POST' })
  .validator((input: { id: string; paths: string[] }) => input)
  .handler(({ data }) => attachToTray(data))

export const detachFn = createServerFn({ method: 'POST' })
  .validator((input: { id: string; content: string; paths: string[] }) => input)
  .handler(({ data }) => detachFromTray(data))

export const prepareWidgetsFn = createServerFn({ method: 'POST' })
  .validator((input: { names: string[] }) => input)
  .handler(({ data }) => prepareWidgets(data))
