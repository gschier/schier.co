// How a post's versions are put to a person: what differs between two
// readings of a post, and what a save did and who did it, in words. The
// versions themselves are src/server/postHistory.ts's.

import { diff, type DiffRow } from '#/lib/diff'

/// What a post says, as the editor and a version both have it.
export type Said = { title: string; slug: string; content: string; summary: string; image: string; tags: string[]; stage: number; unlisted: boolean; accent: string }

/// The fields besides the content, as a person knows them, in the order
/// they are shown.
const FIELDS: { [K in Exclude<keyof Said, 'content'>]: [name: string, words: (value: Said[K]) => string] } = {
  title: ['Title', String],
  slug: ['Slug', String],
  summary: ['Summary', String],
  tags: ['Tags', (tags) => tags.join(', ')],
  image: ['Social image', String],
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
    const [name, words] = FIELDS[key] as [string, (value: unknown) => string]
    const [was, is] = [words(from[key]), words(to[key])]
    if (was !== is) fields.push({ name, from: was, to: is })
  }
  return { fields, rows: from.content === to.content || (only && !only.includes('content')) ? [] : diff(from.content, to.content) }
}

const CHANGED: Record<string, string> = { title: 'title', content: 'text', slug: 'slug', summary: 'summary', tags: 'tags', image: 'social image', stage: 'stage', unlisted: 'listing', accent: 'accent color', date: 'date' }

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
