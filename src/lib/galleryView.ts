// A post's galleries, once its script runs (BRIEF.md, Gallery, media tray
// and large view). src/server/markdown.ts draws each as a strip the browser
// swipes and snaps by itself; this adds what needs a script, in the room the
// page already keeps for it, so nothing moves:
// - the arrows under the frame, for a mouse, and the arrow keys when the
//   strip has focus;
// - "3 of 12" between them, following the swipe;
// - a video swiped away stops playing;
// - once the gallery is in view, the photo shown and those either side of
//   it are marked near and start loading, so a swipe or an arrow usually
//   lands on a photo already there. The stylesheet holds back every photo
//   past the first until it is near, so only those load: a reader who never
//   reaches the gallery fetches at most its first, one who never swipes its
//   first and second. Without script the stylesheet holds nothing back and
//   every photo is the browser's own lazy loading, as before.
// The post page imports this only when the post has a gallery.

/// Brings every gallery in [root] to life, once each. Returns a function
/// that lets them go.
export function enhanceGalleries(root: HTMLElement): () => void {
  const undo = [...root.querySelectorAll<HTMLElement>('.gallery')].filter((g) => !g.classList.contains('gallery--live')).map(enhance)
  return () => undo.forEach((u) => u())
}

function enhance(gallery: HTMLElement): () => void {
  const track = gallery.querySelector<HTMLElement>('.gallery__track')
  const items = [...gallery.querySelectorAll<HTMLElement>('.gallery__item')]
  const prev = gallery.querySelector<HTMLButtonElement>('.gallery__prev')
  const next = gallery.querySelector<HTMLButtonElement>('.gallery__next')
  const count = gallery.querySelector<HTMLElement>('.gallery__count')
  if (!track || !items.length) return () => {}
  gallery.classList.add('gallery--live')
  let index = 0
  let inView = false

  /// The photo shown and those either side of it, drawn and asked for now
  /// rather than when the browser's lazy loading reaches them. Each <img>
  /// is told to load as it is, so the browser picks its file from the
  /// srcset as ever.
  /// The one shown is always drawn, left to the browser's lazy loading
  /// until the gallery is in view.
  const warm = () => {
    items[index]?.classList.add('gallery__item--near')
    if (!inView) return
    for (const i of [index, index + 1, index - 1]) {
      const item = items[i]
      if (!item) continue
      item.classList.add('gallery__item--near')
      const img = item.querySelector('img')
      if (img && img.loading === 'lazy') img.loading = 'eager'
    }
  }

  const at = () => Math.max(0, Math.min(items.length - 1, Math.round(track.scrollLeft / Math.max(1, track.clientWidth))))
  const update = () => {
    index = at()
    if (count) count.textContent = `${index + 1} of ${items.length}`
    if (prev) prev.disabled = index === 0
    if (next) next.disabled = index === items.length - 1
    warm()
  }
  const go = (i: number) => {
    const to = Math.max(0, Math.min(items.length - 1, i))
    track.scrollTo({ left: to * track.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }

  let frame = 0
  const onScroll = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(update)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    if ((e.target as HTMLElement).closest('video')) return
    e.preventDefault()
    go(index + (e.key === 'ArrowLeft' ? -1 : 1))
  }
  const onPrev = () => go(index - 1)
  const onNext = () => go(index + 1)
  track.addEventListener('scroll', onScroll, { passive: true })
  track.addEventListener('keydown', onKey)
  prev?.addEventListener('click', onPrev)
  next?.addEventListener('click', onNext)
  if (prev) prev.tabIndex = 0
  if (next) next.tabIndex = 0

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
  update()

  return () => {
    seen.disconnect()
    shown.disconnect()
    track.removeEventListener('scroll', onScroll)
    track.removeEventListener('keydown', onKey)
    prev?.removeEventListener('click', onPrev)
    next?.removeEventListener('click', onNext)
    gallery.classList.remove('gallery--live')
  }
}
