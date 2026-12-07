// A post's media tray in the editor (BRIEF.md, Gallery, media tray and large
// view): what the Image button opens, a sheet on one pane and a popover
// under the button on two. Upload at the top takes several files at once
// and leaves them in the tray, each with its progress; below, the post's
// photos and videos (src/server/postMedia.ts) in the order they were
// taken, each marked when the text already shows it. A tap puts one in the
// text at the cursor, as an image on a line of its own; Select picks several
// and puts them in as a gallery (or, opened from a gallery's card, adds them
// to it). A press held on one, or its small button, opens it large. Picked
// ones can be taken out of the tray; their files stay.
//
// A new post has no tray yet: its uploads are held here until its first
// save, which attaches them with whatever its text shows (editor.tsx).

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Ico } from '#/components/editor/icons'
import { detachFn, postTrayFn } from '#/lib/adminFns'
import { bodyKeys, mediaInDoc } from '#/lib/gallery'
import { isVideoFile, isVideoKey, mediaKey, mediaPath, resizable, variantPath, type MediaInfo } from '#/lib/media'
import type { TrayItem } from '#/server/postMedia'

/// A small picture of the file at [url] for a thumbnail: a stored image's
/// copy 320 wide, a video's poster's, anything else as it is; null for a
/// video with no poster yet.
export function thumbOf(url: string, info: MediaInfo | null | undefined): string | null {
  const key = mediaKey(url)
  if (!key) return url
  if (isVideoKey(key)) return info?.status === 'ready' && info.poster ? variantPath(info.poster, 320, 'webp') : null
  if (info && !resizable(info)) return mediaPath(key)
  return variantPath(key, 320, 'webp')
}

/// Uploads a file, saying how far it has got, and gives its /media/ path.
type Uploader = (file: File, signal: AbortSignal, progress: (fraction: number) => void) => Promise<string>

/// What the tray puts in the text: images or videos, with their captions.
export type Picked = { url: string; alt: string }

export type TrayProps = {
  /// The post's id; null for a new one not saved yet.
  postId: string | null
  /// The text as it is now, for what it shows.
  content: string
  /// Where it hangs from on two panes; null for a sheet.
  at: { top: number; left: number; width: number; maxHeight: number } | null
  /// Opened from a gallery's card: what it chose goes there.
  adding?: (items: Picked[]) => void
  /// The uploads a new post holds until its first save, as they are now.
  held: () => string[]
  upload: Uploader
  onInsert: (item: Picked) => void
  onGallery: (items: Picked[]) => void
  onFailed: (file: File, error: unknown) => void
  onClose: () => void
  /// Opens [items] large from [index] (src/lib/lightbox.ts).
  onLarge: (items: { url: string; info: MediaInfo | null }[], index: number) => void
  /// Asks what the site knows of a file, as the body's thumbnails do
  /// (afresh with [fresh]).
  infoOf: (url: string, fresh?: boolean) => Promise<MediaInfo | null>
}

/// Sent on the window when an upload from a tray has landed, so a tray open
/// then (perhaps not the one it started in) shows it.
const TRAY_CHANGED = 'tray-changed'

type Uploading = { id: number; name: string; src: string; video: boolean; fraction: number | null }

let uploadIds = 0

const reason = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Something went wrong')

