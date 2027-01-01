import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { Entry, Site, adminLinks, pageHead, useSite } from '#/components/site'
import { timeline } from '#/server/projects'

// Things I've made (BRIEF.md): every published project, by the year it was
// made, and with ?category= only those of one kind.

const getTimeline = createServerFn({ method: 'GET' })
  .validator((category: string) => category)
  .handler(({ data }) => timeline(data))

export const Route = createFileRoute('/projects/')({
  validateSearch: (search: Record<string, unknown>): { category?: string } => (search.category ? { category: String(search.category).slice(0, 100) } : {}),
  loaderDeps: ({ search }) => ({ category: search.category ?? '' }),
  loader: ({ deps }) => getTimeline({ data: deps.category }),
  head: (ctx) => pageHead({ title: "Things I've Made", description: "Things I've made, by the year I made them" }, ctx),
  component: Projects,
})

function Projects() {
  const { category, categories, years } = Route.useLoaderData()
  const { admin } = useSite()
  const filter = (slug: string, name: string) => (
    <a key={slug} href={slug ? `/projects?category=${encodeURIComponent(slug)}` : '/projects'} aria-current={category === slug ? 'page' : undefined}>
      {name}
    </a>
  )
  return (
    <Site>
      <div className="content">
        <h1>Things I’ve Made</h1>
        <p>I love building things.</p>
        {admin && (
          <div className="notice notice--warning">
            <a href={adminLinks.projects} className="btn btn--warning btn--sm">
              Drafts
            </a>{' '}
            <a href={adminLinks.newProject} className="btn btn--warning btn--sm">
              Create New
            </a>
          </div>
        )}
      </div>

      {categories.length > 0 && (
        <nav className="filters plain-links" aria-label="Categories">
          {filter('', 'All')}
          {categories.map(({ slug, name }) => filter(slug, name))}
        </nav>
      )}

      {years.length === 0 && <p className="filters">Nothing here yet.</p>}
      {years.map(({ year, projects }) => (
        <section key={year} className="post-list">
          <h2>{year || 'Date unknown'}</h2>
          <ol>
            {projects.map(({ slug, title, summary, icon, thumb, facts }) => (
              <Entry key={slug} href={`/projects/${slug}`} title={title} summary={summary} icon={icon} thumb={thumb}>
                {facts.length > 0 && (
                  <p className="post-list__facts">
                    {facts.map((fact) => (
                      <span key={fact}>{fact}</span>
                    ))}
                  </p>
                )}
              </Entry>
            ))}
          </ol>
        </section>
      ))}
    </Site>
  )
}
