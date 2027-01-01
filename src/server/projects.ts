// What readers are shown of projects (BRIEF.md, Things I've made): the
// timeline, a project's page and the links between projects and posts.
//
// Only what is out is shown, on both sides of a link: a draft project is
// named on no post, and a draft or unlisted post on no project. The admin
// sees a draft's own page, and there too only the links readers would.

import type { Project } from '#/generated/prisma/client'
import { madeLabel, yearMade } from '#/lib/made'
import { mediaKey } from '#/lib/media'
import type { ListedProject, ListedView, ProjectRef, ProjectView, TimelineView } from '#/lib/views'
import { db } from '#/server/db'
import { mediaKeysIn, renderMarkdown } from '#/server/markdown'
import { mediaInfo } from '#/server/media'
import { isKnownAdmin } from '#/server/admin'
import { about, byMade } from '#/server/projectActions'
import { cards, thumbs } from '#/server/views'

/// The project at [slug], a draft too.
export const projectBySlug = (slug: string): Promise<Project | null> => db.project.findUnique({ where: { slug } })

/// Every published project by the year it was made, the newest first and
/// those of no known date last; only those in [category], if it is given.
export async function timeline(category?: string): Promise<TimelineView> {
  const all = (await db.project.findMany({ where: { published: true } })).sort(byMade)
  const names = new Map<string, string>()
  for (const name of all.flatMap((project) => project.categories)) if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name)
  const wanted = category?.trim().toLowerCase() ?? ''
  const shown = wanted ? all.filter((project) => project.categories.some((c) => c.toLowerCase() === wanted)) : all
  const images = await thumbs(shown.map((project) => project.image))
  const years: TimelineView['years'] = []
  for (const project of shown) {
    const year = yearMade(project)
    if (years.at(-1)?.year !== year) years.push({ year, projects: [] })
    years.at(-1)!.projects.push(listed(project, images.get(project.image)))
  }
  return { category: wanted, categories: [...names].map(([slug, name]) => ({ slug, name })).sort((a, b) => a.name.localeCompare(b.name)), years }
}

/// Where the site's own project icons are, which a featured photo never is.
const ICONS = '/static/images/projects/'

/// The icons of the software moved here by 20261231230100_projects_software,
/// by project: each was put in as the featured image, so this is what keeps
/// it once a photo is featured instead.
const SOFTWARE_ICONS: Record<string, string> = {
  prj_software0001: 'yaak',
  prj_software0002: 'readrally',
  prj_software0003: 'codesalad',
  prj_software0004: 'platformpixels',
  prj_software0005: 'toread',
  prj_software0006: 'insomnia',
  prj_software0007: 'forkjoy',
  prj_software0008: 'vicbus',
  prj_software0009: 'plans4ramps',
}

/// A project on the timeline, with its icon and its featured photo ([thumb]
/// is its featured image, small), told apart by where the image is from.
function listed(project: Project, thumb?: string): ListedProject {
  const made = madeLabel(project)
  const isIcon = project.image.startsWith(ICONS)
  const own = SOFTWARE_ICONS[project.id]
  return {
    slug: project.slug,
    title: project.title,
    summary: about(project),
    icon: isIcon ? project.image : own && `${ICONS}${own}.png`,
    thumb: isIcon ? undefined : thumb,
    // The heading has said the year.
    facts: [made === yearMade(project) ? '' : made, project.status, project.revenue].filter(Boolean),
  }
}

/// The least width, in pixels, a featured image is drawn across its page at.
/// A smaller one, such as an app's icon, stays the size it has in a list.
const WIDE = 480

/// A project's body as its page shows it, with its featured image: first,
/// when it is a photo the body does not show itself; beside the title when it
/// is small; and nowhere else when the body has it, so it is never there
/// twice.
export async function projectBody(content: string, image: string, url?: string): Promise<{ html: string; thumb?: string }> {
  const render = (markdown: string) => renderMarkdown(markdown, { url, media: mediaInfo, admin: isKnownAdmin() })
  const key = mediaKey(image)
  if (!image || (key ? mediaKeysIn(content).includes(key) : content.includes(`](${image}`))) return { html: await render(content) }
  const info = key ? (await mediaInfo([key])).get(key) : undefined
  if ((info?.width ?? 0) >= WIDE) return { html: await render(`![](${image})\n\n${content}`) }
  return { html: await render(content), thumb: (await thumbs([image])).get(image) }
}

/// A project's own page.
export async function projectView(project: Project): Promise<ProjectView> {
  const body = await projectBody(project.content, project.image, `/projects/${project.slug}`)
  return {
    id: project.id,
    slug: project.slug,
    title: project.title,
    published: project.published,
    started: project.started,
    ended: project.ended,
    ongoing: project.ongoing,
    status: project.status,
    revenue: project.revenue,
    categories: project.categories,
    website: project.website,
    sourceUrl: project.sourceUrl,
    summary: project.summary,
    ...body,
  }
}

/// The published posts about the project [projectId], in the order they were
/// written.
export async function writingAbout(projectId: string): Promise<ListedView[]> {
  return cards(await db.blogPost.findMany({ where: { published: true, unlisted: false, projects: { some: { projectId } } }, orderBy: [{ date: 'asc' }, { id: 'asc' }] }))
}

/// The published projects the post [postId] is about, the newest made first.
export async function projectsAbout(postId: string): Promise<ProjectRef[]> {
  const projects = await db.project.findMany({ where: { published: true, posts: { some: { postId } } } })
  return projects.sort(byMade).map(({ slug, title }) => ({ slug, title }))
}
