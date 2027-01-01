// A post's saved versions (BRIEF.md, Saves and versions) at
// /admin/versions/{id}: the list, one of them against the post as it is
// now, and bringing it back, which is asked first. It works for every post,
// so it is also where the app sends one it cannot edit
// (native/App/VersionsView.swift). The editor shows a comparison too, when
// the post was saved somewhere else meanwhile.

import { useEffect, useState } from 'react'
import { draftKey, readDraft } from '#/components/editor/draft'
import { Site, adminLinks } from '#/components/site'
import { previewFn, restoreVersionFn } from '#/lib/adminFns'
import type { DiffRow } from '#/lib/diff'
import { whatItDid, whoDidIt, type Compared } from '#/lib/versions'
import type { VersionsData } from '#/server/editor'

/// A time in the reader's own zone, once the page is in their browser; UTC
/// as the server draws it.
function When({ at }: { at: string }) {
  const [text, setText] = useState(() => `${at.slice(0, 16).replace('T', ' ')} UTC`)
  useEffect(() => setText(new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })), [at])
  return <time dateTime={at}>{text}</time>
}

function Row({ row }: { row: DiffRow }) {
  switch (row.kind) {
    case 'skipped':
      return <p className="diff__skipped">{row.lines === 1 ? '1 line the same' : `${row.lines} lines the same`}</p>
    case 'changed':
      return (
        <p className="diff__changed">
          {row.parts.map((part, i) => (part.kind === 'removed' ? <del key={i}>{part.text}</del> : part.kind === 'added' ? <ins key={i}>{part.text}</ins> : part.text))}
        </p>
      )
    case 'removed':
      return (
        <p className="diff__removed">
          <del>{row.text || ' '}</del>
        </p>
      )
    case 'added':
      return (
        <p className="diff__added">
          <ins>{row.text || ' '}</ins>
        </p>
      )
    default:
      return <p>{row.text || ' '}</p>
  }
}

