// The post editor (Go's templates/pages/blog/edit.html and frontend/editor),
// as a React page around a CodeMirror body (src/components/editor/
// codemirror.ts). What the old one did, it still does:
// - the title, then the other fields folded away: slug, tags, summary,
//   featured image, the date, stage, accent color and unlisted, and the
//   newsletter;
// - a markdown body with the keys CodeMirror gave it (Tab, Shift-Tab, Enter
//   keeping the indent), spelling checked, styled as markdown with every
//   mark left in;
// - an image or video pasted or dropped on the body is uploaded and its
//   markdown put at the cursor, and an image pasted or dropped on the social
//   image field fills it in; an image or video on a line of its own shows
//   its thumbnail (a small copy, or the video's poster) under the line, with
//   Replace, and a tap on the thumbnail opens it large;
// - the Image button opens the post's media tray
//   (src/components/editor/mediaTray.tsx), which uploads several at once and
//   puts one in at the cursor, or several as a gallery; every upload from
//   here goes in the post's tray, and a gallery fence shows as a card
//   (src/components/editor/galleryCard.tsx);
// - a live preview of the post as its page draws it, with the word count,
//   half a second after typing stops, scrolled to the heading the cursor is
//   under, its widgets running;
// - a widget fence shows as a card with a form for its settings
//   (src/components/editor/widgetCard.tsx); Insert widget, or a slash alone
//   on a line, opens the picker; on the dev server, Prepare for publish
//   publishes the post's local builds and pins the versions.
// On a wide window the body and the preview are side by side and fill it;
// on an iPad held upright or a phone one shows at a time, in a box the size
// of what the window shows above the on-screen keyboard: one bar at the top
// holding every action, the body (or the preview) scrolling under it, and
// Other Fields as a sheet.
// Saving keeps you on the page (Cmd or Ctrl-S too); the first save of a new
// post gives the page its /admin/edit/{id} address. Every change is kept in
// the browser until it is saved (src/components/editor/draft.ts). Leaving
// with unsaved changes asks first. Refusals (a taken slug, a post too old to
// send) are shown beside the buttons. A post saved somewhere else since it
// was opened is not saved over: both are kept, compared, or one chosen.
// Versions (src/components/editor/versions.tsx) has every save of the post.
//
// A project (BRIEF.md, Things I've made) is written here too: its tags are
// its categories, and it has fields of its own
// (src/components/editor/entryFields.tsx) where a post has a date, a stage, a
// listing and the newsletter.

import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { EditorView } from '@codemirror/view'
import { Site, Tags, adminLinks } from '#/components/site'
import { clearDraft, draftKey, readDraft, writeDraft, type Draft } from '#/components/editor/draft'
import { FeaturedChoices, LinksField, ProjectFields, thumbnail } from '#/components/editor/entryFields'
import { Ico } from '#/components/editor/icons'
import { GalleryCard } from '#/components/editor/galleryCard'
import { MediaTray, type Picked, type TrayProps } from '#/components/editor/mediaTray'
import { Comparison } from '#/components/editor/versions'
import { WidgetCard, WidgetPicker, type PickerProps } from '#/components/editor/widgetCard'
import {
  attachFn,
  deleteFn,
  newsletterStatusFn,
  prepareWidgetsFn,
  previewFn,
  publishFn,
  saveCopyFn,
  savePostFn,
  sendNewsletterFn,
  setListedFn,
  unpublishFn,
} from '#/lib/adminFns'
import { captions } from '#/lib/captions'
import { articleInner, projectInner } from '#/lib/html'
import { galleryFence, itemLine } from '#/lib/gallery'
import { madeLabel, madeProblem } from '#/lib/made'
import { isVideoFile, MEDIA_CHANGED, type MediaInfo } from '#/lib/media'
import { paletteOf, RUST, type Palette } from '#/lib/palette'
import { postPhotos } from '#/lib/postPhotos'
import { NEW_PROJECT } from '#/lib/projectIds'
import { compare, type ProjectFacts, type Said } from '#/lib/versions'
import type { PostView } from '#/lib/views'
import { Widgets } from '#/lib/widgetMount'
import { findFences, type Catalog } from '#/lib/widgets'
import type { EditorData, EditorPost, NewsletterView, Outcome, Preview, SaveInput } from '#/server/editor'

// ---------------------------------------------------------------------------
// The form's fields

type Fields = {
  title: string
  slug: string
  content: string
  tags: string[]
  image: string
  summary: string
  /// As the date input holds it, in UTC: 2026-10-13T09:00. Empty for a new
  /// post, which is dated when it is saved.
  date: string
  stage: string
  unlisted: boolean
  /// #rrggbb, or empty for the site's own color.
  accent: string
  /// The projects it is about, or a project's posts, by id.
  links: string[]
} & ProjectFacts

/// A post's, which has none.
const NO_FACTS: ProjectFacts = { started: '', ended: '', ongoing: false, status: '', website: '', sourceUrl: '', revenue: '' }

const EMPTY: Fields = { title: '', slug: '', content: '', tags: [], image: '', summary: '', date: '', stage: '0', unlisted: false, accent: '', links: [], ...NO_FACTS }

/// An ISO date as a datetime-local input's value, in UTC.
const toInput = (iso: string) => iso.slice(0, 16)
/// A datetime-local input's value, read as UTC, as ISO 8601.
const fromInput = (value: string) => {
  const date = new Date(`${value}Z`)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

const fieldsOf = (post: EditorPost | null): Fields =>
  post
    ? {
        title: post.title,
        slug: post.slug,
        content: post.content,
        tags: post.tags,
        image: post.image,
        summary: post.summary,
        date: toInput(post.date),
        stage: String(post.stage),
        unlisted: post.unlisted,
        accent: post.accent,
        links: post.links.map((one) => one.id),
        ...NO_FACTS,
        ...post.project,
      }
    : EMPTY

const same = (a: Fields, b: Fields) => JSON.stringify(a) === JSON.stringify(b)

const factsOf = ({ started, ended, ongoing, status, website, sourceUrl, revenue }: Fields): ProjectFacts => ({ started, ended, ongoing, status, website, sourceUrl, revenue })

/// What the fields say, as it is saved and compared.
function saying(fields: Fields, isProject: boolean): Said {
  const { title, slug, content, summary, image, accent, tags, unlisted } = fields
  const said = { title, slug, content, summary, image, accent }
  return isProject ? { ...said, categories: tags, ...factsOf(fields) } : { ...said, tags, stage: stageOf(fields), unlisted }
}

const stageOf = (fields: Fields) => Number.parseInt(fields.stage, 10) || 0

/// Whether [post] is [fields], saved: the site capitalises titles, lowers
/// tags and makes an empty slug, and dates a draft each time.
function isSaved(mine: Fields, post: EditorPost): boolean {
  const plain = (title: string) => title.toLowerCase().split(/\s+/).filter(Boolean).join(' ')
  const trimmed = (facts: ProjectFacts) => JSON.stringify(Object.values(facts).map((fact) => (typeof fact === 'string' ? fact.trim() : fact)))
  return (
    plain(mine.title) === plain(post.title) &&
    (!mine.slug.trim() || mine.slug.trim() === post.slug) &&
    mine.content === post.content &&
    mine.summary === post.summary &&
    mine.image.trim() === post.image &&
    stageOf(mine) === post.stage &&
    mine.unlisted === post.unlisted &&
    mine.accent === post.accent &&
    [...new Set(mine.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))].join() === post.tags.join().toLowerCase() &&
    [...mine.links].sort().join() === post.links.map((one) => one.id).sort().join() &&
    trimmed(factsOf(mine)) === trimmed(factsOf(fieldsOf(post)))
  )
}

