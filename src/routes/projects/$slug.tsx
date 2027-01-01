import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { Article } from '#/components/article'
import { NotFound, PostList, Site, adminLinks, pageHead, useSite } from '#/components/site'
import { projectInner } from '#/lib/html'
import { paletteOf } from '#/lib/palette'
import { isAdmin } from '#/server/admin'
import { notFoundData } from '#/server/pages'
import { about } from '#/server/projectActions'
import { projectBySlug, projectView, writingAbout } from '#/server/projects'
import { socialImage } from '#/server/views'

// A project, and the published posts about it in the order they were written,
// in the project's own colors when it has them. A draft shows only to the
// admin.

const getProject = createServerFn({ method: 'GET' })
  .validator((slug: string) => slug)
  .handler(async ({ data: slug }) => {
    const project = await projectBySlug(slug)
    if (!project || (!project.published && !(await isAdmin()))) return notFoundData()
    const [view, writing, image] = await Promise.all([projectView(project), writingAbout(project.id), socialImage(project.image)])
    return {
      project: view,
      writing,
      palette: paletteOf(project.accent),
      // An icon is too small for a social card, which has the site's then.
      head: { title: project.title, description: about(project), image: view.thumb ? '' : image },
    }
  })

export const Route = createFileRoute('/projects/$slug')({
  loader: ({ params }) => getProject({ data: params.slug }),
  head: (ctx) => pageHead(ctx.loaderData && 'head' in ctx.loaderData ? ctx.loaderData.head : {}, ctx),
  component: ProjectPage,
})

function ProjectPage() {
  const data = Route.useLoaderData()
  const { admin } = useSite()
  if ('notFound' in data) return <NotFound posts={data.posts} />
  const { project, writing } = data
  return (
    <Site>
      <div className="blog-post-container">
        <Article html={projectInner(project, admin ? adminLinks.edit(project.id) : undefined)} />
        {writing.length > 0 && <PostList posts={writing} heading="Related writing" />}
      </div>
    </Site>
  )
}