export function MediaTray(props: TrayProps) {
  const { postId, content, at, adding } = props
  const [items, setItems] = useState<TrayItem[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [selecting, setSelecting] = useState(!!adding)
  const [picked, setPicked] = useState<string[]>([])
  const [uploads, setUploads] = useState<Uploading[]>([])
  const [busy, setBusy] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  // Uploads under way go on when the tray is closed: they land in the
  // post's tray (or a new post's held list) all the same, and a tray open
  // then shows each as it lands (TRAY_CHANGED).
  const controller = useRef(new AbortController())
  // The post's id, text and held uploads as they are now, for uploads that
  // finish later (the post may have been saved for the first time
  // meanwhile).
  const live = useRef(props)
  live.current = props
  // What the text shows: the server's reading for a saved post (as the
  // renderer reads it); for a new one, this text's images.
  const shownHere = useMemo(() => new Set(bodyKeys(content, mediaKey).map(mediaPath)), [content])
  const used = useMemo(() => (postId && items ? new Set(items.filter((i) => i.used).map((i) => i.path)) : shownHere), [postId, items, shownHere])

  /// The tray as the server has it, or for a new post, what its text shows
  /// and what it has uploaded, in the order taken.
  async function load() {
    const { postId, content } = live.current
    try {
      if (postId) {
        const out = await postTrayFn({ data: { id: postId, content } })
        if (!out.ok) return setFailed(out.error)
        setItems(out.value)
        return
      }
      const paths = [...new Set([...mediaInDoc(content).flatMap((m) => (mediaKey(m.url) ? [mediaPath(mediaKey(m.url)!)] : [])), ...live.current.held()])]
      const infos = await Promise.all(paths.map((p) => live.current.infoOf(p, true)))
      const found = paths.map((path, i): TrayItem => {
        const info = infos[i] ?? null
        return {
          key: mediaKey(path)!,
          path,
          kind: isVideoKey(mediaKey(path)!) ? 'video' : 'image',
          width: info?.width ?? null,
          height: info?.height ?? null,
          bytes: null,
          takenAt: info?.takenAt ?? null,
          attachedAt: '',
          used: false,
          info,
        }
      })
      // Those whose time is known in that order, the rest after, as they are.
      const at = (item: TrayItem) => (item.takenAt ? Date.parse(item.takenAt) : Number.POSITIVE_INFINITY)
      setItems(found.map((item, i) => ({ item, i })).sort((a, b) => at(a.item) - at(b.item) || a.i - b.i).map((x) => x.item))
    } catch (error) {
      setFailed(`The post's media could not be loaded: ${reason(error)}`)
    }
  }

  useEffect(() => {
    void load()
    panel.current?.focus({ preventScroll: true })
    const changed = () => void load()
    window.addEventListener(TRAY_CHANGED, changed)
    return () => window.removeEventListener(TRAY_CHANGED, changed)
  }, [])

  // A video still converting is asked about again every five seconds while
  // the tray is open.
  const converting = !!items?.some((i) => i.kind === 'video' && i.info?.status === 'processing')
  useEffect(() => {
    if (!converting) return
    const timer = setTimeout(() => void load(), 5000)
    return () => clearTimeout(timer)
  }, [converting, items])

  // Escape closes, from anywhere in it.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      props.onClose()
    }
  }

  /// Uploads [files] one after another, each shown with its progress, and
  /// keeps them in the tray; nothing goes in the text.
  async function uploadAll(files: File[]) {
    const queued = files.map((file) => ({ file, row: { id: ++uploadIds, name: file.name, src: URL.createObjectURL(file), video: isVideoFile(file), fraction: null } as Uploading }))
    setUploads((u) => [...u, ...queued.map((q) => q.row)])
    for (const { file, row } of queued) {
      try {
        await props.upload(file, controller.current.signal, (fraction) => setUploads((u) => u.map((x) => (x.id === row.id ? { ...x, fraction } : x))))
        // Each joins the tray as it is done, in whichever tray is open (a new
        // post's is held by the editor, which attaches it at the first save).
        window.dispatchEvent(new CustomEvent(TRAY_CHANGED))
      } catch (error) {
        props.onFailed(file, error)
      } finally {
        URL.revokeObjectURL(row.src)
        setUploads((u) => u.filter((x) => x.id !== row.id))
      }
    }
  }

  const toggle = (path: string) => setPicked((p) => (p.includes(path) ? p.filter((x) => x !== path) : [...p, path]))
  const pickedItems = (): Picked[] => picked.map((path) => ({ url: path, alt: '' }))

  function choose(item: TrayItem) {
    if (selecting) return toggle(item.path)
    props.onInsert({ url: item.path, alt: '' })
  }

  async function detach() {
    if (!postId || !picked.length) return
    const n = picked.length
    if (!window.confirm(`Take ${n === 1 ? 'this' : `these ${n}`} out of the post's media? The ${n === 1 ? 'file stays' : 'files stay'} on the site.`)) return
    setBusy(true)
    try {
      const out = await detachFn({ data: { id: postId, content, paths: picked } })
      if (!out.ok) return setFailed(out.error)
      setItems(out.value)
      setPicked([])
    } catch (error) {
      setFailed(reason(error))
    } finally {
      setBusy(false)
    }
  }

  const large = (index: number) => {
    if (!items) return
    props.onLarge(
      items.map((i) => ({ url: i.path, info: i.info })),
      index,
    )
  }

  const shown = items ?? []
  const pickedUsed = picked.some((p) => used.has(p))
  const style = at ? { top: at.top, left: at.left, width: at.width, maxHeight: at.maxHeight } : undefined
  const title = adding ? 'Add to the gallery' : 'Media'

  return (
    <>
      <div className={`tray-scrim${at ? '' : ' tray-scrim--sheet'}`} onMouseDown={props.onClose} />
      <div ref={panel} tabIndex={-1} className={`tray${at ? '' : ' tray--sheet'}`} style={style} role="dialog" aria-label={title} onKeyDown={onKeyDown}>
        <div className="tray__head">
          <span className="editor__grabber" />
          <h2>{title}</h2>
          {!adding && (
            <button type="button" className={`tray__select${selecting ? ' is-on' : ''}`} aria-pressed={selecting} onClick={() => (setSelecting(!selecting), setPicked([]))}>
              {selecting ? 'Cancel' : 'Select'}
            </button>
          )}
          <button type="button" className="tray__done" onClick={props.onClose}>
            {adding ? 'Cancel' : 'Done'}
          </button>
        </div>

        <div className="tray__bar">
          <label className="btn btn--sm tray__upload">
            <Ico name="upload" />
            Upload
            <input
              type="file"
              accept="image/*,video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm"
              multiple
              aria-label="Upload photos or videos to the post's media"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])].filter((f) => f.type.startsWith('image/') || isVideoFile(f))
                e.target.value = ''
                if (files.length) void uploadAll(files)
              }}
            />
          </label>
          <span className="tray__hint">
            {selecting
              ? adding
                ? 'Pick what goes in the gallery, in order.'
                : 'Pick several for a gallery, in order.'
              : postId
                ? 'Tap one to put it at the cursor.'
                : 'Tap one to put it at the cursor. Save the post to keep uploads with it.'}
          </span>
        </div>

        {failed && (
          <p className="tray__failed" role="alert">
            {failed}
          </p>
        )}

        <div className="tray__grid" role="listbox" aria-label="The post's media" aria-multiselectable={selecting}>
          {uploads.map((u) => (
            <div key={`up-${u.id}`} className="tray__item tray__item--uploading" aria-label={`Uploading ${u.name}`}>
              {u.video ? <video src={u.src} muted playsInline preload="metadata" /> : <img src={u.src} alt="" />}
              <span className="tray__progress" data-known={u.fraction === null ? undefined : 'yes'} style={{ ['--done' as string]: `${Math.round((u.fraction ?? 0) * 100)}%` }} />
            </div>
          ))}
          {shown.map((item, i) => (
            <TrayTile
              key={item.path}
              item={item}
              used={used.has(item.path)}
              order={selecting ? picked.indexOf(item.path) : -1}
              onChoose={() => choose(item)}
              onLarge={() => large(i)}
            />
          ))}
          {items && !shown.length && !uploads.length && <p className="tray__none">Nothing here yet. Upload photos and videos to keep them with this post.</p>}
          {!items && !failed && <p className="tray__none">Loading&hellip;</p>}
        </div>

        {selecting && (
          <div className="tray__foot">
            {adding ? (
              <button type="button" className="btn btn--sm" disabled={!picked.length} onClick={() => adding(pickedItems())}>
                Add {picked.length || ''}
              </button>
            ) : (
              <>
                {postId && (
                  <button
                    type="button"
                    className="btn btn--sm btn--gray"
                    disabled={!picked.length || pickedUsed || busy}
                    title={pickedUsed ? 'The post shows some of these; take them out of the text first' : 'Take them out of the post\'s media; the files stay on the site'}
                    onClick={detach}
                  >
                    Remove
                  </button>
                )}
                <button type="button" className="btn btn--sm" disabled={!picked.length} onClick={() => props.onGallery(pickedItems())}>
                  Insert gallery {picked.length ? `(${picked.length})` : ''}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </>
  )
}

/// How long a press is held to open the large view.
const HOLD_MS = 450

function TrayTile({ item, used, order, onChoose, onLarge }: { item: TrayItem; used: boolean; order: number; onChoose: () => void; onLarge: () => void }) {
  const thumb = thumbOf(item.path, item.info)
  const held = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null)
  const video = item.kind === 'video'
  const pending = video && item.info?.status !== 'ready'
  const label = [video ? 'Video' : 'Photo', item.takenAt ? `taken ${new Date(item.takenAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : '', used ? 'in the post' : ''].filter(Boolean).join(', ')

  const press = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') return
    const timer = window.setTimeout(() => {
      if (held.current) held.current.fired = true
      onLarge()
    }, HOLD_MS)
    held.current = { timer, x: e.clientX, y: e.clientY, fired: false }
  }
  const moved = (e: React.PointerEvent) => {
    const h = held.current
    if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 10) {
      clearTimeout(h.timer)
      held.current = null
    }
  }
  const release = () => {
    if (held.current) clearTimeout(held.current.timer)
  }

  return (
    <div className={`tray__item${order >= 0 ? ' is-picked' : ''}`}>
      <button
        type="button"
        role="option"
        aria-selected={order >= 0}
        className="tray__pick"
        aria-label={label}
        title={label}
        onPointerDown={press}
        onPointerMove={moved}
        onPointerUp={release}
        onPointerCancel={release}
        onContextMenu={(e) => e.preventDefault()}
        onClick={() => {
          // A press held long enough opened it large instead.
          if (held.current?.fired) return void (held.current = null)
          held.current = null
          onChoose()
        }}
      >
        {thumb ? <img src={thumb} alt="" loading="lazy" draggable={false} /> : <span className="tray__pending">{pending ? (item.info?.status === 'failed' ? 'Failed' : 'Processing…') : 'Video'}</span>}
        {video && thumb && <span className="cm-image__play" />}
        {used && (
          <span className="tray__used" aria-hidden="true">
            <Ico name="check" />
          </span>
        )}
        {order >= 0 && <span className="tray__order">{order + 1}</span>}
      </button>
      <button type="button" className="tray__large" aria-label="Open large" title="Open large" onClick={onLarge}>
        <Ico name="large" />
      </button>
    </div>
  )
}
