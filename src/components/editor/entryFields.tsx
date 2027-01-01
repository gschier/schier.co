// Fields of the editor's Other Fields (src/components/editor.tsx) that came
// with projects (BRIEF.md, Things I've made): what only a project has, the
// links between posts and projects, which both have, and choosing a photo
// of the text as the featured image.

import { useMemo, useState, type InputHTMLAttributes } from 'react'
import { mediaInDoc } from '#/lib/gallery'
import { isVideoKey, mediaKey, variantPath } from '#/lib/media'
import { madeLabel, madeProblem } from '#/lib/made'
import type { ProjectFacts } from '#/lib/versions'
import type { Linked } from '#/server/projectLinks'

/// A small copy of a stored image, for a thumbnail (src/lib/media.ts); any
/// other address as it is.
export const thumbnail = (url: string) => {
  const key = mediaKey(url)
  return key && !isVideoKey(key) ? variantPath(key, 320, 'webp') : url
}

/// The photos the text shows, to press one to feature it, and again to
/// feature none. It is the same file, used twice.
export function FeaturedChoices({ content, image, onChange }: { content: string; image: string; onChange: (image: string) => void }) {
  const photos = useMemo(() => [...new Map(mediaInDoc(content).flatMap(({ url, alt }) => (isVideoKey(mediaKey(url) ?? '') ? [] : [[url, alt] as const])))], [content])
  if (!photos.length) return null
  return (
    <>
      <div className="editor__featured" role="group" aria-label="Photos in the text">
        {photos.map(([url, alt]) => (
          <button key={url} type="button" aria-pressed={url === image} aria-label={alt ? `Feature: ${alt}` : 'Feature this photo'} title={alt} onClick={() => onChange(url === image ? '' : url)}>
            <img src={thumbnail(url)} alt="" loading="lazy" />
          </button>
        ))}
      </div>
      <small className="editor__hint">Press a photo from the text to feature it, and again for none.</small>
    </>
  )
}

/// How many there may be for all to be shown at once, rather than searched.
const FEW = 12

/// What this is linked to, each a button to take it away, and the rest to
/// add, found by name when they are many.
export function LinksField({ label, hint, all, links, onChange }: { label: string; hint: string; all: Linked[]; links: string[]; onChange: (links: string[]) => void }) {
  const [query, setQuery] = useState('')
  const linked = links.map((id) => all.find((one) => one.id === id) ?? { id, title: id, slug: '', published: false })
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const rest = all.filter((one) => !links.includes(one.id))
  const found = all.length <= FEW ? rest : words.length ? rest.filter((one) => words.every((word) => `${one.title} ${one.slug}`.toLowerCase().includes(word))).slice(0, 8) : []
  return (
    <div className="form-row f-links">
      <label htmlFor={all.length > FEW ? 'i-links' : undefined}>{label}</label>
      <div className="checkbox-buttons">
        {[...linked, ...found].map((one) => {
          const isLinked = links.includes(one.id)
          return (
            <div key={one.id} className="checkbox-buttons__button">
              <input type="checkbox" id={`link-${one.id}`} name="links" value={one.slug} checked={isLinked} onChange={() => (setQuery(''), onChange(isLinked ? links.filter((id) => id !== one.id) : [...links, one.id]))} />
              <label htmlFor={`link-${one.id}`}>
                {one.title || one.slug}
                {!one.published && ' (draft)'}
              </label>
            </div>
          )
        })}
      </div>
      {all.length > FEW && (
        <input
          id="i-links"
          className="editor__new-tag"
          type="search"
          value={query}
          placeholder="Find one by its title"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        />
      )}
      <small className="editor__hint">{words.length > 0 && all.length > FEW && !found.length ? 'None by that name.' : hint}</small>
    </div>
  )
}

const STATUSES = ['In progress', 'Finished', 'Acquired', 'Retired']

/// When a project was made, where it stands and where else it is.
export function ProjectFields({ facts, onChange }: { facts: ProjectFacts; onChange: (facts: Partial<ProjectFacts>) => void }) {
  const made = { started: facts.started.trim(), ended: facts.ended.trim(), ongoing: facts.ongoing }
  const text = (key: 'started' | 'ended' | 'status' | 'website' | 'sourceUrl' | 'revenue', label: string, placeholder: string, more: InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <div className={`form-row f-${key}`}>
      <label htmlFor={`i-${key}`}>{label}</label>
      <input id={`i-${key}`} name={key} type="text" value={facts[key]} placeholder={placeholder} autoComplete="off" onChange={(e) => onChange({ [key]: e.target.value })} {...more} />
      {hint && <small className="editor__hint">{hint}</small>}
    </div>
  )
  return (
    <>
      <div className="editor__pair">
        {text('started', 'Made', '2022 or 2022-12-24', {}, madeProblem(made) ?? (made.started ? `Shown as ${madeLabel(made)}.` : 'A year, a month or a day, as you know it. Empty is Date unknown.'))}
        {text('ended', 'Finished', facts.ongoing ? 'Ongoing' : 'If it took a while', { disabled: facts.ongoing && !facts.ended })}
      </div>
      <div className="form-row f-ongoing">
        <label>Still going</label>
        <div className="checkbox-buttons">
          <div className="checkbox-buttons__button">
            <input type="checkbox" id="i-ongoing" name="ongoing" checked={facts.ongoing} onChange={(e) => onChange({ ongoing: e.target.checked })} />
            <label htmlFor="i-ongoing">Ongoing</label>
          </div>
        </div>
      </div>
      <div className="editor__pair">
        {text('status', 'Status', 'None', { list: 'statuses', maxLength: 60 })}
        {text('revenue', 'Revenue', 'None', { maxLength: 100 })}
      </div>
      <datalist id="statuses">
        {STATUSES.map((status) => (
          <option key={status} value={status} />
        ))}
      </datalist>
      <div className="editor__pair">
        {text('website', 'Website', 'None', { inputMode: 'url', autoCapitalize: 'off' })}
        {text('sourceUrl', 'Source', 'None', { inputMode: 'url', autoCapitalize: 'off' })}
      </div>
    </>
  )
}
