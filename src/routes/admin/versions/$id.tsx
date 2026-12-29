import { createFileRoute } from '@tanstack/react-router'
import { Versions } from '#/components/editor/versions'
import { NotFound, pageHead } from '#/components/site'
import { getVersions } from '#/lib/adminFns'

// The saved versions of the post {id}: ?version=N shows one, ?before=N the
// ones older than it. The site's 404 signed out, or for a post or version
// there is not.

const number = (value: unknown) => (/^[1-9]\d{0,8}$/.test(String(value)) ? Number(value) : undefined)

export const Route = createFileRoute('/admin/versions/$id')({
  validateSearch: (search: Record<string, unknown>): { version?: number; before?: number } => ({ version: number(search.version), before: number(search.before) }),
  loaderDeps: ({ search }) => search,
  loader: ({ params, deps }) => getVersions({ data: { id: params.id, ...deps } }),
  head: (ctx) => {
    const head = pageHead({ title: ctx.loaderData && 'post' in ctx.loaderData ? `Versions of ${ctx.loaderData.post.title || 'Untitled'}` : 'Versions' }, ctx)
    return { ...head, meta: [...head.meta, { name: 'robots', content: 'noindex' }] }
  },
  component: VersionsPage,
})

function VersionsPage() {
  const data = Route.useLoaderData()
  return 'notFound' in data ? <NotFound posts={data.posts} /> : <Versions data={data} />
}
