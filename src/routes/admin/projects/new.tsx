import { createFileRoute } from '@tanstack/react-router'
import { Editor } from '#/components/editor'
import { editorHead } from '#/components/editor/head'
import { NotFound } from '#/components/site'
import { getEditor } from '#/lib/adminFns'
import { NEW_PROJECT } from '#/lib/projectIds'

// A new project: the editor with nothing in it. The first save creates it
// and moves to its own address, /admin/edit/{id}, as a post's does.

export const Route = createFileRoute('/admin/projects/new')({
  loader: () => getEditor({ data: NEW_PROJECT }),
  head: (ctx) => editorHead('New project', ctx),
  component: NewProject,
})

function NewProject() {
  const data = Route.useLoaderData()
  if ('notFound' in data) return <NotFound posts={data.posts} />
  return <Editor data={data} />
}
