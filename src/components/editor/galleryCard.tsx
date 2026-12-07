// A ```gallery fence in the editor's body, drawn as a card (BRIEF.md,
// Gallery, media tray and large view), in the manner of the widget card: a
// React portal into the block CodeMirror keeps for the fence
// (codemirror.ts, CardWidget), one fixed height so scrolling never moves
// the text. The fence stays the document: every change here is one
// transaction on its text, so undo (Cmd-Z, here too) takes it back.
//
// A strip of the gallery's thumbnails, the chosen one outlined; under it the
// chosen one's caption to edit, moving it earlier or later (a mouse can drag
// a thumbnail instead), opening it large and taking it out of the gallery
// (it stays in the post's tray). Add puts more in from the tray; source
// shows the fence as text.

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { EditorView } from '@codemirror/view'
import { Ico } from '#/components/editor/icons'
import { thumbOf } from '#/components/editor/mediaTray'
import { addItems, moveItem, parseGallery, removeItem, setCaption } from '#/lib/gallery'
import { isVideoKey, MEDIA_CHANGED, mediaKey, type MediaInfo } from '#/lib/media'

type Body = typeof import('#/components/editor/codemirror')

export type GalleryCardProps = {
  dom: HTMLElement
  body: string
  view: EditorView
  cm: Body
  /// Opens the tray, by [from], to add to this gallery; it calls [add] with
  /// what was chosen.
  onAdd: (add: (items: { url: string; alt: string }[]) => void, from: HTMLElement) => void
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export function GalleryCard({ dom, body, view, cm, onAdd }: GalleryCardProps) {
  const { items, problems } = parseGallery(body)
  const [chosen, setChosen] = useState(0)
  const [infos, setInfos] = useState<Record<string, MediaInfo | null>>({})
  const [draft, setDraft] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ from: number; over: number } | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const at = Math.min(chosen, Math.max(0, items.length - 1))
  const item = items[at]

  // What the site knows of each, for its thumbnail; a video still
  // converting is asked about again every five seconds, and when it is done
  // the preview is drawn again, as an image line's thumbnail does.
  const urls = items.map((i) => i.url).join('\n')
  useEffect(() => {
    let gone = false
    const timers: number[] = []
    const ask = (url: string, fresh: boolean, was?: string) =>
      void cm.mediaInfoOf(url, fresh).then((found) => {
        if (gone) return
        setInfos((all) => ({ ...all, [url]: found }))
        if (was === 'processing' && found?.status !== 'processing') view.dom.dispatchEvent(new CustomEvent(MEDIA_CHANGED, { bubbles: true }))
        if (found?.status === 'processing') timers.push(window.setTimeout(() => ask(url, true, 'processing'), 5000))
      })
    for (const url of new Set(urls.split('\n'))) {
      if (url && mediaKey(url)) ask(url, false)
    }
    return () => {
      gone = true
      timers.forEach(clearTimeout)
    }
  }, [urls])

  // The chosen thumbnail stays in view in the strip, which alone scrolls:
  // never the body.
  useEffect(() => {
    const box = strip.current
    const thumb = box?.querySelectorAll<HTMLElement>('.gcard__thumb')[at]
    if (!box || !thumb) return
    const left = thumb.getBoundingClientRect().left - box.getBoundingClientRect().left + box.scrollLeft
    if (left < box.scrollLeft) box.scrollLeft = left
    else if (left + thumb.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = left + thumb.offsetWidth - box.clientWidth
  }, [at])

  const fence = () => cm.galleryOf(view, dom)
  const write = (next: (body: string) => string) => {
    const f = fence()
    if (f) cm.setFenceBody(view, f, next(f.body))
  }
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return
    write((b) => moveItem(b, from, to))
    setChosen(to)
  }
  const remove = () => {
    write((b) => removeItem(b, at))
    setChosen(Math.max(0, at - 1))
  }
  const caption = (alt: string) => {
    setDraft(alt)
    write((b) => setCaption(b, at, alt))
  }
  const large = (index: number) => {
    const f = fence()
    const it = items[index]
    if (!f || !it) return
    // The item's line in the document.
    const lines = view.state.doc.lineAt(f.from).number + 1 + it.line
    cm.openLarge(view, view.state.doc.line(Math.min(lines, view.state.doc.lines)).from)
  }
  const source = () => {
    const f = fence()
    if (f) cm.showSource(view, f)
  }
  const add = (from: HTMLElement) =>
    onAdd((added) => {
      write((b) => addItems(b, added))
      setChosen(items.length)
    }, from)

  // Undo and redo are the body's, inside the card too.
  const onKeyDown = (e: KeyboardEvent) => {
    const mod = isMac() ? e.metaKey : e.ctrlKey
    const key = e.key.toLowerCase()
    if (mod && !e.altKey && (key === 'z' || key === 'y')) {
      e.preventDefault()
      e.stopPropagation()
      setDraft(null)
      if (key === 'y' || e.shiftKey) cm.redoBody(view)
      else cm.undoBody(view)
    }
  }

  // A mouse drags a thumbnail to another place; a touch scrolls the strip,
  // and the buttons under it move the chosen one.
  const dragged = useRef(false)
  const onPointerDown = (index: number) => (e: ReactPointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    // Not a text selection, nor the editor's focus.
    e.preventDefault()
    const startX = e.clientX
    let to: number | null = null
    dragged.current = false
    const onMove = (m: PointerEvent) => {
      if (to === null && Math.abs(m.clientX - startX) < 5) return
      const thumbs = [...(strip.current?.querySelectorAll<HTMLElement>('.gcard__thumb') ?? [])]
      // The place it would take: before the first thumbnail whose middle is
      // right of the pointer.
      const before = thumbs.findIndex((t) => {
        const r = t.getBoundingClientRect()
        return m.clientX < r.left + r.width / 2
      })
      const place = before < 0 ? thumbs.length : before
      to = place > index ? place - 1 : place
      dragged.current = true
      setDrag({ from: index, over: to })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setDrag(null)
      if (to !== null && to !== index) move(index, to)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const n = items.length
  const videos = items.filter((i) => isVideoKey(mediaKey(i.url) ?? '')).length
  const said = n === 0 ? 'empty' : `${n} ${videos === n ? (n === 1 ? 'video' : 'videos') : videos ? 'photos and videos' : n === 1 ? 'photo' : 'photos'}`

  return (
    <div className="gcard" onKeyDown={onKeyDown} data-gallery-card={n}>
      <div className="gcard__head">
        <span className="gcard__icon" aria-hidden="true">
          <Ico name="gallery" />
        </span>
        <span className="gcard__kind">
          Gallery <span className="gcard__said">{said}</span>
        </span>
        {problems.length > 0 && (
          <span className="gcard__problem" title={problems.map((p) => `Line ${p.line + 1} ${p.reason}: ${p.text.trim()}`).join('\n')}>
            <Ico name="alert" />
            {problems.length === 1 ? '1 line left out' : `${problems.length} lines left out`}
          </span>
        )}
        <span className="gcard__acts">
          <button type="button" className="btn btn--xs btn--gray" onClick={(e) => add(e.currentTarget)}>
            <Ico name="plus" />
            Add
          </button>
          <button type="button" className="wcard__link" onClick={source}>
            source
          </button>
        </span>
      </div>

      <div ref={strip} className="gcard__strip" role="listbox" aria-label="The gallery's photos" aria-orientation="horizontal">
        {items.map((it, i) => {
          const thumb = thumbOf(it.url, infos[it.url])
          const video = isVideoKey(mediaKey(it.url) ?? '')
          const marked = drag && drag.from !== drag.over && i === drag.over
          return (
            <button
              key={`${i}:${it.url}`}
              type="button"
              role="option"
              aria-selected={i === at}
              aria-label={it.alt || `Item ${i + 1}`}
              className={`gcard__thumb${i === at ? ' is-on' : ''}${drag?.from === i ? ' is-dragged' : ''}${marked ? (drag!.over > drag!.from ? ' is-after' : ' is-before') : ''}`}
              onPointerDown={onPointerDown(i)}
              onClick={() => {
                // A drag that ended here is not a choice.
                if (dragged.current) return void (dragged.current = false)
                setChosen(i)
                setDraft(null)
              }}
              onDoubleClick={() => large(i)}
            >
              {thumb ? <img src={thumb} alt="" draggable={false} loading="lazy" /> : <span className="gcard__none">{video ? 'Video' : 'Image'}</span>}
              {video && <span className="cm-image__play" />}
            </button>
          )
        })}
        {n === 0 && <p className="gcard__empty">No photos in this gallery. Add some from the post's media.</p>}
      </div>

      <div className="gcard__edit" hidden={!item}>
        {item && (
          <>
            <input
              type="text"
              className="gcard__caption"
              aria-label={`Caption of item ${at + 1}`}
              placeholder="Caption"
              value={draft ?? item.alt}
              onChange={(e) => caption(e.target.value)}
              onBlur={() => setDraft(null)}
              onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
            />
            <span className="gcard__tools">
              <button type="button" className="gcard__tool" title="Move earlier" aria-label="Move earlier" disabled={at === 0} onClick={() => move(at, at - 1)}>
                <Ico name="back" />
              </button>
              <button type="button" className="gcard__tool" title="Move later" aria-label="Move later" disabled={at === n - 1} onClick={() => move(at, at + 1)}>
                <Ico name="forward" />
              </button>
              <button type="button" className="gcard__tool" title="Open large" aria-label="Open large" onClick={() => large(at)}>
                <Ico name="large" />
              </button>
              <button type="button" className="gcard__tool" title="Take out of the gallery (it stays in the post's media)" aria-label="Take out of the gallery" onClick={remove}>
                <Ico name="close" />
              </button>
            </span>
          </>
        )}
      </div>
    </div>
  )
}
