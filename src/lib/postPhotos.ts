// What a post's photos do once its script runs (BRIEF.md, Peek galleries),
// wherever the post, or the project, is drawn: its page
// (src/components/article.tsx), the editor's preview
// (src/components/editor.tsx) and the app's reader and preview
// (src/lib/appPage.ts). Its galleries come to life
// (src/lib/galleryView.ts, loaded only when it has one), and a tap, a click
// or Enter on a photo opens it large (src/lib/lightbox.ts, loaded at the
// first): a gallery's with the rest of its gallery to go through, one by
// itself alone. Closed, the page is where it was, with the gallery at the
// photo that was being looked at.

/// The photos in [root] that open large, in order: not one that is a link or
/// in something else that is pressed, in a widget, a project's icon beside
/// its title, or a video.
const photosIn = (root: HTMLElement) => [...root.querySelectorAll<HTMLImageElement>('img')].filter((img) => !img.closest('a, button, summary, label, .widget, .thumb'))

/// Brings [article]'s photos to life. Its captions are in place already
/// (src/lib/captions.ts). Returns a function that lets them go.
export function postPhotos(article: HTMLElement): () => void {
  const gone = new AbortController()
  let letGo: (() => void) | null = null
  const gallery = article.querySelector('.gallery') ? import('#/lib/galleryView') : null
  gallery
    ?.then(({ enhanceGalleries }) => {
      if (!gone.signal.aborted) letGo = enhanceGalleries(article)
    })
    // Should its script not load, every photo is drawn, so none of those the
    // stylesheet holds back for it stays hidden.
    .catch(() => article.querySelectorAll('.gallery__item').forEach((item) => item.classList.add('gallery__item--near')))

  const photos = photosIn(article)
  for (const img of photos) {
    img.tabIndex = 0
    img.setAttribute('role', 'button')
    img.setAttribute('aria-label', img.alt ? `Enlarge photo: ${img.alt}` : 'Enlarge photo')
  }
  if (photos.length) article.classList.add('has-large-view')

  const open = async (img: HTMLImageElement, byKey: boolean) => {
    const of = img.closest<HTMLElement>('.gallery')
    const these = of ? photosIn(of) : [img]
    const { itemsFromImages, openLightbox } = await import('#/lib/lightbox')
    if (gone.signal.aborted || !img.isConnected) return
    openLightbox(itemsFromImages(these), these.indexOf(img), {
      returnFocus: false,
      onClose: (index) => {
        const shown = these[index]!
        void gallery?.then(({ revealInGallery }) => revealInGallery(shown))
        // With a ring only for someone finding their way by it.
        shown.focus({ preventScroll: true, focusVisible: byKey } as FocusOptions)
      },
    })
  }

  // Where a mouse was pressed: one dragged from there is not a click.
  let pressed = { x: 0, y: 0 }
  const on = { signal: gone.signal }
  const photoOf = (e: Event) => {
    const img = (e.target as HTMLElement).closest('img')
    return img && photos.includes(img) ? img : null
  }
  article.addEventListener('pointerdown', (e) => (pressed = { x: e.clientX, y: e.clientY }), on)
  article.addEventListener(
    'click',
    (e) => {
      const img = photoOf(e)
      if (!img || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      // One made by a screen reader, not a pointer, is nowhere.
      if (e.detail > 0 && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 10) return
      void open(img, false)
    },
    on,
  )
  article.addEventListener(
    'keydown',
    (e) => {
      const img = photoOf(e)
      if (!img || (e.key !== 'Enter' && e.key !== ' ') || e.metaKey || e.ctrlKey || e.altKey) return
      e.preventDefault()
      void open(img, true)
    },
    on,
  )

  return () => {
    gone.abort()
    letGo?.()
    article.classList.remove('has-large-view')
    for (const img of photos) for (const name of ['tabindex', 'role', 'aria-label']) img.removeAttribute(name)
  }
}
