// Pieces of the Go templates written as HTML strings, for the places where
// a post's rendered markdown sits beside them in one element: a post's
// article holds its header, notices and content as siblings, which the
// stylesheet's `.content > p` rules rely on, so it is drawn as one string.

import { madeLabel } from '#/lib/made'
import type { MetaView, PostView, ProjectView } from '#/lib/views'

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&#34;', "'": '&#39;' }

/// Text made safe for HTML, as pongo2's autoescape wrote it.
export const esc = (text: string | number) => String(text).replace(/[&<>"']/g, (c) => ESCAPES[c]!)

/// The sanitize filter (internal/templates.go) for titles: everything but
/// ASCII letters, digits, _, whitespace and - – — : " ' ! ? removed, then
/// trimmed. Emoji go, for one.
export const sanitizeTitle = (title: string) => title.replace(/[^\w\t\n\f\r \-–—:"'!?]/g, '').trim()

/// Whether readers are voting for a post now, for the admin's fire in lists.
export const hotVotes = (meta: MetaView) => (meta.votesUsers > 10 && meta.fresh7) || (meta.votesUsers > 30 && meta.fresh30)

/// The line under a post's title: its date and how long it takes, and for
/// the admin its votes and views and how many the newsletter went to.
function metaInner(meta: MetaView, admin: boolean, notified: number | null): string {
  const parts = [`<time datetime="${esc(meta.dateTime)}" title="${esc(meta.dateTime)}">${esc(meta.dateLabel)}</time>`, `<span title="${meta.words} words">${meta.readMinutes} min read</span>`]
  if (admin && meta.votesTotal > 0) parts.push(`<span title="${meta.votesUsers} readers voted">${meta.votesTotal} votes</span>`)
  if (admin && meta.published) parts.push(`<span title="${meta.score} score">${meta.views} views</span>`)
  if (!meta.published) parts.push('<span>Draft</span>')
  if (admin && notified != null) parts.push(`<span>${notified} Notified</span>`)
  return parts.join(' ')
}

/// Everything inside a post's <article class="content blog-post">.
export function articleInner(post: PostView, admin: boolean, editHref: string): string {
  let html = ''
  if (admin) html += `<div class="notice notice--warning"><a href="${esc(editHref)}" class="btn btn--warning btn--sm">Edit</a></div>`
  html += `<header><h1>${esc(post.title)}</h1><div class="meta">${metaInner(post.meta, admin, post.notified)}</div></header>`
  if (post.outOfDate) {
    html += `<p class="notice notice--warning">This post was last updated <code>${esc(post.outOfDate)}</code> and may be out of date </p>`
  }
  html += post.html
  if (post.tags.includes('tutorial')) {
    html += `<p class="notice notice--info">If you enjoyed this tutorial, please consider <a href="/blog/donate/${esc(post.slug)}">sponsoring my work on GitHub</a> 🤗 </p>`
  }
  return html
}

/// A link to [url] said as its site's name, or as [name]; nothing for
/// anything but a web page.
function outbound(url: string, name?: string): string {
  let host: string
  try {
    const { protocol, hostname } = new URL(url)
    if (!/^https?:$/.test(protocol)) return ''
    host = hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
  return `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(name ?? host)}</a>`
}

/// Everything inside a project's <article class="content blog-post">: its
/// title, what there is to say of it in a line, where else it is, and what it
/// says. What it does not have is left out, but for when it was made, which
/// is said not to be known.
export function projectInner(project: ProjectView, editHref?: string): string {
  const facts = [
    `<span>${esc(madeLabel(project) || 'Date unknown')}</span>`,
    ...[project.status, project.revenue].filter(Boolean).map((text) => `<span>${esc(text)}</span>`),
    ...project.categories.map((name) => `<a href="/projects?category=${esc(encodeURIComponent(name.toLowerCase()))}">${esc(name)}</a>`),
    ...(project.published ? [] : ['<span>Draft</span>']),
  ]
  const links = [outbound(project.website), outbound(project.sourceUrl, 'Source')].filter(Boolean)
  let html = ''
  if (editHref) html += `<div class="notice notice--warning"><a href="${esc(editHref)}" class="btn btn--warning btn--sm">Edit</a></div>`
  html += `<header${project.thumb ? ' class="has-thumb"' : ''}><div><h1>${esc(project.title)}</h1><div class="meta plain-links">${facts.join(' ')}</div>`
  if (links.length) html += `<div class="meta">${links.join(' ')}</div>`
  html += '</div>'
  if (project.thumb) html += `<div class="thumb"><img src="${esc(project.thumb)}" width="96" height="96" alt=""></div>`
  html += '</header>'
  return html + (project.html.trim() ? project.html : project.summary ? `<p>${esc(project.summary)}</p>` : '')
}
