// What an article's photos do once its script runs, on a post's page and a
// project's: its galleries get their arrows and counter
// (src/lib/galleryView.ts), loaded only when it has one; and a tap or click
// on a photo opens the large view (src/lib/lightbox.ts), loaded at the first.

/// Brings [article]'s photos to life. Returns a function that lets them go.
export function postPhotos(article: HTMLElement): () => void {
  let gone = false
  let undo: (() => void) | null = null
  if (article.querySelector('.gallery')) {
    // Should its script not load, every photo is drawn, so none of those
    // the stylesheet holds back for it stays hidden.
    void import('#/lib/galleryView')
      .then(({ enhanceGalleries }) => {
        if (!gone) undo = enhanceGalleries(article)
      })
      .catch(() => article.querySelectorAll('.gallery__item').forEach((item) => item.classList.add('gallery__item--near')))
  }
  if (!article.querySelector('img')) return () => void (gone = true)
  article.classList.add('has-large-view')
  const onClick = (e: MouseEvent) => {
    const img = (e.target as HTMLElement).closest('img')
    if (!img || img.closest('a, .widget') || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    void import('#/lib/lightbox').then(({ articleImages, itemsFromImages, openLightbox }) => {
      const images = articleImages(article)
      const at = images.indexOf(img)
      if (at >= 0 && !gone) openLightbox(itemsFromImages(images), at)
    })
  }
  article.addEventListener('click', onClick)
  return () => {
    gone = true
    undo?.()
    article.removeEventListener('click', onClick)
    article.classList.remove('has-large-view')
  }
}
