// What the admin does to projects (BRIEF.md, Things I've made): create, edit,
// publish, unpublish, restore, delete and list, for the editor and the MCP
// alike, as src/server/postActions.ts is for posts and on the same terms:
// every change is made here, one at a time for each project, in one
// transaction with the version it makes.
//
// A project is never a post. Publishing one puts it on /projects at the time
// it was made, and touches no post, feed or newsletter.

import type { Prisma, Project } from '#/generated/prisma/client'
import { compareMade, madeLabel, madeProblem } from '#/lib/made'
import { isVideoKey, mediaKey } from '#/lib/media'
import { db, newId } from '#/server/db'
import { checkSlug, lineEndings, PostActionError, SAVING, slugify, toAccent, toDate, type Including } from '#/server/postActions'
import type { By, RevisionAction, Tx } from '#/server/postHistory'
import { planProjectRestore, projectProblem, recordProject } from '#/server/projectHistory'
import { changeLinks, postsOf, type Linked, type LinkChange } from '#/server/projectLinks'
import { summarize } from '#/server/markdown'
import { truncateChars } from '#/server/views'

/// The refusal of a save made from a reading of the project that is no
/// longer how it is, with the project as it is now.
export class StaleProjectError extends PostActionError {
  readonly currentProject: Project
  constructor(current: Project, seen: Date) {
    super(`"${current.slug}" has changed since ${seen.toISOString()}; get it again before saving`)
    this.currentProject = current
  }
}

/// What a project can be given. Fields left out are left as they are (or
/// empty, on create).
export type ProjectFields = {
  title?: string
  /// Empty makes one from the title, on create and for a draft.
  slug?: string
  /// Markdown.
  content?: string
  /// For the timeline; empty uses the opening of the content.
  summary?: string
  /// The featured image, usually /media/... and often one the content shows.
  image?: string
  /// #rrggbb; empty for the site's own.
  accent?: string
  categories?: string[]
  /// 2022, 2022-12 or 2022-12-24 (src/lib/made.ts); empty when not known.
  started?: string
  ended?: string
  ongoing?: boolean
  status?: string
  website?: string
  sourceUrl?: string
  revenue?: string
  /// Posts about it, by slug or id, to link and to unlink.
  linkPosts?: string[]
  unlinkPosts?: string[]
}

// ---------------------------------------------------------------------------
// Fields

/// Categories as they are shown: trimmed, each with a capital and once.
export function cleanCategories(categories: string[]): string[] {
  const seen = new Map<string, string>()
  for (const category of categories) {
    const name = category.trim().replace(/\s+/g, ' ')
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name[0]!.toUpperCase() + name.slice(1))
  }
  return [...seen.values()]
}

/// An address to link to, which is a web page's and nothing else. One typed
/// without its https:// is given it.
function toLink(value: string): string {
  const text = value.trim()
  if (!text) return ''
  const link = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`
  let url: URL | null = null
  try {
    url = new URL(link)
  } catch {
    // Not one.
  }
  if (!url || !/^https?:$/.test(url.protocol) || !url.hostname.includes('.') || /\s/.test(text)) throw new PostActionError(`"${value}" is not a web address; give one such as https://example.com`)
  return link
}

/// A featured image: one the site has, or another site's.
async function toImage(value: string): Promise<string> {
  const image = value.trim()
  const key = mediaKey(image)
  if (key) {
    if (isVideoKey(key)) throw new PostActionError(`${image} is a video; a featured image is a photo`)
    const { mediaExists } = await import('#/server/postMedia')
    if (!(await mediaExists(key))) throw new PostActionError(`The site has no file at ${image}`)
  } else if (image && !/^(\/static\/|https?:\/\/)/.test(image)) {
    throw new PostActionError(`"${image}" is not an image's address; give a /media/... path, as an upload returns, or empty for none`)
  }
  return image
}

