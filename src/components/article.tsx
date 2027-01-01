// An article, a post's or a project's, drawn as one string (src/lib/html.ts),
// and then what its page's scripts do to it.

import { useEffect, useRef } from 'react'
import { useSite } from '#/components/site'
import { captions } from '#/lib/captions'
import { svgs } from '#/lib/icons'
import { postPhotos } from '#/lib/postPhotos'

/// [html] is everything inside the <article>. What the Go partial's scripts
/// did to it: an image's alt text as a caption below it
/// (src/lib/captions.ts), and a link icon beside each heading with an id.
/// Its widgets are mounted after.
export function Article({ html }: { html: string }) {
  const { admin } = useSite()
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const article = ref.current
    if (!article || article.dataset.enhanced) return
    article.dataset.enhanced = 'yes'
    captions(article)
    document.querySelectorAll('h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]').forEach((heading) => {
      if (heading.querySelector(':scope > .h-link')) return
      const a = document.createElement('a')
      a.href = '#' + heading.id
      a.classList.add('h-link')
      a.innerHTML = svgs.link
      heading.classList.add('header')
      heading.prepend(a)
    })
  }, [])
  // Its galleries' arrows, and a tap or click on a photo opens it large
  // (src/lib/postPhotos.ts).
  useEffect(() => (ref.current ? postPhotos(ref.current) : undefined), [])
  // Its widgets (src/lib/widgetMount.ts), loaded only when it has one.
  useEffect(() => {
    const article = ref.current
    if (!article?.querySelector('div.widget')) return
    let widgets: { destroy(): void } | null = null
    let gone = false
    void import('#/lib/widgetMount').then(({ Widgets }) => {
      if (gone) return
      const mounted = new Widgets({ admin })
      mounted.sync(article)
      widgets = mounted
    })
    return () => {
      gone = true
      widgets?.destroy()
    }
  }, [admin])
  return <article ref={ref} className="content blog-post" dangerouslySetInnerHTML={{ __html: html }} />
}
