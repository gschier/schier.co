// A post's galleries, once its script runs (BRIEF.md, Peek galleries).
// src/server/markdown.ts draws each as a strip the browser swipes and snaps
// by itself, a slice of the next photo showing; this adds what needs a
// script, in the room the page already has, so nothing moves:
// - an arrow at either end, over the photos, for a mouse, and for anyone who
//   does not swipe; and the arrow keys when the strip has focus;
// - a video swiped away stops playing;
// - once the gallery is in view, the photos in sight and those either side of
//   the one shown are marked near and start loading, so a swipe or an arrow
//   usually lands on a photo already there. The stylesheet holds back every
//   photo past the first until it is near, so only those load: a reader who
//   never reaches the gallery fetches at most its first, one who never swipes
//   its first and second. Without script the stylesheet holds nothing back
//   and every photo is the browser's own lazy loading, as before;
// - the shape of a photo whose size the page did not say (one hosted
//   elsewhere, or only on the phone that is previewing it), once it is known.
// Loaded only for a post with a gallery (src/lib/postPhotos.ts).

import { stripShape } from '#/lib/gallery'

/// Brings every gallery in [root] to life, once each. Returns a function
/// that lets them go.
export function enhanceGalleries(root: HTMLElement): () => void {
  const undo = [...root.querySelectorAll<HTMLElement>('.gallery')].filter((g) => !g.classList.contains('gallery--live')).map(enhance)
  return () => undo.forEach((u) => u())
}

/// Moves the gallery [media] is in to it at once, as when the large view
/// closes on it. Nothing for a photo by itself.
export function revealInGallery(media: Element) {
  const item = media.closest<HTMLElement>('.gallery__item')
  const track = item?.closest<HTMLElement>('.gallery__track')
  if (!item || !track) return
  item.classList.add('gallery__item--near')
  track.scrollTo({ left: leftOf(track, item), behavior: 'instant' })
}

/// How far [track] is scrolled with [item] shown: at its start, or as near
/// as the end of the strip lets it be.
function leftOf(track: HTMLElement, item: HTMLElement): number {
  const from = track.getBoundingClientRect().left + parseFloat(getComputedStyle(track).paddingLeft)
  const left = item.getBoundingClientRect().left - from + track.scrollLeft
  return Math.max(0, Math.min(left, track.scrollWidth - track.clientWidth))
}

/// Gives each item its shape where the page did not, and the strip the shape
/// of them all. Says whether anything was still missing.
function shape(gallery: HTMLElement, items: HTMLElement[]): boolean {
  const unknown = items.filter((item) => !item.style.getPropertyValue('--ar'))
  for (const item of unknown) {
    const media = item.querySelector<HTMLImageElement | HTMLVideoElement>('img, video')
    const natural = media instanceof HTMLImageElement ? [media.naturalWidth, media.naturalHeight] : media instanceof HTMLVideoElement ? [media.videoWidth, media.videoHeight] : []
    const width = Number(media?.getAttribute('width')) || natural[0]
    const height = Number(media?.getAttribute('height')) || natural[1]
    if (width && height) item.style.setProperty('--ar', (width / height).toFixed(4))
  }
  if (!unknown.length) return false
  const { tall, wide } = stripShape(items.flatMap((item) => parseFloat(item.style.getPropertyValue('--ar')) || []))
  gallery.style.setProperty('--gallery-ar', tall.toFixed(4))
  gallery.style.setProperty('--gallery-wide', wide.toFixed(4))
  return true
}