/// [fields] as they are kept, over what [was].
async function toData(fields: ProjectFields, was: Project | null) {
  const data: Partial<Omit<Project, 'id' | 'createdAt' | 'updatedAt' | 'position' | 'published' | 'slug'>> = {}
  if (fields.title !== undefined) data.title = fields.title.trim().replace(/\s+/g, ' ')
  if (fields.content !== undefined) data.content = lineEndings(fields.content)
  if (fields.summary !== undefined) data.summary = fields.summary.trim()
  if (fields.image !== undefined) data.image = fields.image.trim() === was?.image ? was.image : await toImage(fields.image)
  if (fields.accent !== undefined) data.accent = toAccent(fields.accent)
  if (fields.categories !== undefined) data.categories = cleanCategories(fields.categories)
  if (fields.started !== undefined) data.started = fields.started.trim()
  if (fields.ended !== undefined) data.ended = fields.ended.trim()
  if (fields.ongoing !== undefined) data.ongoing = fields.ongoing
  if (fields.status !== undefined) data.status = fields.status.trim()
  if (fields.website !== undefined) data.website = toLink(fields.website)
  if (fields.sourceUrl !== undefined) data.sourceUrl = toLink(fields.sourceUrl)
  if (fields.revenue !== undefined) data.revenue = fields.revenue.trim()
  const problem = madeProblem({ started: data.started ?? was?.started ?? '', ended: data.ended ?? was?.ended ?? '', ongoing: data.ongoing ?? was?.ongoing ?? false })
  if (problem) throw new PostActionError(problem)
  return data
}

// ---------------------------------------------------------------------------
// Finding

/// The project with the slug or id [slugOrId], or null.
export function findProject(slugOrId: string): Promise<Project | null> {
  const key = slugOrId.trim()
  if (!key) return Promise.resolve(null)
  return db.project.findFirst({ where: { OR: [{ slug: key }, { id: key }] } })
}

/// The project with the slug or id [slugOrId]; refuses when there is none.
export async function getProject(slugOrId: string): Promise<Project> {
  const project = await findProject(slugOrId)
  if (!project) throw new PostActionError(`No project has the slug or id "${slugOrId}"`)
  return project
}

async function refuseTakenSlug(tx: Tx, slug: string) {
  const other = await tx.project.findUnique({ where: { slug }, select: { id: true, title: true } })
  if (other) throw new PostActionError(`Another project already has the slug "${slug}" ("${other.title}", ${other.id}); edit that one, or choose another slug`)
}

/// Prisma's unique violation on the slug, from two saves at once.
function slugRace(error: unknown, slug: string): never {
  if ((error as { code?: string } | null)?.code === 'P2002') throw new PostActionError(`Another project already has the slug "${slug}"; choose another slug`)
  throw error
}

// ---------------------------------------------------------------------------
// Saving

async function link(tx: Tx, projectId: string, change: LinkChange): Promise<boolean> {
  const { changed, missing } = await changeLinks(tx, { projectId }, change)
  if (missing.length) throw new PostActionError(`No post has the slug or id "${missing.join('", "')}"`)
  return changed
}

type Edit = { data: Prisma.ProjectUpdateInput; also?: string[] }

