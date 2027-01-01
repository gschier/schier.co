// What the app's reader and preview run over a post the site has rendered,
// so its photos are seen there as on its page: the captions, galleries and
// large view are the page's own code. scripts/app-page.mjs makes one file of
// it, kept with the app (native/SchierKit, PreviewPage), and
// test/native.test.ts says when that file is behind.
//
// A draft's photos and videos that are only on the device are in the post
// under addresses only this page's app answers. What the site would have said
// of each, its size and whether it is a video, the app says here instead.

import { captions } from '#/lib/captions'
import { postPhotos } from '#/lib/postPhotos'

/// What the app knows of a file on the device, by the address it is given.
type Local = { width: number; height: number; video: boolean; missing: boolean }

declare global {
  interface Window {
    webkit?: { messageHandlers: { page?: { postMessage(message: unknown): void } } }
  }
}

const article = document.querySelector<HTMLElement>('article')!
const files = JSON.parse(document.getElementById('local-files')?.textContent ?? '{}') as Record<string, Local>

/// A line where a file that is gone would be, as large as it would be, so
/// the rest of the post is as it was.
function gone(media: HTMLElement, { width, height, video }: Local) {
  const line = document.createElement('div')
  line.className = 'missing-file'
  line.textContent = `This ${video ? 'video' : 'photo'} is no longer on this device.`
  const shape = String(width && height ? width / height : 4 / 3)
  line.style.aspectRatio = shape
  media.closest<HTMLElement>('.gallery__item')?.style.setProperty('--ar', shape)
  media.replaceWith(line)
}

const local = [...article.querySelectorAll('img')].flatMap((img, i) => {
  const file = files[img.getAttribute('src') ?? '']
  if (!file) return []
  let media: HTMLImageElement | HTMLVideoElement = img
  if (file.video) {
    // Written as an image, as any video is; the page draws it as a player,
    // or as a clip that loops.
    media = document.createElement('video')
    media.playsInline = true
    if (img.title === 'loop') media.autoplay = media.muted = media.loop = true
    else media.controls = true
    if (img.alt) {
      media.dataset.caption = img.alt
      media.setAttribute('aria-label', img.alt)
    }
    // From just after its start, or iOS draws nothing until it plays.
    media.src = `${img.src}#t=0.001`
    img.replaceWith(media)
  } else if (i > 0) {
    img.loading = 'lazy'
  }
  if (file.width && file.height) {
    media.setAttribute('width', String(file.width))
    media.setAttribute('height', String(file.height))
    media.style.setProperty('--ar', String(file.width / file.height))
    media.classList.add('sized')
  }
  return [{ media, file }]
})

captions(article)
for (const { media, file } of local) {
  const lost = () => media.isConnected && gone(media, file)
  if (file.missing) lost()
  else media.addEventListener('error', lost, { once: true })
}
postPhotos(article)

// The large view has the whole screen, so the app's own bar makes way. The
// page under it keeps the room the bar had, and so its place.
let back = 0
new MutationObserver(() => {
  const isOpen = !!document.querySelector('.lightbox')
  if (isOpen === document.body.hasAttribute('data-covered')) return
  document.body.toggleAttribute('data-covered', isOpen)
  clearTimeout(back)
  if (isOpen) document.body.style.padding = getComputedStyle(document.body).padding
  // The bar takes a moment to come back.
  else back = window.setTimeout(() => (document.body.style.padding = ''), 600)
  window.webkit?.messageHandlers.page?.postMessage({ isCovered: isOpen })
}).observe(document.body, { childList: true })
