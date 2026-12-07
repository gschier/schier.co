/// What the Go post partial's script did to a post, for the post page and
/// the editor's preview: an image's alt text as a caption below it, in a
/// figure put at the end of the image's parent. A responsive image's
/// <picture> moves with it, so its sources still choose its file, and a
/// video's caption (data-caption, src/server/markdown.ts) is drawn the same
/// way. A video's processing line moves along too, so images uploaded on
/// lines of one paragraph keep their order. One already in a figure is left
/// alone, and so is one in a gallery, which has its captions already.
export function captions(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>('img, video[data-caption], .video-pending').forEach((media) => {
    if (media.closest('.gallery')) return
    if (media.classList.contains('video-pending')) {
      media.parentNode?.appendChild(media)
      return
    }
    const text = media instanceof HTMLImageElement ? media.alt : (media.dataset.caption ?? '')
    if (!text) return
    const target = media.parentElement?.tagName === 'PICTURE' ? media.parentElement : media
    if (!target.parentNode || target.parentElement?.tagName === 'FIGURE') return
    const figure = document.createElement('figure')
    const caption = document.createElement('figcaption')
    caption.innerHTML = text
    target.parentNode.appendChild(figure)
    figure.appendChild(target)
    figure.appendChild(caption)
  })
}