/// Changes the project [slugOrId] as [edit] says, as postActions' save does
/// a post. An edit that changes nothing leaves no version.
async function save(slugOrId: string, by: By, action: RevisionAction, edit: (project: Project, tx: Tx) => Promise<Edit | null> | Edit | null, { seen, restored }: { seen?: Date; restored?: number } = {}): Promise<Project> {
  const { id } = await getProject(slugOrId)
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM projects WHERE id = ${id} FOR UPDATE`
    const project = await tx.project.findUnique({ where: { id } })
    if (!project) throw new PostActionError(`No project has the slug or id "${slugOrId}"`)
    if (seen && seen.getTime() !== project.updatedAt.getTime()) throw new StaleProjectError(project, seen)
    const change = await edit(project, tx)
    if (!change) return project
    // Never the same moment as the save before, which is what tells two
    // readings of it apart.
    const updatedAt = new Date(Math.max(Date.now(), project.updatedAt.getTime() + 1))
    const saved = await tx.project.update({ where: { id }, data: { ...change.data, updatedAt } })
    await recordProject(tx, saved, action, by, { restored, also: change.also })
    return saved
  }, SAVING)
}

/// Creates a project as a draft. Its slug is [fields.slug], or made from the
/// title when that is empty; one another project has is refused.
export async function createProject(fields: ProjectFields, by: By): Promise<Project> {
  const data = await toData(fields, null)
  const slug = fields.slug?.trim() || slugify(data.title ?? '')
  if (!slug) throw new PostActionError('A project needs a title or a slug')
  checkSlug(slug)
  let project: Project
  try {
    project = await db.$transaction(async (tx) => {
      await refuseTakenSlug(tx, slug)
      const made = await tx.project.create({ data: { ...data, id: newId('prj_'), slug, title: data.title ?? '' } })
      await link(tx, made.id, { link: fields.linkPosts })
      await recordProject(tx, made, 'create', by)
      return made
    }, SAVING)
  } catch (error) {
    slugRace(error, slug)
  }
  return withTray(project)
}

/// Edits the project [slugOrId] with [fields]. A published project's slug
/// cannot change, and its readers are not given what publishing would refuse.
/// With [expectedUpdatedAt], one saved by anyone since is refused and left as
/// it is.
export async function updateProject(slugOrId: string, fields: ProjectFields, by: By, expectedUpdatedAt?: string): Promise<Project> {
  let wanted = ''
  const edit = async (project: Project, tx: Tx): Promise<Edit | null> => {
    const all: Prisma.ProjectUpdateInput = await toData(fields, project)
    if (fields.slug !== undefined) {
      const slug = fields.slug.trim() || (project.published ? project.slug : slugify((all.title as string | undefined) ?? project.title))
      if (!slug) throw new PostActionError('A project needs a title or a slug')
      if (slug !== project.slug) {
        if (project.published) throw new PostActionError(`"${project.slug}" is published, so its slug cannot change; unpublish it first`)
        checkSlug(slug)
        await refuseTakenSlug(tx, slug)
        all.slug = wanted = slug
      }
    }
    const data = Object.fromEntries(Object.entries(all).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(project[field as keyof Project]))) as Prisma.ProjectUpdateInput
    if (project.published) {
      const problem = projectProblem({ ...project, ...(data as Partial<Project>) })
      if (problem) throw new PostActionError(`"${project.slug}" is published, so this cannot be saved. ${problem}`)
    }
    const linked = await link(tx, project.id, { link: fields.linkPosts, unlink: fields.unlinkPosts })
    return linked || Object.keys(data).length ? { data, also: linked ? ['posts'] : [] } : null
  }
  let saved: Project
  try {
    saved = await save(slugOrId, by, 'update', edit, { seen: expectedUpdatedAt === undefined ? undefined : toDate(expectedUpdatedAt) })
  } catch (error) {
    slugRace(error, wanted)
  }
  return fields.content !== undefined || fields.image !== undefined ? withTray(saved) : saved
}

/// Brings the version [number] of the project [slugOrId] back, as a save of
/// its own (see restorePost).
export async function restoreProject(slugOrId: string, number: number, by: By, expectedUpdatedAt: string): Promise<Project> {
  const seen = toDate(expectedUpdatedAt)
  let slug = ''
  let media: string[] = []
  const edit = async (project: Project, tx: Tx): Promise<Edit | null> => {
    const revision = await tx.projectRevision.findUnique({ where: { projectId_number: { projectId: project.id, number } } })
    if (!revision) throw new PostActionError(`"${project.slug}" has no version ${number}`)
    const { plan, data } = await planProjectRestore(tx, project, revision)
    if (!plan.changes.length) return null
    if (seen.getTime() !== project.updatedAt.getTime()) throw new StaleProjectError(project, seen)
    if (plan.problem) throw new PostActionError(plan.problem)
    slug = revision.slug
    media = revision.media
    return { data }
  }
  let saved: Project
  try {
    saved = await save(slugOrId, by, 'restore', edit, { restored: number })
  } catch (error) {
    slugRace(error, slug)
  }
  return withTray(saved, media)
}

/// Publishes the project [slugOrId]: its page and its place on the timeline,
/// at the time it was made. Nobody is told, and no post changes.
export function publishProject(slugOrId: string, by: By): Promise<Project> {
  return save(slugOrId, by, 'publish', (project) => {
    if (project.published) return null
    const problem = projectProblem(project)
    if (problem) throw new PostActionError(`"${project.slug}" cannot be published yet. ${problem}`)
    return { data: { published: true } }
  })
}

/// Makes the project [slugOrId] a draft again, gone from the site.
export function unpublishProject(slugOrId: string, by: By): Promise<Project> {
  return save(slugOrId, by, 'unpublish', (project) => (project.published ? { data: { published: false } } : null))
}

/// Deletes the project [slugOrId] for good, with its versions and its links.
/// The posts it was linked to, and every file, stay.
export async function deleteProject(slugOrId: string): Promise<Project> {
  const project = await getProject(slugOrId)
  await db.project.delete({ where: { id: project.id } })
  return project
}

/// [project], once what it shows is in its media tray, its featured image
/// with the rest. As postActions' withTray: a failure is logged, not the
/// save's.
async function withTray(project: Project, more: string[] = []): Promise<Project> {
  try {
    const { attachBody, attachMedia, trayKey } = await import('#/server/postMedia')
    await attachMedia(project.id, [...more, trayKey(project.image) ?? ''].filter(Boolean))
    await attachBody(project.id, project.content)
  } catch (error) {
    console.error(`projects: attaching ${project.slug}'s media to its tray failed:`, error)
  }
  return project
}

