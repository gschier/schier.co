// The large view (BRIEF.md, Gallery, media tray and large view): one photo
// or video at a time over the page, with its caption, stepping through a
// list. One small module with no framework, loaded only when first wanted:
// by a post when a photo is tapped (src/lib/postPhotos.ts), and by the
// editor when a thumbnail is (src/components/editor/codemirror.ts) or the
// media tray asks.
//
// - The items sit side by side in a strip the browser scrolls and snaps, so
//   a swipe is the browser's own; arrow keys and the buttons step too.
// - A tap on the dark around a photo, the close button, Escape or a swipe
//   down closes it. Focus stays inside while it is open and goes back where
//   it was after (unless told not to); the page behind does not scroll.
// - The browser's own pinch zoom is left alone: nothing here stops a
//   gesture of two fingers, and a swipe down while zoomed in does not close.
// - A photo is shown at a size made for the screen (src/lib/media.ts,
//   srcset and sizes), never the original; only the photo shown and those
//   either side of it are loaded.

import { fallbackFormat, isVideoKey, mediaKey, mediaPath, resizable, sizedPath, srcset, variantPath, type MediaInfo } from '#/lib/media'

/// One thing the large view shows.
export type LightboxItem =
  | {
      kind: 'image'
      src: string
      /// WebP and fallback srcsets, when the site keeps the image in sizes.
      webp?: string
      srcset?: string
      width?: number | null
      height?: number | null
      caption?: string
    }
  | {
      kind: 'video'
      src: string
      poster?: string
      width?: number | null
      height?: number | null
      caption?: string
      /// Not playable yet, and why, in words.
      pending?: string
    }

export type LightboxOptions = {
  /// Where focus goes when it closes; by default, where it was.
  returnFocus?: HTMLElement | null | false
  /// Told which item was shown.
  onClose?: (index: number) => void
}

let current: { close: () => void } | null = null

