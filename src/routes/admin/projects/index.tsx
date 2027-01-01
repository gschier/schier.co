import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { AdminHead, NotFound, Site, adminLinks, pageHead } from '#/components/site'
import { adminProjects, type ProjectRow } from '#/server/editor'
import { notFoundData } from '#/server/pages'

// Every project, drafts first, each a click from its editor. Signed out this
// is the site's 404, as all the admin's pages are.

const getProjects = createServerFn({ method: 'GET' }).handler(async () => (await adminProjects()) ?? notFoundData())

export const Route = createFileRoute('/admin/projects/')({
  loader: () => getProjects(),
  head: (ctx) => {
    const head = pageHead({ title: 'Projects' }, ctx)
    return { ...head, meta: [...head.meta, { name: 'robots', content: 'noindex' }] }
  },
  component: ProjectsPage,
})

function ProjectsPage() {
  const data = Route.useLoaderData()
  if ('notFound' in data) return <NotFound posts={data.posts} />
  const { drafts, projects } = data
  return (
    <Site>
      <div className="content admin">
        <AdminHead title="Projects" other={{ href: adminLinks.drafts, name: 'Posts' }} create={{ href: adminLinks.newProject, name: 'New project' }} />
        <h2>
          Drafts <code>{drafts.length}</code>
        </h2>
        {drafts.length ? <ProjectTable rows={drafts} /> : <p>No drafts.</p>}
        <h2>
          Published <code>{projects.length}</code>
        </h2>
        {projects.length ? <ProjectTable rows={projects} /> : <p>Nothing published yet.</p>}
      </div>
    </Site>
  )
}

function ProjectTable({ rows }: { rows: ProjectRow[] }) {
  return (
    <table className="admin-posts">
      <thead>
        <tr>
          <th>Project</th>
          <th className="admin-posts__date">Made</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {rows.map((project) => (
          <tr key={project.id}>
            <td>
              <a href={adminLinks.edit(project.id)}>{project.title || 'Untitled'}</a>
              <small className="admin-posts__slug">{project.slug}</small>
            </td>
            <td className="admin-posts__date">{project.made || 'Unknown'}</td>
            <td className="admin-posts__links">
              <a href={adminLinks.edit(project.id)} className="btn btn--gray btn--xs">
                Edit
              </a>{' '}
              <a href={`/projects/${project.slug}`} className="btn btn--gray btn--xs">
                View
              </a>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
