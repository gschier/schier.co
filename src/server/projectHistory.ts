// A project's saved versions, in project_revisions, on the same terms as a
// post's (src/server/postHistory.ts): every save makes one in its own
// transaction, whole, whichever way it came; none is ever changed; restoring
// one is a save like any other; and none of it is public.
//
// Which posts a project is linked to is not a version's: a link belongs to
// both sides, so it is changed by itself and never brought back by surprise.

import type { Prisma, Project, ProjectRevision } from '#/generated/prisma/client'
import { isTrayKey } from '#/lib/gallery'
import { mediaPath } from '#/lib/media'
import { db } from '#/server/db'
import { mediaKeysIn, widgetInfos } from '#/server/markdown'
import { pins, same, type By, type RestorePlan, type RevisionAction, type RevisionSummary, type Tx } from '#/server/postHistory'
import { publishProblem } from '#/server/widgets'

/// What a project says, which is what a restore brings back.
const SAID = ['title', 'content', 'summary', 'image', 'accent', 'categories', 'started', 'ended', 'ongoing', 'status', 'website', 'sourceUrl', 'revenue'] as const

/// What a version keeps.
const KEPT = [...SAID, 'slug', 'published'] as const

type State = Pick<Project, (typeof KEPT)[number]>

const differences = (from: State, to: State): string[] => KEPT.filter((field) => !same(from[field], to[field]))

/// Keeps [project] as it has just been saved, in the save's own transaction.
/// [also] is what else the save changed that no version has.
export async function recordProject(tx: Tx, project: Project, action: RevisionAction, by: By, { restored, also = [] }: { restored?: number; also?: string[] } = {}): Promise<void> {
  const before = await tx.projectRevision.findFirst({ where: { projectId: project.id }, orderBy: { number: 'desc' } })
  const tray = await tx.projectMedia.findMany({ where: { projectId: project.id }, orderBy: { position: 'asc' }, select: { key: true } })
  await tx.projectRevision.create({
    data: {
      projectId: project.id,
      number: (before?.number ?? 0) + 1,
      savedAt: project.updatedAt,
      action,
      source: by.source,
      client: by.client ?? '',
      restored,
      changed: before ? [...differences(before, project), ...also] : [],
      ...(Object.fromEntries(KEPT.map((field) => [field, project[field]])) as State),
      media: [...new Set([...tray.map((m) => m.key), ...mediaKeysIn(project.content).filter(isTrayKey)])],
    },
  })
}

const summary = (r: Omit<ProjectRevision, 'content'>): RevisionSummary => ({
  revision: r.number,
  savedAt: r.savedAt.toISOString(),
  action: r.action as RevisionAction,
  source: r.source,
  client: r.client,
  restored: r.restored,
  changed: r.changed,
  title: r.title,
  slug: r.slug,
  published: r.published,
  unlisted: false,
})

/// The versions of the project [projectId], as listRevisions gives a post's.
export async function listProjectRevisions(projectId: string, { limit = 50, before }: { limit?: number; before?: number } = {}): Promise<{ total: number; revisions: RevisionSummary[] }> {
  const [total, rows] = await Promise.all([
    db.projectRevision.count({ where: { projectId } }),
    db.projectRevision.findMany({ where: { projectId, ...(before !== undefined && { number: { lt: before } }) }, orderBy: { number: 'desc' }, take: limit, omit: { content: true } }),
  ])
  return { total, revisions: rows.map(summary) }
}

export type ProjectVersion = RevisionSummary &
  Pick<Project, 'content' | 'summary' | 'image' | 'accent' | 'categories' | 'started' | 'ended' | 'ongoing' | 'status' | 'website' | 'sourceUrl' | 'revenue'> & {
    /// Its photos and videos, /media/..., shown or only in the tray.
    media: string[]
    /// The widgets it embeds, as {name}@{version}.
    widgets: string[]
    restore: RestorePlan
  }

/// The version [number] of [project], or null when it has no such version.
export async function getProjectRevision(project: Project, number: number): Promise<ProjectVersion | null> {
  const r = await db.projectRevision.findUnique({ where: { projectId_number: { projectId: project.id, number } } })
  if (!r) return null
  const { plan } = await planProjectRestore(db, project, r)
  const said = Object.fromEntries(SAID.map((field) => [field, r[field]])) as Pick<ProjectRevision, (typeof SAID)[number]>
  return { ...summary(r), ...said, media: r.media.map(mediaPath), widgets: pins(r.content), restore: plan }
}

/// What bringing [r] back changes in [project]. What it says comes back;
/// whether it is out does not, nor a published one's address.
export async function planProjectRestore(tx: Tx, project: Project, r: ProjectRevision): Promise<{ plan: RestorePlan; data: Prisma.ProjectUpdateInput }> {
  const data: Prisma.ProjectUpdateInput = Object.fromEntries(SAID.filter((field) => !same(r[field], project[field])).map((field) => [field, r[field]]))
  const keeps: RestorePlan['keeps'] = []
  if (r.slug !== project.slug) {
    if (project.published) keeps.push({ field: 'slug', why: 'A published project keeps its address, since links point at it' })
    else if (await tx.project.findUnique({ where: { slug: r.slug }, select: { id: true } })) keeps.push({ field: 'slug', why: `Another project has the address "${r.slug}" now` })
    else data.slug = r.slug
  }
  if (r.published !== project.published) keeps.push({ field: 'published', why: project.published ? 'It stays published' : 'It stays a draft' })
  const problem = project.published ? projectProblem(r) : null
  return { plan: { expectedUpdatedAt: project.updatedAt.toISOString(), changes: Object.keys(data), keeps, problem: problem && `It is published, and this version cannot be. ${problem}` }, data }
}

/// Why readers cannot be given [p], or null. A title and one thing to see or
/// read is enough.
export function projectProblem(p: Pick<Project, 'title' | 'content' | 'summary' | 'image'>): string | null {
  if (!p.title.trim()) return 'It has no title.'
  if (!p.content.trim() && !p.summary.trim() && !p.image) return 'It has nothing but a title; give it a photo or a sentence.'
  return publishProblem(widgetInfos(p.content))
}