/// What Save sends. The date goes only when it was changed here, so a draft
/// saved without touching it is dated then, as on the Go site. With [seen],
/// the save is refused if the post was saved somewhere else since then. Of
/// its links, only what was changed here goes, as they can be made from the
/// other side too.
function saveInput(fields: Fields, baseline: Fields, isProject: boolean, id: string | undefined, seen: string | undefined): SaveInput {
  return {
    link: fields.links.filter((one) => !baseline.links.includes(one)),
    unlink: baseline.links.filter((one) => !fields.links.includes(one)),
    project: isProject ? factsOf(fields) : undefined,
    id,
    expectedUpdatedAt: seen,
    title: fields.title,
    slug: fields.slug,
    content: fields.content,
    tags: fields.tags,
    image: fields.image,
    summary: fields.summary,
    date: fields.date && fields.date !== baseline.date ? fromInput(fields.date) : undefined,
    stage: stageOf(fields),
    unlisted: fields.unlisted,
    accent: fields.accent,
  }
}

/// Before any save there could be.
const NEVER = new Date(0).toISOString()

// ---------------------------------------------------------------------------
// Images

/// The body's module (src/components/editor/codemirror.ts), loaded with the
/// editor.
type Body = typeof import('#/components/editor/codemirror')

const imagesIn = (files: FileList | null | undefined) => [...(files ?? [])].filter((file) => file.type.startsWith('image/'))

/// What the body takes: images, and videos (MP4, MOV, WebM).
const mediaIn = (files: FileList | null | undefined) => [...(files ?? [])].filter((file) => file.type.startsWith('image/') || isVideoFile(file))

/// What the file pickers offer.
const ACCEPT_MEDIA = 'image/*,video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm'

/// Uploads [file] (src/routes/api/admin/upload.ts) and returns its /media/
/// path: an image as a form, a video as the request's body, so the server
/// can stream it to disk. [progress] hears how much has gone. With [post],
/// it goes in that post's media tray.
function upload(file: File, signal?: AbortSignal, progress?: (fraction: number) => void, post?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const image = file.type.startsWith('image/')
    const query = new URLSearchParams()
    if (!image) query.set('name', file.name)
    if (post) query.set('post', post)
    xhr.open('POST', `/api/admin/upload${query.size ? `?${query}` : ''}`)
    xhr.responseType = 'json'
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total) progress?.(e.loaded / e.total)
    }
    xhr.onload = () => {
      const answer = xhr.response as { url?: string; error?: string } | null
      if (xhr.status >= 200 && xhr.status < 300 && answer?.url) resolve(answer.url)
      else reject(new Error(answer?.error ?? `The upload failed (${xhr.status})`))
    }
    xhr.onerror = () => reject(new Error('The upload failed: the connection was lost'))
    xhr.onabort = () => reject(new DOMException('The upload was stopped', 'AbortError'))
    signal?.addEventListener('abort', () => xhr.abort(), { once: true })
    if (image) {
      const body = new FormData()
      body.append('file', file)
      xhr.send(body)
    } else {
      xhr.setRequestHeader('content-type', file.type || 'application/octet-stream')
      xhr.send(file)
    }
  })
}

/// The preview's headings from the post's markdown, in order (not the
/// title's, which sits in the article's header).
const HEADINGS = ':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6'

// ---------------------------------------------------------------------------
// The page

type Message = { kind: 'error' | 'done'; text: string }

const reason = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Something went wrong')

const STATE_LABELS = { draft: 'Draft', published: 'Published', unlisted: 'Unlisted' }

const VERSIONS_TITLE = 'Every save of it, to compare and go back to'

const subscribers = (n: number) => `${n} subscriber${n === 1 ? '' : 's'}`

/// Where one pane is shown at a time (iPad upright and phones).
const ONE_PANE = '(max-width: 999px)'

/// When a kept copy was made, as a person says it.
const keptAt = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/// A widget or gallery fence's card, as CodeMirror last drew it.
type Card = { id: number; kind: 'widget' | 'gallery'; info: string; body: string }

/// The media tray, open: where it hangs from on two panes (null for a
/// sheet), and when a gallery's card opened it, where what is chosen goes.
type Tray = { at: TrayProps['at']; adding?: (items: Picked[]) => void }

let cardIds = 0
const cardId = new WeakMap<HTMLElement, number>()
const idOf = (dom: HTMLElement) => {
  let id = cardId.get(dom)
  if (id === undefined) cardId.set(dom, (id = ++cardIds))
  return id
}

/// The widget picker, open: where it inserts, and the slash's line when a
/// slash opened it.
type Picker = { pos: number; slash?: number; at: PickerProps['at'] }