// ---------------------------------------------------------------------------
// Reading them, drafts and all

/// The newest made first (src/lib/made.ts). Of those made at the same time,
/// as far as is known, the ones with a place of their own keep it and newer
/// entries come before them.
export const byMade = (a: Project, b: Project) => compareMade(a, b) || a.position - b.position || b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : 1)

/// What is said of a project where it is listed: its summary, else its first
/// words, past any photo it starts with.
export const about = ({ summary, content }: Pick<Project, 'summary' | 'content'>) =>
  truncateChars(summary || summarize(content.replace(/^(?:\s*!\[(?:[^\]\\]|\\.)*\]\([^)]*\)[ \t]*(?:\n|$))+/, '').trimStart()), 340)

/// A project as the admin reads it: all of it, when it was made in words,
/// and its posts.
export type ProjectReading = Omit<Project, 'position'> & { made: string; posts: Linked[] }

export async function readProject({ position: _, ...project }: Project): Promise<ProjectReading> {
  return { ...project, made: madeLabel(project), posts: await postsOf(project.id) }
}

export type ProjectListOptions = {
  /// Drafts. Default include.
  drafts?: Including
  /// Words to find, every one of them, anywhere in what it says.
  query?: string
  category?: string
  limit?: number
  offset?: number
}

/// Projects without their content, the newest made first. [total] counts
/// every one that matched.
export async function listProjects(options: ProjectListOptions = {}): Promise<{ total: number; projects: Omit<ProjectReading, 'content'>[] }> {
  const words = (options.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const category = options.category?.trim().toLowerCase()
  const all = (await db.project.findMany())
    .filter((p) => (options.drafts === 'exclude' ? p.published : options.drafts === 'only' ? !p.published : true))
    .filter((p) => !category || p.categories.some((c) => c.toLowerCase() === category))
    .filter((p) => {
      const text = [p.title, p.slug, p.summary, p.content, ...p.categories].join('\n').toLowerCase()
      return words.every((word) => text.includes(word))
    })
    .sort(byMade)
  const offset = Math.max(Math.floor(options.offset ?? 0), 0)
  const page = all.slice(offset, offset + Math.min(Math.max(Math.floor(options.limit ?? 50), 1), 500))
  return {
    total: all.length,
    projects: await Promise.all(
      page.map(async (project) => {
        const { content: _, ...rest } = await readProject(project)
        return { ...rest, summary: about(project) }
      }),
    ),
  }
}
