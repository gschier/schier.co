// How a post's versions are put to a person: what differs between two
// readings of a post, and what a save did and who did it, in words. The
// versions themselves are src/server/postHistory.ts's.

import { diff, type DiffRow } from '#/lib/diff'
import type { Made } from '#/lib/made'

/// What only a project says (BRIEF.md, Things I've made).
export type ProjectFacts = Made & { status: string; website: string; sourceUrl: string; revenue: string }

/// What a post says, as the editor and a version both have it; or a project,
/// which has categories and facts where a post has tags, a stage and a
/// listing.
export type Said = { title: string; slug: string; content: string; summary: string; image: string; accent: string } & Partial<{ tags: string[]; stage: number; unlisted: boolean; categories: string[] } & ProjectFacts>

const list = (names: string[]) => names.join(', ')

/// The fields besides the content, as a person knows them, in the order
/// they are shown.
const FIELDS: { [K in Exclude<keyof Said, 'content'>]-?: [name: string, words: (value: NonNullable<Said[K]>) => string] } = {
  title: ['Title', String],
  slug: ['Slug', String],
  summary: ['Summary', String],
  tags: ['Tags', list],
  categories: ['Categories', list],
  started: ['Started', String],
  ended: ['Ended', String],
  ongoing: ['Ongoing', (ongoing) => (ongoing ? 'Yes' : 'No')],
  status: ['Status', String],
  website: ['Website', String],
  sourceUrl: ['Source', String],
  revenue: ['Revenue', String],
  image: ['Featured image', String],
  stage: ['Stage', String],
  unlisted: ['Listing', (unlisted) => (unlisted ? 'Unlisted' : 'Listed')],
  accent: ['Accent color', String],
}

export type Compared = {
  /// The fields that differ; empty text for one that is empty.
  fields: { name: string; from: string; to: string }[]
  /// The content's changes; none when it is the same.
  rows: DiffRow[]
}

/// What differs from [from] to [to], in the fields named in [only] when it
/// is given.
export function compare(from: Said, to: Said, only?: string[]): Compared {
  const fields: Compared['fields'] = []
  for (const key of Object.keys(FIELDS) as (keyof typeof FIELDS)[]) {
    if (only && !only.includes(key)) continue
    // One that neither has is a project's, and these are posts, or the
    // other way.
    if (from[key] === undefined || to[key] === undefined) continue
    const [name, words] = FIELDS[key] as [string, (value: unknown) => string]
    const [was, is] = [words(from[key]), words(to[key])]
    if (was !== is) fields.push({ name, from: was, to: is })
  }
  return { fields, rows: from.content === to.content || (only && !only.includes('content')) ? [] : diff(from.content, to.content) }
}

const CHANGED: Record<string, string> = {
  title: 'title',
  content: 'text',
  slug: 'slug',
  summary: 'summary',
  tags: 'tags',
  image: 'featured image',
  stage: 'stage',
  unlisted: 'listing',
  accent: 'accent color',
  date: 'date',
  projects: 'projects',
  categories: 'categories',
  started: 'start',
  ended: 'end',
  ongoing: 'ongoing',
  status: 'status',
  website: 'website',
  sourceUrl: 'source',
  revenue: 'revenue',
  posts: 'linked posts',
}

type Save = { revision: number; action: string; source: string; client: string; restored: number | null; changed: string[] }

/// What a save did: "Changed the text and tags", "Published".
export function whatItDid({ revision, action, changed, restored }: Save): string {
  switch (action) {
    case 'baseline':
      return revision === 1 ? 'As it was when versions began' : 'As it was found, saved another way'
    case 'create':
      return 'Created'
    case 'publish':
      return 'Published'
    case 'unpublish':
      return 'Unpublished'
    case 'unlist':
      return 'Unlisted'
    case 'list':
      return 'Listed again'
    case 'restore':
      return `Restored version ${restored}`
  }
  const names = changed.flatMap((field) => CHANGED[field] ?? [])
  if (!names.length) return 'Saved with nothing changed'
  return `Changed the ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]}`
}

/// Where a save came from: "Web editor", "schier.co for iPhone", "MCP".
export const whoDidIt = ({ source, client }: Save): string => (source === 'web' ? 'Web editor' : client || (source === 'mcp' ? 'MCP' : ''))