export function Editor({ data }: { data: EditorData }) {
  const { isProject } = data
  const noun = isProject ? 'project' : 'post'
  const list = isProject ? { href: adminLinks.projects, name: 'Projects' } : { href: adminLinks.drafts, name: 'Posts' }
  // A new one's kept copy, one for a post and one for a project.
  const unsavedId = isProject ? NEW_PROJECT : undefined
  const [saved, setSaved] = useState<EditorPost | null>(data.post)
  const [baseline, setBaseline] = useState<Fields>(() => fieldsOf(data.post))
  const [fields, setFields] = useState<Fields>(() => fieldsOf(data.post))
  const [offered, setOffered] = useState<string[]>(data.tags)
  const [preview, setPreview] = useState<Preview>(data.preview)
  const [newsletter, setNewsletter] = useState<NewsletterView | null>(data.newsletter)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<Message | null>(null)
  const [uploading, setUploading] = useState(0)
  const [full, setFull] = useState(false)
  const [view, setView] = useState<'write' | 'preview'>('write')
  const [other, setOther] = useState(false)
  const [onePane, setOnePane] = useState(false)
  const [kept, setKept] = useState<Draft<Fields> | null>(null)
  // The post as it was saved somewhere else while it was edited here.
  const [theirs, setTheirs] = useState<EditorPost | null>(null)
  const [comparing, setComparing] = useState(false)
  // The post's updatedAt that what is in the form was written over.
  const seen = useRef(data.post?.updatedAt)
  const [ready, setReady] = useState(false)
  const [testTo, setTestTo] = useState('')
  const [newTag, setNewTag] = useState('')
  const [widgets, setWidgets] = useState<Catalog>(data.widgets)
  const [cards, setCards] = useState<Map<HTMLElement, Card>>(() => new Map())
  const [picker, setPicker] = useState<Picker | null>(null)
  const [tray, setTray] = useState<Tray | null>(null)
  // What a new post uploaded before its first save, which attaches it.
  const held = useRef<string[]>([])

  const host = useRef<HTMLDivElement>(null)
  const body = useRef<EditorView | null>(null)
  const cm = useRef<Body | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const main = useRef<HTMLDivElement>(null)
  const article = useRef<HTMLElement>(null)
  const replacing = useRef<number | null>(null)
  const replacer = useRef<HTMLInputElement>(null)
  const heading = useRef(-1)
  const unaligned = useRef(false)
  const current = useRef(fields)
  current.current = fields
  const leaving = useRef(false)
  // Nothing is kept in the browser until the copy already there has been
  // looked at, and while it is offered back.
  const holding = useRef(true)

  const dirty = !saved || !same(fields, baseline)
  const set = <K extends keyof Fields>(key: K, value: Fields[K]) => setFields((f) => ({ ...f, [key]: value }))
  const fail = (file: File, error: unknown) => setMessage({ kind: 'error', text: `${file.name}: ${reason(error)}` })
  // Every upload from the editor goes in the post's tray, once it has an id.
  const savedId = useRef(saved?.id)
  savedId.current = saved?.id
  // A new post's uploads (paste, drop, Replace, the tray, the featured image)
  // are held until its first save attaches them; one that finishes after
  // that save is attached to the post it made.
  const sendFile = async (file: File, signal?: AbortSignal, progress?: (fraction: number) => void) => {
    const post = savedId.current
    const url = await upload(file, signal, progress, post)
    if (!post) {
      const now = savedId.current
      if (!now) held.current = [...held.current, url]
      else void attachFn({ data: { id: now, paths: [url] } }).catch(() => {})
    }
    return url
  }

  // The body. Made once the page is in the browser, with CodeMirror loaded
  // then, so the public pages never carry it; the server draws the text
  // alone until then.
  useEffect(() => {
    let editor: EditorView | null = null
    let gone = false
    void import('#/components/editor/codemirror').then((mod) => {
      if (gone || !host.current) return
      cm.current = mod
      editor = mount(mod, host.current)
      body.current = editor
      setReady(true)
    })
    return () => {
      gone = true
      editor?.destroy()
      body.current = null
    }
  }, [])

  function mount(mod: Body, parent: HTMLElement): EditorView {
    const editor: EditorView = mod.createBody({
      doc: current.current.content,
      parent,
      labelledBy: 'l-content',
      // One pane: the body scrolls under the bar and ends at the keyboard;
      // the cursor keeps a little clear of both.
      margins: () => (window.matchMedia(ONE_PANE).matches ? { top: 8, bottom: 24 } : null),
      onChange: (text) => setFields((f) => (f.content === text ? f : { ...f, content: text })),
      onCursor: (state) => follow(mod.headingAt(state, state.selection.main.head)),
      onFiles: (files, pos) => void mod.uploadImages(editor, files, pos, sendFile, fail),
      actions: {
        replace: (_, pos) => {
          replacing.current = pos
          replacer.current?.click()
        },
        cancel: mod.cancelUpload,
      },
      cards: {
        show: (dom, fence) =>
          setCards((all) => {
            const was = all.get(dom)
            if (was && was.kind === fence.kind && was.info === fence.info && was.body === fence.body) return all
            return new Map(all).set(dom, { id: idOf(dom), ...fence })
          }),
        hide: (dom) =>
          setCards((all) => {
            if (!all.has(dom)) return all
            const next = new Map(all)
            next.delete(dom)
            return next
          }),
      },
      onSlash: (lineFrom) => openPicker(lineFrom + 1, lineFrom),
    })
    return editor
  }

  /// Opens the widget picker to insert at [pos] (in place of the slash on
  /// the line at [slash], when a slash opened it): under the line on two
  /// panes, as a sheet on one.
  function openPicker(pos: number, slash?: number) {
    const editor = body.current
    const box = host.current?.getBoundingClientRect()
    if (!editor || !box || window.matchMedia(ONE_PANE).matches) return setPicker({ pos, slash, at: null })
    const line = editor.coordsAtPos(Math.min(pos, editor.state.doc.length))
    const below = (line?.bottom ?? box.top + 24) + 6
    const above = below + 360 > window.innerHeight && (line?.top ?? 0) - box.top > 200
    setPicker({ pos, slash, at: { top: above ? (line?.top ?? below) - 6 : below, left: box.left + 16, width: Math.min(544, box.width - 32), above } })
  }

  function pick(fence: string) {
    const editor = body.current
    const open = picker
    setPicker(null)
    if (!editor || !cm.current || !open) return
    cm.current.insertFence(editor, open.pos, fence, open.slash)
    editor.focus()
  }

  function closePicker() {
    setPicker(null)
    body.current?.focus()
  }

  const insertWidget = () => {
    const editor = body.current
    if (editor) openPicker(editor.state.selection.main.head)
  }

  // One pane or two, as the window is.
  useEffect(() => {
    const query = window.matchMedia(ONE_PANE)
    const read = () => {
      setOnePane(query.matches)
      // Full screen is for two panes; one pane is the page already.
      if (query.matches) setFull(false)
    }
    read()
    query.addEventListener('change', read)
    return () => query.removeEventListener('change', read)
  }, [])

  // One pane: the editor is a fixed box the size and place of what the
  // window shows (src/styles.css), so with the on-screen keyboard up it ends
  // at the keyboard, its bar stays at the top, and only the body scrolls,
  // however iOS moves the page to show the cursor. When the box shrinks
  // under the cursor, the body brings it back into view.
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const root = document.documentElement
    let height = viewport.height
    const fit = () => {
      root.style.setProperty('--view-h', `${viewport.height}px`)
      root.style.setProperty('--view-top', `${viewport.offsetTop}px`)
      const shrank = viewport.height < height
      height = viewport.height
      const editor = body.current
      if (shrank && editor?.hasFocus && window.matchMedia(ONE_PANE).matches) requestAnimationFrame(() => cm.current?.keepCursorInView(editor))
    }
    fit()
    viewport.addEventListener('resize', fit)
    viewport.addEventListener('scroll', fit)
    return () => {
      viewport.removeEventListener('resize', fit)
      viewport.removeEventListener('scroll', fit)
      root.style.removeProperty('--view-h')
      root.style.removeProperty('--view-top')
    }
  }, [])

  // A copy kept in this browser, offered back when it differs from the
  // server's.
  const key = draftKey(saved?.id ?? unsavedId)
  useEffect(() => {
    const copy = readDraft<Fields>(draftKey(data.post?.id ?? unsavedId))
    // One kept before posts had colors, or links, says nothing of the post's.
    const { accent, links } = fieldsOf(data.post)
    const fresh = copy && { ...copy, fields: { ...EMPTY, accent, links, ...(copy.fields as Partial<Fields>) } }
    if (fresh && !same(fresh.fields, fieldsOf(data.post)) && !(data.post && isSaved(fresh.fields, data.post))) setKept(fresh)
    else holding.current = false
  }, [])

  // Every change is kept until it is saved.
  useEffect(() => {
    if (holding.current) return
    if (same(fields, baseline)) clearDraft(key)
    else writeDraft(key, fields, seen.current)
  }, [fields, baseline, key, kept])

  /// Whether the post was saved somewhere else after [copy] was written.
  const isBehind = (copy: Draft<Fields>) => !!data.post && (copy.over ? copy.over !== data.post.updatedAt : copy.at <= Date.parse(data.post.updatedAt))

  function restore() {
    if (!kept) return
    holding.current = false
    setKept(null)
    // Saving it is then refused, and both are shown. The date is the post's:
    // its own may be from before the post was published.
    const behind = isBehind(kept)
    if (behind) seen.current = kept.over ?? NEVER
    setFields(behind ? { ...kept.fields, date: baseline.date } : kept.fields)
    if (body.current) cm.current?.setBody(body.current, kept.fields.content)
  }

  function discard() {
    holding.current = false
    setKept(null)
  }

  // The live preview, half a second after the body or date last changed,
  // or a video in it finished converting (the body's thumbnail says so).
  const [mediaChanges, setMediaChanges] = useState(0)
  useEffect(() => {
    const on = () => setMediaChanges((n) => n + 1)
    const at = host.current
    at?.addEventListener(MEDIA_CHANGED, on)
    return () => at?.removeEventListener(MEDIA_CHANGED, on)
  }, [])
  // A project's page may show its featured image, and a post's does not.
  const pageImage = isProject ? fields.image : undefined
  const previewed = useRef({ content: fields.content, date: fields.date, image: pageImage, media: mediaChanges })
  const asked = useRef(0)
  useEffect(() => {
    const was = previewed.current
    if (was.content === fields.content && was.date === fields.date && was.image === pageImage && was.media === mediaChanges) return
    const timer = setTimeout(async () => {
      const ask = ++asked.current
      previewed.current = { content: fields.content, date: fields.date, image: pageImage, media: mediaChanges }
      try {
        const shown = await previewFn({ data: { markdown: fields.content, date: fields.date ? fromInput(fields.date) : undefined, image: pageImage } })
        if (ask === asked.current) setPreview(shown)
      } catch (error) {
        if (ask === asked.current) setMessage({ kind: 'error', text: `The preview failed: ${reason(error)}` })
      }
    }, 500)
    return () => clearTimeout(timer)
  }, [fields.content, fields.date, pageImage, mediaChanges])

  // The post as its page draws it (src/lib/html.ts), as the Go editor's
  // preview showed it: dated, with the word count, and never a draft.
  const post: PostView = {
    id: saved?.id ?? '',
    slug: fields.slug,
    title: fields.title,
    meta: {
      dateTime: preview.dateTime,
      dateLabel: preview.dateLabel,
      words: preview.words,
      readMinutes: preview.readMinutes,
      published: true,
      votesTotal: 0,
      votesUsers: 0,
      views: 0,
      score: 0,
      fresh7: true,
      fresh30: true,
    },
    html: preview.html,
    tags: fields.tags,
    published: true,
    votesTotal: 0,
    votesUsers: 0,
    outOfDate: null,
    notified: null,
  }
  // A date half typed is none yet.
  const facts = { ...factsOf(fields), ...(madeProblem(fields) ? { started: '', ended: '', ongoing: false } : {}) }
  const articleHtml = isProject
    ? projectInner({ ...facts, id: '', slug: fields.slug, title: fields.title, published: true, categories: fields.tags, summary: fields.summary, html: preview.html, thumb: preview.thumb })
    : articleInner(post, false, '')
  const palette = useMemo(() => paletteOf(fields.accent) ?? undefined, [fields.accent])
  // The preview's HTML is put in here rather than by React, so its widgets
  // (src/lib/widgetMount.ts) can be kept across a new preview: one whose
  // module did not change is moved into the new HTML and given its new props.
  const firstHtml = useRef(articleHtml)
  const shownHtml = useRef(articleHtml)
  const running = useRef<Widgets | null>(null)
  useEffect(() => {
    const page = article.current
    if (!page) return
    if (shownHtml.current !== articleHtml) {
      page.innerHTML = articleHtml
      shownHtml.current = articleHtml
    }
    captions(page)
    if (running.current || page.querySelector('div.widget')) (running.current ??= new Widgets({ admin: true })).sync(page)
    // A heading typed before the preview had drawn it is gone to now.
    if (unaligned.current) showHeading(false)
    // Its galleries and photos do what they do on the page.
    return postPhotos(page)
  }, [articleHtml])
  useEffect(() => () => running.current?.destroy(), [])

  // The post's dev pins, which Prepare for publish publishes and repins.
  const devPins = useMemo(() => [...new Set(findFences(fields.content).flatMap((f) => (f.pin?.version === 'dev' ? [f.pin.name] : [])))], [fields.content])

  /// Scrolls the preview to the heading the cursor is under, or its top.
  /// Until the preview has that heading, it stays where it is and goes there
  /// when the preview is drawn again.
  function showHeading(smooth: boolean) {
    const box = scroller.current
    const page = article.current
    if (!box || !page || box.offsetParent === null) return
    const target = heading.current < 0 ? null : page.querySelectorAll<HTMLElement>(HEADINGS)[heading.current]
    unaligned.current = heading.current >= 0 && !target
    if (unaligned.current) return
    const behavior = smooth ? 'smooth' : 'instant'
    // One pane: the preview scrolls with the rest, under the bar.
    const scrolls = window.matchMedia(ONE_PANE).matches ? main.current : box
    if (!scrolls) return
    scrolls.scrollTo({ top: target ? target.getBoundingClientRect().top - scrolls.getBoundingClientRect().top + scrolls.scrollTop - 12 : 0, behavior })
  }

  /// The preview follows the cursor from heading to heading.
  function follow(index: number) {
    if (index === heading.current) return
    heading.current = index
    showHeading(true)
  }

  // Switching between Write and Preview on one pane keeps the place.
  useEffect(() => {
    if (!onePane) return
    if (view === 'preview') showHeading(false)
    else if (body.current) cm.current?.revealCursor(body.current)
  }, [view])

  // Unsaved changes are not lost by leaving the page.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (!dirty || leaving.current) return
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  // Full screen hides the page behind it, as does the sheet.
  const covered = full || (other && onePane)
  useEffect(() => {
    if (!covered) return
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = overflow
    }
  }, [covered])
  useEffect(() => {
    if (full) body.current?.focus()
  }, [full])

  // Cmd or Ctrl-S saves, wherever the cursor is; Escape leaves full screen
  // and closes the sheet.
  const saveKey = useRef<() => void>(() => {})
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        saveKey.current()
      } else if (e.key === 'Escape') {
        setFull(false)
        if (window.matchMedia(ONE_PANE).matches) setOther(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /// Takes the post as the server has it. The form follows unless it was
  /// edited while the server was answering, which then stays unsaved.
  function accept(post: EditorPost, sent?: Fields) {
    const fresh = fieldsOf(post)
    seen.current = post.updatedAt
    setTheirs(null)
    setSaved(post)
    setBaseline(fresh)
    if (!sent || same(current.current, sent)) {
      setFields(fresh)
      if (body.current) cm.current?.setBody(body.current, fresh.content)
    }
    setOffered((tags) => [...new Set([...tags, ...post.tags])])
    if (!saved || saved.id !== post.id) {
      // A new post has its own address now, and its own kept copy. The page
      // stays as it is, so the cursor and what is being typed are not
      // disturbed.
      clearDraft(draftKey(unsavedId))
      // The browser's own replaceState: the router patches the one on
      // window.history to navigate, which would make the editor anew and
      // lose the body's undo history and any upload under way.
      History.prototype.replaceState.call(window.history, window.history.state, '', adminLinks.edit(post.id))
      // What it uploaded before it had an id is attached now (and an upload
      // still going is attached when it is done); what its text shows was
      // attached by the save.
      savedId.current = post.id
      const paths = held.current
      held.current = []
      if (paths.length) {
        attachFn({ data: { id: post.id, paths } })
          .then((out) => !out.ok && setMessage({ kind: 'error', text: out.error }))
          .catch((error) => setMessage({ kind: 'error', text: `The uploads could not be kept with the ${noun}: ${reason(error)}` }))
      }
    }
  }

  /// Saves what is in the form, if anything changed. Null when refused.
  async function persist(): Promise<EditorPost | null> {
    if (saved && same(current.current, baseline)) return saved
    const sent = current.current
    const out = await savePostFn({ data: saveInput(sent, baseline, isProject, saved?.id, saved ? seen.current : undefined) })
    if (!out.ok) {
      if (out.current && isSaved(sent, out.current)) {
        // This editor's own save, whose answer never came.
        accept(out.current, sent)
        return out.current
      }
      if (out.current) setTheirs(out.current)
      else setMessage({ kind: 'error', text: out.error })
      return null
    }
    accept(out.value, sent)
    return out.value
  }

  /// Saved somewhere else meanwhile: what is here becomes a draft of its
  /// own, and the post is left as it was saved.
  async function keepBoth() {
    if (!saved || busy) return
    setBusy('copy')
    setMessage(null)
    try {
      // A new one has no links yet, so all of these are to be made.
      const copy = check(await saveCopyFn({ data: saveInput(current.current, { ...baseline, links: [] }, isProject, undefined, undefined) }))
      if (!copy) return
      leaving.current = true
      clearDraft(draftKey(saved.id))
      window.location.href = adminLinks.edit(copy.id)
    } catch (error) {
      setMessage({ kind: 'error', text: reason(error) })
    } finally {
      setBusy(null)
    }
  }

  /// The one saved somewhere else, in place of what is here.
  function useTheirs() {
    if (theirs && window.confirm('Use the saved version? What you changed here is dropped.')) accept(theirs)
  }

  /// What is here, saved over it. It stays in the post's versions.
  function replaceTheirs() {
    if (!theirs || busy) return
    if (!window.confirm(`Save yours over it? ${theirs.published ? 'Readers see it at once. ' : ''}The other one stays in the ${noun}’s versions.`)) return
    seen.current = theirs.updatedAt
    setTheirs(null)
    void run('save', null, 'Saved')
  }

  /// Saves, then does [action] to the saved post and says [done].
  async function run(name: string, action: ((post: EditorPost) => Promise<string | null>) | null, done: string) {
    if (busy) return
    setBusy(name)
    setMessage(null)
    try {
      const post = await persist()
      if (!post) return
      const said = action ? await action(post) : done
      if (said) setMessage({ kind: 'done', text: said })
    } catch (error) {
      setMessage({ kind: 'error', text: reason(error) })
    } finally {
      setBusy(null)
    }
  }

  /// [out]'s value, or null with its refusal shown.
  function check<T>(out: Outcome<T>): T | null {
    if (out.ok) return out.value
    setMessage({ kind: 'error', text: out.error })
    return null
  }

  /// An action's outcome: the post taken, or its refusal shown.
  async function apply(out: Outcome<EditorPost>, done: string): Promise<string | null> {
    const post = check(out)
    if (!post) return null
    accept(post)
    if (!isProject) setNewsletter(await newsletterStatusFn({ data: post.id }))
    return done
  }

  // Not while a kept copy waits for Restore or Discard.
  const save = () => (kept ? undefined : run('save', null, 'Saved'))
  saveKey.current = save

  const publish = () =>
    run('publish', async (post) => (post.published ? apply(await unpublishFn({ data: post.id }), 'Unpublished: back to a draft') : apply(await publishFn({ data: post.id }), isProject ? 'Published' : 'Published and dated now')), '')

  const toggleListed = () =>
    run('list', async (post) => apply(await setListedFn({ data: { id: post.id, unlisted: !post.unlisted } }), post.unlisted ? 'Listed' : 'Unlisted'), '')

  async function remove() {
    if (!saved || busy) return
    if (!window.confirm(`Delete "${saved.title || saved.slug}" for good? This cannot be undone.`)) return
    setBusy('delete')
    setMessage(null)
    try {
      const out = await deleteFn({ data: saved.id })
      if (!out.ok) return setMessage({ kind: 'error', text: out.error })
      leaving.current = true
      clearDraft(draftKey(saved.id))
      window.location.href = list.href
    } catch (error) {
      setMessage({ kind: 'error', text: reason(error) })
    } finally {
      setBusy(null)
    }
  }

  const testSend = () =>
    run(
      'test',
      async (post) => {
        const sent = check(await sendNewsletterFn({ data: { id: post.id, to: testTo } }))
        if (!sent) return null
        setNewsletter(sent.newsletter)
        return sent.failed ? `The test email to ${testTo} failed (see the log)` : `Test email sent to ${testTo}`
      },
      '',
    )

  const send = () =>
    run(
      'send',
      async (post) => {
        const dry = check(await sendNewsletterFn({ data: { id: post.id, dryRun: true } }))
        if (!dry) return null
        if (!window.confirm(`Email "${post.title}" to ${subscribers(dry.recipients)}? A post goes out once.`)) return null
        const sent = check(await sendNewsletterFn({ data: { id: post.id } }))
        if (!sent) return null
        setNewsletter(sent.newsletter)
        return `Sent to ${subscribers(sent.recipients)}${sent.failed ? `; ${sent.failed} failed (see the log)` : ''}`
      },
      '',
    )

  /// Publishes the post's dev pins (dev server only) and pins the versions
  /// that made, in one change undo can take back.
  async function prepare() {
    if (busy || !devPins.length) return
    setBusy('prepare')
    setMessage(null)
    try {
      const out = check(await prepareWidgetsFn({ data: { names: devPins } }))
      if (!out) return
      setWidgets(out.widgets)
      const editor = body.current
      if (editor && cm.current) cm.current.repinDev(editor, out.versions)
      const done = Object.entries(out.versions).map(([name, version]) => `${name}@${version}`)
      const said = done.length ? `Published and pinned ${done.join(', ')}.` : ''
      setMessage(out.failed ? { kind: 'error', text: `${said} ${out.failed}`.trim() } : { kind: 'done', text: said })
    } catch (error) {
      setMessage({ kind: 'error', text: reason(error) })
    } finally {
      setBusy(null)
    }
  }

  // ---------------------------------------------------------------------------
  // The media tray (src/components/editor/mediaTray.tsx), which the Image
  // button opens: a sheet on one pane, a popover by the button on two.

  /// Opens the tray, hanging from [from] on two panes; from a gallery's card
  /// with [adding], what is picked goes in that gallery.
  function openTray(from?: HTMLElement | null, adding?: (items: Picked[]) => void) {
    const anchor = from ?? document.querySelector<HTMLElement>('.editor__upload')
    if (window.matchMedia(ONE_PANE).matches || !anchor) {
      // The keyboard goes away so the sheet is seen whole.
      body.current?.contentDOM.blur()
      return setTray({ at: null, adding })
    }
    const r = anchor.getBoundingClientRect()
    const width = Math.min(560, window.innerWidth - 32)
    const top = r.bottom + 6
    setTray({ at: { top, left: Math.max(16, Math.min(r.right - width, window.innerWidth - width - 16)), width, maxHeight: Math.max(240, window.innerHeight - top - 16) }, adding })
  }

  /// Puts [text] in the body on lines of its own after the cursor's line,
  /// and shows it; the keyboard is not brought up on a phone.
  function insertBlock(text: string) {
    const editor = body.current
    setTray(null)
    if (!editor || !cm.current) return
    cm.current.insertFence(editor, editor.state.selection.main.head, text)
    if (!window.matchMedia('(pointer: coarse)').matches) editor.focus()
  }

  async function largeFromTray(items: { url: string; info: MediaInfo | null }[], index: number) {
    const { itemFor, openLightbox } = await import('#/lib/lightbox')
    openLightbox(
      items.map((i) => itemFor(i.url, i.info)),
      index,
    )
  }

  function replaceWith(files: File[]) {
    const editor = body.current
    const pos = replacing.current
    replacing.current = null
    if (!editor || !cm.current || pos === null || !files[0]) return
    void cm.current.replaceImage(editor, pos, files[0], sendFile, fail)
  }

  async function uploadToImage(files: File[]) {
    const file = files[0]
    if (!file) return
    setUploading((n) => n + 1)
    try {
      set('image', await sendFile(file))
    } catch (error) {
      fail(file, error)
    } finally {
      setUploading((n) => n - 1)
    }
  }

  const imageEvents = (to: (files: File[]) => void, pick = imagesIn) => ({
    onPaste: (e: ClipboardEvent) => {
      const files = pick(e.clipboardData?.files)
      if (!files.length) return
      e.preventDefault()
      to(files)
    },
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return
      const files = pick(e.dataTransfer.files)
      e.preventDefault()
      to(files)
    },
  })

  /// Opens Other Fields from the bar, the keyboard put away first so the
  /// sheet is seen whole.
  function openOther() {
    body.current?.contentDOM.blur()
    setOther(true)
  }

  function toggleTag(tag: string) {
    set('tags', fields.tags.includes(tag) ? fields.tags.filter((t) => t !== tag) : [...fields.tags, tag])
  }

  function addTags(text: string) {
    const tags = text
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      // A tag is lower case, and a category has a capital.
      .map((t) => (isProject ? t[0]!.toUpperCase() + t.slice(1) : t.toLowerCase()))
    if (!tags.length) return
    setOffered((o) => [...new Set([...o, ...tags])])
    setFields((f) => ({ ...f, tags: [...new Set([...f.tags, ...tags])] }))
    setNewTag('')
  }

  const state = !saved ? null : !saved.published ? 'draft' : saved.unlisted ? 'unlisted' : 'published'
  const pill = state && <span className={`admin-state admin-state--${state}`}>{STATE_LABELS[state]}</span>
  const tagsShown = [...new Set([...offered, ...fields.tags])]
  const can = !busy
  const said = [fields.slug, madeLabel(facts), fields.status, fields.tags.join(', '), fields.stage !== '0' && `stage ${fields.stage}`, fields.accent].filter(Boolean).join(' · ')
  const clean = !!saved && !dirty

  const pickImages = (e: React.ChangeEvent<HTMLInputElement>, to: (files: File[]) => void) => {
    const files = mediaIn(e.target.files)
    e.target.value = ''
    to(files)
  }

  const saveButton = (
    <button type="submit" className={`btn editor__save${clean ? ' editor__save--clean' : ''}`} disabled={!can}>
      {clean && busy !== 'save' && <Ico name="check" />}
      {busy === 'save' ? 'Saving…' : !saved ? 'Create' : dirty ? (saved.published ? 'Save' : 'Save Draft') : 'Saved'}
    </button>
  )
  const publishButton = (
    <button type="button" className="btn btn--gray" disabled={!can} onClick={publish}>
      {saved?.published ? 'Unpublish' : 'Publish'}
    </button>
  )
  const listButton = saved && !isProject && (
    <button type="button" className="btn btn--gray" disabled={!can} onClick={toggleListed}>
      {saved.unlisted ? 'List' : 'Unlist'}
    </button>
  )
  const viewLink = saved && (
    <a className="btn btn--gray" href={`/${isProject ? 'projects' : 'blog'}/${saved.slug}`} target="_blank" rel="noopener">
      View
    </a>
  )
  const versionsLink = saved && (
    <a className="btn btn--gray" href={adminLinks.versions(saved.id)} title={VERSIONS_TITLE}>
      Versions
    </a>
  )
  const deleteButton = saved && (
    <button type="button" className="btn btn--danger" disabled={!can} onClick={remove}>
      Delete
    </button>
  )

  return (
    <Site>
      <form
        className={`editor${full ? ' editor--full' : ''}${other ? ' editor--other' : ''}`}
        data-view={view}
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        {/* One pane: the one bar, at the top, holding the way back, the
            post's state and every action; icons where the width is short. */}
        <div className="editor__appbar">
          <div className="editor__appbar-in">
            <a href={list.href} className="editor__icon-btn editor__icon-btn--named editor__appbar-back" title={list.name}>
              <Ico name="back" />
              <span className="editor__tool-label">{list.name}</span>
            </a>
            {pill}
            <div className="editor__tools" inert={!!kept}>
              <button type="button" className="editor__icon-btn editor__icon-btn--named" title={view === 'write' ? 'Preview' : 'Write'} onClick={() => setView(view === 'write' ? 'preview' : 'write')}>
                <Ico name={view === 'write' ? 'eye' : 'pencil'} />
                <span className="editor__tool-label">{view === 'write' ? 'Preview' : 'Write'}</span>
              </button>
              <button type="button" className="editor__icon-btn" title="Insert widget" disabled={!ready} onMouseDown={(e) => e.preventDefault()} onClick={insertWidget}>
                <Ico name="widget" />
                <span className="editor__tool-label">Insert widget</span>
              </button>
              <button type="button" className="editor__icon-btn editor__media-btn" title="Photos and videos" aria-expanded={!!tray} disabled={!ready} onMouseDown={(e) => e.preventDefault()} onClick={() => openTray()}>
                <Ico name="image" />
                <span className="editor__tool-label">Photos and videos</span>
              </button>
              <button type="button" className="editor__icon-btn" title="Other Fields" aria-expanded={other} onClick={openOther}>
                <Ico name="sliders" />
                <span className="editor__tool-label">Other Fields</span>
              </button>
              <button type="button" className="editor__icon-btn editor__icon-btn--named" title={saved?.published ? 'Unpublish' : 'Publish'} disabled={!can} onClick={publish}>
                <Ico name={saved?.published ? 'unpublish' : 'publish'} />
                <span className="editor__tool-label">{saved?.published ? 'Unpublish' : 'Publish'}</span>
              </button>
              <button type="button" className={`btn editor__save editor__bar-save${clean ? ' editor__save--clean' : ''}`} disabled={!can} onClick={save}>
                {busy === 'save' ? 'Saving…' : !saved ? 'Create' : dirty ? 'Save' : 'Saved'}
              </button>
            </div>
          </div>
        </div>

        {/* What scrolls on one pane: everything under the bar. On two panes
            it is not a box of its own. */}
        <div ref={main} className="editor__main">
          <div className="editor__title">
            <div className="editor__title-top">
              <label htmlFor="i-title">Title</label>
              {pill}
              {saved && (
                <a href={adminLinks.versions(saved.id)} className="editor__back" title={VERSIONS_TITLE}>
                  Versions
                </a>
              )}
              <a href={list.href} className="editor__back">
                <Ico name="back" />
                All {noun}s
              </a>
            </div>
            <input id="i-title" name="title" type="text" value={fields.title} placeholder={isProject ? 'What I made' : 'My Blog Post'} autoFocus={!saved} readOnly={!!kept} onChange={(e) => set('title', e.target.value)} />
          </div>

          {kept && (
            <div className="notice notice--info editor__kept" role="status">
              <p>
                This browser kept changes from {keptAt(kept.at)} that were not saved. Restore or discard them to go on writing.
                {isBehind(kept) && ` The ${noun} was saved somewhere else since; saving these shows you both first.`}
              </p>
              <div>
                <button type="button" className="btn btn--sm" onClick={restore}>
                  Restore
                </button>
                <button type="button" className="btn btn--sm btn--gray" onClick={discard}>
                  Discard
                </button>
              </div>
            </div>
          )}

          {theirs && (
            <div className="notice notice--warning editor__kept editor__theirs" role="alert">
              <p>This {noun} was saved somewhere else on {keptAt(Date.parse(theirs.updatedAt))}, after you opened it. Yours is not saved, and nothing of it is lost.</p>
              <div>
                <button type="button" className="btn btn--sm btn--gray" aria-expanded={comparing} onClick={() => setComparing(!comparing)}>
                  {comparing ? 'Hide' : 'Compare'}
                </button>
                <button type="button" className="btn btn--sm" disabled={!can} title="Yours becomes a new draft" onClick={keepBoth}>
                  Keep both
                </button>
                <button type="button" className="btn btn--sm btn--gray" disabled={!can} onClick={useTheirs}>
                  Use the saved one…
                </button>
                <button type="button" className="btn btn--sm btn--gray" disabled={!can} onClick={replaceTheirs}>
                  Save mine over it…
                </button>
              </div>
              {comparing && <Comparison compared={compare(saying(fieldsOf(theirs), isProject), saying(fields, isProject))} removed="In the saved one" added="In yours" />}
            </div>
          )}

          {data.dev && devPins.length > 0 && !kept && (
            <div className="notice notice--info editor__kept editor__prepare" role="status">
              <p>
                This {noun} runs the local {devPins.length === 1 ? 'build' : 'builds'} of {devPins.map((name, i) => [i > 0 && ', ', <code key={name}>{name}@dev</code>])}, which only the dev server has.
                Prepare for publish publishes {devPins.length === 1 ? 'it' : 'each'} and pins the new version.
              </p>
              <div>
                <button type="button" className="btn btn--sm" disabled={!!busy} onClick={prepare}>
                  {busy === 'prepare' ? 'Publishing…' : 'Prepare for publish'}
                </button>
              </div>
            </div>
          )}

          {/* Nothing can be changed while a kept copy waits for Restore or
              Discard, so no change goes unkept. */}
          <details className="editor__other" open={other} inert={!!kept} onToggle={(e) => setOther(e.currentTarget.open)}>
            <summary>
              <Ico name="chevron" />
              <span className="editor__other-name">Other Fields</span>
              <span className="editor__other-said">{said}</span>
            </summary>
            <div className="editor__scrim" onClick={() => setOther(false)} />
            <div className="editor__sheet" role={onePane ? 'dialog' : undefined} aria-label={onePane ? 'Other Fields' : undefined}>
              <div className="editor__sheet-head">
                <span className="editor__grabber" />
                <h2>Other Fields</h2>
                <button type="button" onClick={() => setOther(false)}>
                  Done
                </button>
              </div>
              <div className="editor__fields">
                <div className="form-row f-slug">
                  <label htmlFor="i-slug">Slug</label>
                  <input
                    id="i-slug"
                    name="slug"
                    type="text"
                    value={fields.slug}
                    placeholder="Made from the title when empty"
                    readOnly={!!saved?.published}
                    title={saved?.published ? `A published ${noun} keeps its slug; unpublish it to change it` : undefined}
                    onChange={(e) => set('slug', e.target.value)}
                  />
                  {saved?.published && <small className="editor__hint">Published, so the slug stays; unpublish to change it.</small>}
                </div>
                <div className="form-row f-summary">
                  <label htmlFor="i-summary">Summary</label>
                  <input id="i-summary" name="summary" type="text" value={fields.summary} placeholder="The opening paragraph when empty" onChange={(e) => set('summary', e.target.value)} />
                </div>
                {isProject && <ProjectFields facts={factsOf(fields)} onChange={(facts) => setFields((f) => ({ ...f, ...facts }))} />}
                <div className="form-row f-tags">
                  <label>{isProject ? 'Categories' : 'Tags'}</label>
                  <div className="checkbox-buttons">
                    {tagsShown.map((tag) => (
                      <div key={tag} className="checkbox-buttons__button">
                        <input type="checkbox" id={`tag-${tag}`} name="tags" value={tag} checked={fields.tags.includes(tag)} onChange={() => toggleTag(tag)} />
                        <label htmlFor={`tag-${tag}`}>{tag}</label>
                      </div>
                    ))}
                  </div>
                  <input
                    type="text"
                    className="editor__new-tag"
                    aria-label={isProject ? 'New categories' : 'New tags'}
                    value={newTag}
                    placeholder={`Another ${isProject ? 'category' : 'tag'}, then Enter`}
                    onChange={(e) => (e.target.value.endsWith(',') ? addTags(e.target.value) : setNewTag(e.target.value))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addTags(newTag)
                      }
                    }}
                    onBlur={() => addTags(newTag)}
                  />
                </div>
                <div className="form-row f-image">
                  <label htmlFor="i-image">Featured Image</label>
                  <div className="editor__image-field">
                    {fields.image && <img className="editor__image-thumb" src={thumbnail(fields.image)} alt="" />}
                    <input
                      id="i-image"
                      name="image"
                      type="text"
                      value={fields.image}
                      placeholder="A URL, or paste or drop an image here"
                      onChange={(e) => set('image', e.target.value)}
                      {...imageEvents(uploadToImage)}
                    />
                  </div>
                  {uploading > 0 && <small className="editor__hint">Uploading&hellip;</small>}
                  <FeaturedChoices content={fields.content} image={fields.image} onChange={(image) => set('image', image)} />
                </div>
                <LinksField
                  label={isProject ? 'Writing about it' : 'Projects'}
                  hint={isProject ? 'Posts about it. Readers see the published ones on its page.' : 'What it is about. Each published one is named on the post, and the post on its page.'}
                  all={data.linkable}
                  links={fields.links}
                  onChange={(links) => set('links', links)}
                />
                {!isProject && (
                  <div className="editor__pair">
                    <div className="form-row f-date">
                      <label htmlFor="i-date">Date, UTC</label>
                      <input id="i-date" name="date" type="datetime-local" value={fields.date} onChange={(e) => set('date', e.target.value)} />
                      <small className="editor__hint">{saved?.published ? 'When it was published.' : 'A draft is dated when saved; publishing dates it now.'}</small>
                    </div>
                    <div className="form-row f-stage">
                      <label htmlFor="i-stage">Stage</label>
                      <input id="i-stage" name="stage" type="number" step={1} value={fields.stage} onChange={(e) => set('stage', e.target.value)} />
                      <small className="editor__hint">How far along a draft is; the list puts the furthest first.</small>
                    </div>
                  </div>
                )}
                <AccentField noun={noun} value={fields.accent} palette={palette} onChange={(accent) => set('accent', accent)} />
                {!isProject && (
                  <div className="form-row f-unlisted">
                    <label>Listing</label>
                    <div className="checkbox-buttons">
                      <div className="checkbox-buttons__button">
                        <input type="checkbox" id="i-unlisted" name="unlisted" checked={fields.unlisted} onChange={(e) => set('unlisted', e.target.checked)} />
                        <label htmlFor="i-unlisted">Unlisted</label>
                      </div>
                    </div>
                    <small className="editor__hint">At its address, but left out of lists, feeds and search.</small>
                  </div>
                )}
                {saved && !isProject && (
                  <Newsletter view={newsletter} published={saved.published}>
                    <div className="button-input">
                      <input type="email" aria-label="Test address" placeholder="A subscriber's address" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
                      <button type="button" className="btn" disabled={!can || !saved.published || !testTo.trim()} onClick={testSend}>
                        Test send
                      </button>
                    </div>
                    <button type="button" className="btn" disabled={!can || !newsletter?.canSend} onClick={send}>
                      Send to {subscribers(newsletter?.subscribers ?? 0)}
                    </button>
                  </Newsletter>
                )}
              </div>
              {saved && (
                <div className="editor__sheet-actions">
                  {viewLink}
                  {versionsLink}
                  {listButton}
                  {deleteButton}
                </div>
              )}
            </div>
          </details>

          <div className="editor__panes" inert={!!kept}>
            <section className="editor__pane editor__pane--write">
              <div className="editor__bar">
                <span id="l-content" className="editor__label">
                  Content
                </span>
                <span className="editor__count">
                  {preview.words} words &middot; {preview.readMinutes} min read
                </span>
                <button type="button" className="btn btn--sm btn--gray editor__insert" title="Insert widget" disabled={!ready} onMouseDown={(e) => e.preventDefault()} onClick={insertWidget}>
                  <Ico name="widget" />
                  <span className="editor__btn-label">Insert widget</span>
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--gray editor__upload"
                  title={`The ${noun}'s photos and videos: upload, insert, make a gallery`}
                  aria-expanded={!!tray}
                  disabled={!ready}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => openTray(e.currentTarget)}
                >
                  <Ico name="image" />
                  <span className="editor__btn-label">Photos</span>
                </button>
                <button type="button" className="btn btn--sm btn--gray editor__full" aria-label={full ? 'Exit full screen' : 'Full screen'} title={full ? 'Exit full screen' : 'Full screen'} onClick={() => setFull(!full)}>
                  <Ico name={full ? 'shrink' : 'expand'} />
                  <span className="editor__btn-label">{full ? 'Exit full screen' : 'Full screen'}</span>
                </button>
              </div>
              <div className="editor__body">
                <div ref={host} className="editor__cm" />
                {!ready && <pre className="editor__loading">{fields.content}</pre>}
              </div>
              <input ref={replacer} type="file" accept={ACCEPT_MEDIA} hidden onChange={(e) => pickImages(e, replaceWith)} />

              <div className="editor__foot">
                {message && (
                  <div className={`notice notice--${message.kind === 'error' ? 'danger' : 'info'} editor__message`} role={message.kind === 'error' ? 'alert' : 'status'}>
                    <p>{message.text}</p>
                    <button type="button" className="editor__message-close" aria-label="Close" onClick={() => setMessage(null)}>
                      &times;
                    </button>
                  </div>
                )}
                <div className="editor__actions">
                  <div>
                    {viewLink}
                    {deleteButton}
                  </div>
                  <div>
                    {listButton}
                    {publishButton}
                    {saveButton}
                  </div>
                </div>
              </div>
            </section>

            <section className="editor__pane editor__pane--preview">
              <div className="editor__bar">
                <span className="editor__label">Preview</span>
                <span className="editor__count editor__count--end">Follows the cursor</span>
              </div>
              <div ref={scroller} className="editor__preview" data-palette="" style={palette as CSSProperties}>
                <article ref={article} className="content blog-post" dangerouslySetInnerHTML={{ __html: firstHtml.current }} />
                {!isProject && <Tags tags={fields.tags} />}
              </div>
            </section>
          </div>
        </div>

        {/* Each widget fence's card, drawn into the place CodeMirror keeps
            for it. */}
        {ready &&
          body.current &&
          cm.current &&
          [...cards].map(([dom, card]) =>
            createPortal(
              card.kind === 'gallery' ? (
                <GalleryCard dom={dom} body={card.body} view={body.current!} cm={cm.current!} onAdd={(add, from) => openTray(from, (items) => (setTray(null), add(items)))} />
              ) : (
                <WidgetCard dom={dom} info={card.info} body={card.body} view={body.current!} cm={cm.current!} widgets={widgets} dev={data.dev} />
              ),
              dom,
              String(card.id),
            ),
          )}
        {picker && <WidgetPicker widgets={widgets} dev={data.dev} at={picker.at} onPick={pick} onClose={closePicker} />}
        {tray && cm.current && (
          <MediaTray
            postId={saved?.id ?? null}
            content={fields.content}
            at={tray.at}
            adding={tray.adding}
            held={() => held.current}
            upload={sendFile}
            onInsert={(item) => insertBlock(itemLine(item))}
            onGallery={(items) => insertBlock(galleryFence(items))}
            onFailed={fail}
            onClose={() => setTray(null)}
            onLarge={largeFromTray}
            infoOf={cm.current.mediaInfoOf}
          />
        )}
      </form>
    </Site>
  )
}