/// Shows [items] from [start] over the page. Returns a function that closes
/// it.
export function openLightbox(items: LightboxItem[], start: number, options: LightboxOptions = {}): () => void {
  current?.close()
  if (!items.length) return () => {}
  let index = Math.max(0, Math.min(start, items.length - 1))
  const was = options.returnFocus === undefined ? (document.activeElement as HTMLElement | null) : options.returnFocus || null

  const root = el('div', 'lightbox')
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-modal', 'true')
  root.setAttribute('aria-label', 'Large view')
  root.tabIndex = -1
  const track = el('div', 'lightbox__track')
  const close = button('lightbox__close', 'Close', CLOSE)
  const prev = button('lightbox__prev', 'Previous', PREV)
  const next = button('lightbox__next', 'Next', NEXT)
  const count = el('div', 'lightbox__count')
  count.setAttribute('aria-live', 'polite')
  if (items.length < 2) {
    prev.hidden = true
    next.hidden = true
    count.hidden = true
  }

  const slides = items.map((item) => {
    const slide = el('div', 'lightbox__slide')
    const figure = el('figure', 'lightbox__figure')
    const frame = el('div', 'lightbox__frame')
    figure.append(frame)
    if (item.caption) figure.append(el('figcaption', 'lightbox__caption', item.caption))
    slide.append(figure)
    track.append(slide)
    return { slide, frame, item, filled: false }
  })

  /// The photo or video of slide [i], made when it is near.
  const fill = (i: number) => {
    const s = slides[i]
    if (!s || s.filled) return
    s.filled = true
    const { item, frame } = s
    if (item.width && item.height) frame.style.setProperty('--ar', String(item.width / item.height))
    if (item.kind === 'video') {
      if (item.pending) {
        frame.append(el('div', 'lightbox__pending', item.pending))
        return
      }
      const video = el('video', 'lightbox__media')
      video.controls = true
      video.playsInline = true
      video.preload = 'metadata'
      if (item.poster) video.poster = item.poster
      video.src = item.src
      if (item.caption) video.setAttribute('aria-label', item.caption)
      frame.append(video)
      return
    }
    const img = el('img', 'lightbox__media')
    img.alt = item.caption ?? ''
    img.decoding = 'async'
    const sizes = sizeFor(item)
    if (item.webp) {
      const picture = el('picture', '')
      const source = el('source', '')
      source.type = 'image/webp'
      source.srcset = item.webp
      source.sizes = sizes
      picture.append(source, img)
      frame.append(picture)
    } else {
      frame.append(img)
    }
    if (item.srcset) {
      img.srcset = item.srcset
      img.sizes = sizes
    }
    img.src = item.src
  }

  /// Whether a button or a key is taking it to [index]: what it passes on the
  /// way is not what is shown, so pressing again goes one further.
  let going = false
  const show = (i: number, smooth: boolean) => {
    index = Math.max(0, Math.min(i, items.length - 1))
    going = smooth
    for (const j of [index, index - 1, index + 1]) fill(j)
    track.scrollTo({ left: index * track.clientWidth, behavior: smooth ? 'smooth' : 'instant' })
    update()
  }

  const update = () => {
    count.textContent = `${index + 1} of ${items.length}`
    prev.disabled = index === 0
    next.disabled = index === items.length - 1
    root.setAttribute('aria-label', items.length > 1 ? `Large view, ${index + 1} of ${items.length}` : 'Large view')
    slides.forEach((s, i) => {
      s.slide.setAttribute('aria-hidden', i === index ? 'false' : 'true')
      // A video swiped away stops.
      if (i !== index) s.frame.querySelector('video')?.pause()
    })
    // A caption with more than fits is scrolled, by keys too.
    const caption = slides[index]?.slide.querySelector<HTMLElement>('.lightbox__caption')
    if (caption && caption.scrollHeight > caption.clientHeight + 1) caption.tabIndex = 0
  }

  // Where the strip has come to rest after a swipe.
  let settle = 0
  track.addEventListener(
    'scroll',
    () => {
      cancelAnimationFrame(settle)
      settle = requestAnimationFrame(() => {
        const at = Math.round(track.scrollLeft / Math.max(1, track.clientWidth))
        if (going) going = at !== index
        else if (at !== index) {
          index = Math.max(0, Math.min(at, items.length - 1))
          for (const j of [index, index - 1, index + 1]) fill(j)
          update()
        }
      })
    },
    { passive: true },
  )

  // A finger or a wheel takes it from there.
  for (const own of ['touchstart', 'wheel'] as const) track.addEventListener(own, () => (going = false), { passive: true })

  prev.addEventListener('click', () => show(index - 1, true))
  next.addEventListener('click', () => show(index + 1, true))
  close.addEventListener('click', () => finish())

  // A tap on the dark around the photo closes; on the photo, its caption or
  // a video's controls, it does not.
  root.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    if (target.closest('.lightbox__media, .lightbox__caption, .lightbox__pending, button')) return
    finish()
  })

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      finish()
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if ((e.target as HTMLElement).closest('video')) return
      e.preventDefault()
      show(index + (e.key === 'ArrowLeft' ? -1 : 1), true)
    } else if (e.key === 'Tab') {
      // Focus goes round the view's own buttons, the video shown and a
      // caption there is more of.
      const stops = [...root.querySelectorAll<HTMLElement>('button:not([hidden]):not(:disabled), .lightbox__slide[aria-hidden="false"] :is(video, .lightbox__caption[tabindex])')]
      if (!stops.length) return
      const at = stops.indexOf(document.activeElement as HTMLElement)
      e.preventDefault()
      stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]!.focus()
    }
  })

  // A swipe down closes, as long as the page is not zoomed in and it is one
  // finger mostly down. Two fingers are the browser's pinch zoom.
  let touch: { x: number; y: number; down: boolean; off: boolean } | null = null
  const figureNow = () => slides[index]?.slide.querySelector<HTMLElement>('.lightbox__figure')
  root.addEventListener(
    'touchstart',
    (e) => {
      const zoomed = (window.visualViewport?.scale ?? 1) > 1.01
      // A caption longer than its room is read by scrolling it.
      const caption = (e.target as HTMLElement).closest('.lightbox__caption')
      const reading = !!caption && caption.scrollHeight > caption.clientHeight + 1
      touch = e.touches.length === 1 && !zoomed && !reading ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, down: false, off: false } : null
    },
    { passive: true },
  )
  root.addEventListener(
    'touchmove',
    (e) => {
      if (!touch || e.touches.length !== 1) {
        touch = null
        const f = figureNow()
        if (f) f.style.transform = ''
        return
      }
      const dx = e.touches[0]!.clientX - touch.x
      const dy = e.touches[0]!.clientY - touch.y
      if (!touch.down && !touch.off) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        if (dy > 0 && dy > Math.abs(dx) * 1.5) touch.down = true
        else touch.off = true
      }
      if (!touch.down) return
      const f = figureNow()
      if (f) f.style.transform = `translateY(${Math.max(0, dy)}px)`
      root.style.setProperty('--fade', String(Math.max(0.3, 1 - dy / 400)))
    },
    { passive: true },
  )
  root.addEventListener('touchend', (e) => {
    if (!touch?.down) {
      touch = null
      return
    }
    const dy = (e.changedTouches[0]?.clientY ?? touch.y) - touch.y
    touch = null
    const f = figureNow()
    if (dy > 90) {
      finish()
      return
    }
    if (f) f.style.transform = ''
    root.style.removeProperty('--fade')
  })

  root.append(track, close, prev, next, count)

  // The page behind stays where it is.
  const html = document.documentElement
  const overflow = html.style.overflow
  html.style.overflow = 'hidden'
  document.body.append(root)
  // Laid out first, so the strip has its width to scroll by.
  show(index, false)
  // Focus moves in, without a ring the tap did not ask for.
  close.focus({ preventScroll: true, focusVisible: false } as FocusOptions)

  const onResize = () => track.scrollTo({ left: index * track.clientWidth, behavior: 'instant' })
  window.addEventListener('resize', onResize)

  let done = false
  function finish() {
    if (done) return
    done = true
    window.removeEventListener('resize', onResize)
    root.querySelectorAll('video').forEach((v) => v.pause())
    root.remove()
    html.style.overflow = overflow
    if (current === handle) current = null
    if (was?.isConnected) was.focus({ preventScroll: true })
    options.onClose?.(index)
  }
  const handle = { close: finish }
  current = handle
  return finish
}