function enhance(gallery: HTMLElement): () => void {
  const track = gallery.querySelector<HTMLElement>('.gallery__track')
  const items = [...gallery.querySelectorAll<HTMLElement>('.gallery__item')]
  if (!track || !items.length) return () => {}
  gallery.classList.add('gallery--live')
  const gone = new AbortController()
  const on = { signal: gone.signal }
  let index = 0
  let inView = false
  /// Where an arrow or a key is taking it, until it is there, so pressing
  /// again goes one further.
  let aim: number | null = null

  const arrow = (name: 'prev' | 'next', label: string) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `gallery__${name}`
    button.setAttribute('aria-label', label)
    return button
  }
  const prev = arrow('prev', 'Previous')
  const next = arrow('next', 'Next')
  // Which is shown, said when an arrow or a key has changed it.
  const said = document.createElement('span')
  said.className = 'gallery__said'
  said.setAttribute('aria-live', 'polite')
  if (items.length > 1) gallery.append(prev, next, said)

  /// The photos in sight and those either side of the one shown, drawn and
  /// asked for now rather than when the browser's lazy loading reaches them.
  /// Each <img> is told to load as it is, so the browser picks its file from
  /// the srcset as ever. The one shown is always drawn, left to the browser's
  /// lazy loading until the gallery is in view.
  const warm = () => {
    items[index]?.classList.add('gallery__item--near')
    if (!inView) return
    const { left, right } = track.getBoundingClientRect()
    items.forEach((item, i) => {
      const box = item.getBoundingClientRect()
      if (Math.abs(i - index) > 1 && (box.right <= left || box.left >= right)) return
      item.classList.add('gallery__item--near')
      const img = item.querySelector('img')
      if (img && img.loading === 'lazy') img.loading = 'eager'
    })
  }

  const at = () => {
    const far = items.map((item) => Math.abs(leftOf(track, item) - track.scrollLeft))
    return far.indexOf(Math.min(...far))
  }
  const update = () => {
    index = at()
    const now = aim ?? index
    const focused = document.activeElement
    prev.disabled = now === 0
    next.disabled = now === items.length - 1
    // An arrow with nowhere left to go gives the focus to the other.
    if (focused === prev && prev.disabled) next.focus({ preventScroll: true })
    if (focused === next && next.disabled) prev.focus({ preventScroll: true })
    warm()
  }
  const go = (i: number) => {
    aim = Math.max(0, Math.min(items.length - 1, i))
    said.textContent = `${aim + 1} of ${items.length}`
    track.scrollTo({ left: leftOf(track, items[aim]!), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    rest()
    update()
  }

  // Come to rest when nothing has scrolled it for a moment.
  let resting = 0
  const rest = () => {
    clearTimeout(resting)
    resting = window.setTimeout(() => {
      aim = null
      update()
    }, 200)
  }
  let frame = 0
  const onScroll = () => {
    rest()
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(update)
  }
  const onKey = (e: KeyboardEvent) => {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    if ((e.target as HTMLElement).closest('video')) return
    e.preventDefault()
    go((aim ?? index) + (e.key === 'ArrowLeft' ? -1 : 1))
    // A photo that had the focus gives it to the one shown now.
    const photo = items[aim ?? index]?.querySelector<HTMLElement>('img[tabindex]')
    if (photo && (e.target as HTMLElement).matches('img')) photo.focus({ preventScroll: true })
  }
  track.addEventListener('scroll', onScroll, { ...on, passive: true })
  // A finger or a wheel takes it from wherever an arrow was going.
  for (const own of ['touchstart', 'wheel'] as const) track.addEventListener(own, () => (aim = null), { ...on, passive: true })
  track.addEventListener('keydown', onKey, on)
  prev.addEventListener('click', () => go((aim ?? index) - 1), on)
  next.addEventListener('click', () => go((aim ?? index) + 1), on)

  // A video less than half in view stops; a muted looping clip starts again
  // when it is back.
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const video = entry.target.querySelector('video')
        if (!video) continue
        if (entry.intersectionRatio < 0.5) video.pause()
        else if (video.loop && video.muted && video.autoplay && video.paused) void video.play().catch(() => {})
      }
    },
    { root: track, threshold: [0, 0.5, 1] },
  )
  items.forEach((item) => item.querySelector('video') && seen.observe(item))

  // The gallery on screen: its neighbours start loading.
  const shown = new IntersectionObserver((entries) => {
    inView = entries.some((e) => e.isIntersecting)
    warm()
  })
  shown.observe(track)

  // The window turned or made another size: the same photo is shown.
  const stay = () => track.scrollTo({ left: leftOf(track, items[aim ?? index]!), behavior: 'instant' })
  let width = track.clientWidth
  const sized = new ResizeObserver(() => {
    if (track.clientWidth === width) return
    width = track.clientWidth
    stay()
  })
  sized.observe(track)

  if (shape(gallery, items)) {
    for (const item of items) {
      if (item.style.getPropertyValue('--ar')) continue
      const learned = () => {
        shape(gallery, items)
        stay()
      }
      item.querySelector('img')?.addEventListener('load', learned, on)
      item.querySelector('video')?.addEventListener('loadedmetadata', learned, on)
    }
  }
  update()

  return () => {
    gone.abort()
    seen.disconnect()
    shown.disconnect()
    sized.disconnect()
    clearTimeout(resting)
    cancelAnimationFrame(frame)
    for (const added of [prev, next, said]) added.remove()
    gallery.classList.remove('gallery--live')
  }
}
