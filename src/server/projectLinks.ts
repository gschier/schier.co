// Which posts are about which projects (the project_posts table), for the
// admin, who sees and changes every link from either side. What readers see
// of them is src/server/projects.ts's to say.

import { db } from '#/server/db'
import type { Tx } from '#/server/postHistory'

/// The other side of a link: a post as a project has it, or a project as a
/// post does.
export type Linked = { id: string; slug: string; title: string; published: boolean }

/// A change to one side's links, by slug or id. Said as a change and never as
/// the whole list, so that one made from the other side meanwhile stays.
export type LinkChange = { link?: string[]; unlink?: string[] }

const LINKED = { select: { id: true, slug: true, title: true, published: true } } as const

/// The posts about the project [projectId], in the order they were written.
export async function postsOf(projectId: string): Promise<Linked[]> {
  const rows = await db.projectPost.findMany({ where: { projectId }, include: { post: LINKED }, orderBy: [{ post: { date: 'asc' } }, { postId: 'asc' }] })
  return rows.map((row) => row.post)
}

/// The projects the post [postId] is about.
export async function projectsOf(postId: string): Promise<Linked[]> {
  const rows = await db.projectPost.findMany({ where: { postId }, include: { project: LINKED }, orderBy: [{ project: { title: 'asc' } }, { projectId: 'asc' }] })
  return rows.map((row) => row.project)
}

/// Makes [change] to the links of the project or the post [of]. Says whether
/// anything changed, and what it was asked to link that there is none of, in
/// which case nothing was. Unlinking what is not linked is nothing.
export async function changeLinks(tx: Tx, of: { projectId: string } | { postId: string }, change: LinkChange): Promise<{ changed: boolean; missing: string[] }> {
  const isProject = 'projectId' in of
  const find = async (names: string[] = []) => {
    const keys = [...new Set(names.map((name) => name.trim()).filter(Boolean))]
    if (!keys.length) return { ids: [], missing: [] }
    const where = { OR: [{ id: { in: keys } }, { slug: { in: keys } }] }
    const select = { id: true, slug: true }
    const rows = isProject ? await tx.blogPost.findMany({ where, select }) : await tx.project.findMany({ where, select })
    return { ids: rows.map((row) => row.id), missing: keys.filter((key) => !rows.some((row) => row.id === key || row.slug === key)) }
  }
  const [add, remove] = [await find(change.link), await find(change.unlink)]
  if (add.missing.length) return { changed: false, missing: add.missing }
  const gone = remove.ids.filter((id) => !add.ids.includes(id))
  const deleted = gone.length ? await tx.projectPost.deleteMany({ where: { ...of, ...(isProject ? { postId: { in: gone } } : { projectId: { in: gone } }) } }) : { count: 0 }
  const made = add.ids.length
    ? await tx.projectPost.createMany({ data: add.ids.map((id) => (isProject ? { projectId: of.projectId, postId: id } : { projectId: id, postId: of.postId })), skipDuplicates: true })
    : { count: 0 }
  return { changed: deleted.count + made.count > 0, missing: [] }
}