/// The width a photo is shown at, for the browser to choose its file by:
/// the window's width, or less for one held to the window's height.
function sizeFor(item: { width?: number | null; height?: number | null }): string {
  const ar = item.width && item.height ? item.width / item.height : 0
  const width = ar ? Math.min(window.innerWidth, window.innerHeight * ar) : window.innerWidth
  return `${Math.max(1, Math.ceil(width))}px`
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function button(className: string, label: string, path: string) {
  const b = el('button', className)
  b.type = 'button'
  b.setAttribute('aria-label', label)
  b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`
  return b
}

const CLOSE = 'M3.5 3.5l9 9M12.5 3.5l-9 9'
const PREV = 'M10 3 5 8l5 5'
const NEXT = 'M6 3l5 5-5 5'

// ---------------------------------------------------------------------------
// The site's own files, by what is known of them

/// The photo or video at [url] as the large view shows it, from what the
/// site knows of it (src/lib/media.ts): a photo in the sizes made of it,
/// a video with its poster, or one still converting with a line saying so.
export function itemFor(url: string, info: MediaInfo | null | undefined, caption?: string): LightboxItem {
  const key = mediaKey(url)
  const size = { width: info?.width ?? null, height: info?.height ?? null }
  if (key && isVideoKey(key)) {
    if (info && info.status !== 'ready') {
      const pending = info.status === 'failed' ? `The video's conversion failed${info.error ? `: ${info.error}` : ''}` : 'The video is still being converted'
      return { kind: 'video', src: mediaPath(key), caption, pending, ...size }
    }
    const poster = info?.poster && info.width ? sizedPath(info.poster, { width: info.width }, 1280, 'jpg') : undefined
    return { kind: 'video', src: mediaPath(key), poster, caption, ...size }
  }
  const known = info ?? undefined
  if (key && resizable(known)) {
    const fallback = fallbackFormat(known.format)
    return {
      kind: 'image',
      src: sizedPath(key, known, 1280, fallback),
      webp: fallback === 'webp' ? undefined : srcset(key, known.width, 'webp'),
      srcset: srcset(key, known.width, fallback),
      caption,
      ...size,
    }
  }
  const plain = key && /^(images|avatar|other)\//.test(key) && !info
  return { kind: 'image', src: plain ? variantPath(key, 1920, 'webp') : url, caption, ...size }
}

// ---------------------------------------------------------------------------
// A post's photos

/// [images], of a post, as the large view shows them, each with the sizes its
/// <picture> offers. One the site keeps but has drawn plainly (its size not
/// known yet) is shown as its copy 1920 wide, which the site makes no larger
/// than the image and serves as it is when it cannot be made smaller (a GIF,
/// an SVG).
export function itemsFromImages(images: HTMLImageElement[]): LightboxItem[] {
  return images.map((img) => {
    const picture = img.parentElement?.tagName === 'PICTURE' ? img.parentElement : null
    const webp = picture?.querySelector<HTMLSourceElement>('source[type="image/webp"]')?.srcset
    const srcset = img.getAttribute('srcset') || undefined
    const width = Number(img.getAttribute('width')) || img.naturalWidth || null
    const height = Number(img.getAttribute('height')) || img.naturalHeight || null
    const src = img.getAttribute('src') ?? ''
    const key = !srcset && !webp ? mediaKey(src) : null
    return {
      kind: 'image',
      src: key && /^(images|avatar|other)\//.test(key) ? variantPath(key, 1920, 'webp') : img.src,
      webp: webp || undefined,
      srcset,
      width,
      height,
      caption: img.alt || undefined,
    }
  })
}