/// What differs: the fields, then the text, what goes struck out and what
/// comes underlined.
export function Comparison({ compared, removed, added }: { compared: Compared; removed: string; added: string }) {
  return (
    <div className="diff">
      <p className="diff__key">
        <del>{removed}</del> <ins>{added}</ins>
      </p>
      {compared.fields.length > 0 && (
        <dl className="diff__fields">
          {compared.fields.map(({ name, from, to }) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                {from ? <del>{from}</del> : <em>None</em>} &rarr; {to ? <ins>{to}</ins> : <em>None</em>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {compared.rows.length > 0 && (
        <div className="diff__text">
          {compared.rows.map((row, i) => (
            <Row key={i} row={row} />
          ))}
        </div>
      )}
      {!compared.fields.length && !compared.rows.length && <p>They say the same.</p>}
    </div>
  )
}

const nounOf = (post: VersionsData['post']) => (post.project ? 'project' : 'post')

export function Versions({ data }: { data: VersionsData }) {
  const { post, total, revisions, shown } = data
  const link = (query: Record<string, number>) => `${adminLinks.versions(post.id)}?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`
  const last = revisions[revisions.length - 1]
  const first = revisions[0]
  return (
    <Site>
      <div className={`content versions${shown ? ' versions--shown' : ''}`}>
        <div className="row-spaced admin__head">
          <h1>Versions</h1>
          <a href={adminLinks.edit(post.id)} className="btn btn--gray">
            Edit the {nounOf(post)}
          </a>
        </div>
        <p>
          Every save of <strong>{post.title || 'Untitled'}</strong>, from here, the app or the MCP. Only you can see them.
        </p>
        <div className="versions__panes">
          <nav aria-label="Versions">
            {!revisions.length && <p>None yet: the next save is the first.</p>}
            <ol className="versions__list">
              {revisions.map((r) => (
                <li key={r.revision}>
                  <a href={link({ version: r.revision, ...(first && first.revision < total && { before: first.revision + 1 }) })} aria-current={shown?.revision.revision === r.revision ? 'true' : undefined}>
                    <span className="versions__did">{whatItDid(r)}</span>
                    <small>
                      <When at={r.savedAt} />
                      {whoDidIt(r) && ` · ${whoDidIt(r)}`}
                      {r.revision === total && ' · Now'}
                    </small>
                  </a>
                </li>
              ))}
            </ol>
            <p className="versions__pages">
              {first && first.revision < total && <a href={adminLinks.versions(post.id)}>Newest</a>}
              {last && last.revision > 1 && <a href={link({ before: last.revision })}>Older</a>}
            </p>
          </nav>
          {shown ? <Version key={shown.revision.revision} data={data} shown={shown} /> : revisions.length > 0 && <p className="versions__hint">Choose one to see what is different now.</p>}
        </div>
      </div>
    </Site>
  )
}

function Version({ data: { post }, shown }: { data: VersionsData; shown: NonNullable<VersionsData['shown']> }) {
  const { revision, compared } = shown
  const { restore } = revision
  const noun = nounOf(post)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [html, setHtml] = useState<string | null>(null)
  // What the editor kept here and has not saved. Restoring would leave it
  // behind, so it comes first.
  const [unsaved, setUnsaved] = useState(false)
  useEffect(() => {
    const look = () => setUnsaved(!!readDraft(draftKey(post.id)))
    look()
    window.addEventListener('focus', look)
    window.addEventListener('storage', look)
    return () => {
      window.removeEventListener('focus', look)
      window.removeEventListener('storage', look)
    }
  }, [post.id])

  async function bringBack() {
    if (readDraft(draftKey(post.id))) return setUnsaved(true)
    if (!window.confirm(`Restore version ${revision.revision}? ${post.published ? 'Readers see it at once. ' : ''}What the ${noun} says now stays here as a version, so you can go back.`)) return
    setBusy(true)
    setError(null)
    try {
      const out = await restoreVersionFn({ data: { id: post.id, version: revision.revision, expectedUpdatedAt: restore.expectedUpdatedAt } })
      if (out.ok) window.location.href = adminLinks.versions(post.id)
      else setError(out.current ? `The ${noun} was saved somewhere else since this page opened, so nothing was restored. Reload to compare with what it says now.` : out.error)
    } catch {
      // The same request again does nothing more if this one got through.
      setError('The site did not answer. Reload to see whether it was restored.')
    } finally {
      setBusy(false)
    }
  }

  async function read(open: boolean) {
    if (!open || html !== null) return
    try {
      setHtml((await previewFn({ data: { markdown: revision.content } })).html)
    } catch {
      setHtml('<p>It could not be drawn just now.</p>')
    }
  }

  return (
    <section className="versions__shown" aria-label={`Version ${revision.revision}`}>
      <h2>
        {revision.title || 'Untitled'} <small>version {revision.revision}</small>
      </h2>
      {restore.changes.length ? (
        <>
          <Comparison compared={compared} removed={`In the ${noun} now`} added="In this version" />
          {restore.keeps.length > 0 && (
            <ul className="versions__keeps">
              {restore.keeps.map(({ field, why }) => (
                <li key={field}>{why}.</li>
              ))}
            </ul>
          )}
          {restore.problem ? (
            <div className="notice notice--warning">{restore.problem}.</div>
          ) : unsaved ? (
            <div className="notice notice--warning">
              This browser has changes to the {noun} that were not saved. <a href={adminLinks.edit(post.id)}>Save or discard them in the editor</a> before restoring.
            </div>
          ) : (
            <button type="button" className="btn" disabled={busy} onClick={bringBack}>
              {busy ? 'Restoring…' : 'Restore this version…'}
            </button>
          )}
        </>
      ) : (
        <p>The {noun} says the same now.</p>
      )}
      {error && (
        <div className="notice notice--danger" role="alert">
          {error}
        </div>
      )}
      <details onToggle={(e) => void read(e.currentTarget.open)}>
        <summary>Read it</summary>
        {html === null ? <p>Drawing it…</p> : <article className="content blog-post" dangerouslySetInnerHTML={{ __html: html }} />}
      </details>
      <details>
        <summary>Markdown</summary>
        <pre>{revision.content}</pre>
      </details>
    </section>
  )
}