/// The post's accent color: the browser's own picker, what the page makes of
/// the color in light and in dark, and the way back to the site's own.
function AccentField({ noun, value, palette, onChange }: { noun: string; value: string; palette?: Palette; onChange: (accent: string) => void }) {
  return (
    <div className="form-row f-accent">
      <label htmlFor="i-accent">Accent color</label>
      <div className="editor__accent">
        <input id="i-accent" name="accent" type="color" value={value || RUST} onChange={(e) => onChange(e.target.value)} />
        {(['light', 'dark'] as const).map((theme) => (
          <span key={theme} className="editor__accent-sample" style={{ ...palette, colorScheme: theme } as CSSProperties}>
            {theme === 'light' ? 'Light' : 'Dark'}
          </span>
        ))}
        {value && (
          <button type="button" className="btn btn--sm btn--gray" onClick={() => onChange('')}>
            Reset
          </button>
        )}
      </div>
      <small className="editor__hint">{value ? `This ${noun}’s page is drawn in it, light and dark.` : 'The site’s own. Choose one to go with the photos.'}</small>
    </div>
  )
}

/// Whether the post can go to the newsletter, and the buttons that send it.
/// A test send can go to one subscriber whenever the post is new enough,
/// even after the real one.
function Newsletter({ view, published, children }: { view: NewsletterView | null; published: boolean; children: ReactNode }) {
  const status = !view
    ? null
    : view.sent
      ? `Sent ${new Date(view.sent.at).toUTCString().replace(/ GMT$/, ' UTC')} to ${subscribers(view.sent.recipients)}.`
      : view.canSend
        ? `Ready to send to ${subscribers(view.subscribers)}.`
        : !published
          ? 'Publish the post to send it.'
          : view.mailOff
            ? view.reason
            : 'Too old to send: only a post published in the last day goes out.'
  return (
    <div className="editor__newsletter">
      <label>Newsletter</label>
      <p className="editor__hint">{status}</p>
      {published && <div className="editor__send">{children}</div>}
    </div>
  )
}
