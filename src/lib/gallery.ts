// Galleries in a post's markdown (BRIEF.md, Gallery, media tray and large
// view), shared by the renderer (src/server/markdown.ts), the editor's
// gallery card (src/components/editor/galleryCard.tsx), its large view and
// the media tray. Pure: no DOM, no storage.
//
// A gallery is a fenced block whose info string is `gallery`, holding one
// image per line, each with its own caption as its alt text; a video is
// written as an image, as everywhere in a post:
//
//   ```gallery
//   ![The rows in clamps](/media/images/a/1733500000.jpg)
//   ![Gluing up](/media/video/1733500100-ab12cd34.mp4)
//   ```
//
// A blank line is nothing; any other line is left out, and the admin is
// told why.

/// One image or video line of a gallery.
export type GalleryItem = {
  /// The caption: the alt text, unescaped.
  alt: string
  url: string
  /// The title in quotes after the address, if any ("loop" for a video).
  title: string | null
  /// Which line of the body it is, from 0.
  line: number
}

/// A gallery fence's body read: its items in order, and the lines left out,
/// with why.
export type Gallery = { items: GalleryItem[]; problems: { line: number; text: string; reason: string }[] }

/// `![alt](url)` or `![alt](url "title")` alone on a line, the alt text
/// allowed to hold escaped brackets.
const ITEM = /^\s*!\[((?:[^\]\\]|\\.)*)\]\(\s*<?([^\s<>()]+)>?(?:\s+"((?:[^"\\]|\\.)*)")?\s*\)\s*$/

/// Reads a gallery fence's body.
export function parseGallery(body: string): Gallery {
  const items: GalleryItem[] = []
  const problems: Gallery['problems'] = []
  body.split('\n').forEach((text, line) => {
    if (!text.trim()) return
    const m = ITEM.exec(text)
    if (!m) {
      problems.push({ line, text, reason: /!\[/.test(text) ? 'is not one image alone on its line' : 'is not an image' })
      return
    }
    items.push({ alt: unescape(m[1]!), url: m[2]!, title: m[3] === undefined ? null : unescape(m[3]), line })
  })
  return { items, problems }
}

const unescape = (s: string) => s.replace(/\\(.)/g, '$1')

/// A caption as alt text: brackets and backslashes escaped, kept to one line.
export const escapeAlt = (alt: string) => alt.replace(/\s*\n\s*/g, ' ').replace(/([\\[\]])/g, '\\$1')

/// One item as its line.
export function itemLine(item: { alt: string; url: string; title?: string | null }): string {
  const title = item.title != null ? ` "${item.title.replace(/(["\\])/g, '\\$1')}"` : ''
  return `![${escapeAlt(item.alt)}](${item.url}${title})`
}

/// A whole gallery fence of [items].
export function galleryFence(items: { alt: string; url: string; title?: string | null }[]): string {
  return ['```gallery', ...items.map(itemLine), '```'].join('\n')
}

// ---------------------------------------------------------------------------
// Edits, each a new body: the lines that are not items stay where they are.

/// [body] with item [from] moved to the place of item [to].
export function moveItem(body: string, from: number, to: number): string {
  const lines = body.split('\n')
  const { items } = parseGallery(body)
  if (from === to || !items[from] || !items[to]) return body
  const order = items.map((item) => lines[item.line]!)
  const [moved] = order.splice(from, 1)
  order.splice(to, 0, moved!)
  items.forEach((item, i) => (lines[item.line] = order[i]!))
  return lines.join('\n')
}

/// [body] without item [index].
export function removeItem(body: string, index: number): string {
  const item = parseGallery(body).items[index]
  if (!item) return body
  const lines = body.split('\n')
  lines.splice(item.line, 1)
  return lines.join('\n')
}

/// [body] with item [index]'s caption [alt].
export function setCaption(body: string, index: number, alt: string): string {
  const item = parseGallery(body).items[index]
  if (!item) return body
  const lines = body.split('\n')
  const indent = /^\s*/.exec(lines[item.line]!)![0]
  lines[item.line] = indent + itemLine({ ...item, alt })
  return lines.join('\n')
}

/// [body] with [added] after its last item.
export function addItems(body: string, added: { alt: string; url: string }[]): string {
  if (!added.length) return body
  const lines = body ? body.split('\n') : []
  const { items } = parseGallery(body)
  const at = items.length ? items[items.length - 1]!.line + 1 : lines.length
  lines.splice(at, 0, ...added.map(itemLine))
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Finding them

/// A gallery fence found in a post's markdown.
export type GalleryFence = {
  /// Where the opening line starts and the closing line ends, as string
  /// offsets (the closing line's end is the text's end for one left open).
  from: number
  to: number
  /// The lines between the fence's own.
  body: string
}

const OPENING = /^ {0,3}(`{3,}|~{3,})[ \t]*gallery[ \t]*$/

/// Every gallery fence at the start of a line in [markdown], as the editor
/// draws them as cards.
export function findGalleries(markdown: string): GalleryFence[] {
  const found: GalleryFence[] = []
  const lines = markdown.split('\n')
  let offset = 0
  let open: { marker: string; gallery: { from: number; bodyFrom: number } | null } | null = null
  for (const line of lines) {
    const start = offset
    offset += line.length + 1
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (open) {
      if (marker && marker[0] === open.marker[0] && marker.length >= open.marker.length && line.trim() === marker) {
        if (open.gallery) found.push({ from: open.gallery.from, to: start + line.length, body: markdown.slice(open.gallery.bodyFrom, Math.max(open.gallery.bodyFrom, start - 1)) })
        open = null
      }
      continue
    }
    if (!marker) continue
    if (marker[0] === '`' && line.slice(line.indexOf(marker) + marker.length).includes('`')) continue
    open = { marker, gallery: OPENING.test(line) ? { from: start, bodyFrom: Math.min(offset, markdown.length) } : null }
  }
  if (open?.gallery) found.push({ from: open.gallery.from, to: markdown.length, body: markdown.slice(open.gallery.bodyFrom) })
  return found
}

/// One image or video a post shows, in the order of its markdown.
export type DocMedia = { alt: string; url: string; title: string | null; from: number }

const INLINE_IMAGE = /!\[((?:[^\]\\]|\\.)*)\]\(\s*<?([^\s<>()]+)>?(?:\s+"((?:[^"\\]|\\.)*)")?\s*\)/g

/// `![alt][label]`, `![alt][]` or `![alt]` resolved through a definition.
const REF_IMAGE = /!\[((?:[^\]\\]|\\.)*)\](?:\[([^\]]*)\])?(?![(:])/g
/// `[label]: url`, a reference definition.
const DEFINITION = /^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?/
const label = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

/// Every image and video in [markdown], in order, with where it starts, as
/// the editor reads them (src/server/markdown.ts reads them exactly): on
/// lines of their own, in paragraphs, by reference, and a gallery's items;
/// not in other fenced code, a code span or an HTML comment.
export function mediaInDoc(markdown: string): DocMedia[] {
  const out: DocMedia[] = []
  const lines = markdown.split('\n')
  const defs = new Map<string, string>()
  const blocks: { line: string; start: number; gallery: boolean }[] = []
  let offset = 0
  let fence: { marker: string; gallery: boolean } | null = null
  for (const line of lines) {
    const start = offset
    offset += line.length + 1
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker && marker[0] === fence.marker[0] && marker.length >= fence.marker.length && line.trim() === marker) {
        fence = null
        continue
      }
      if (fence.gallery) blocks.push({ line, start, gallery: true })
      continue
    }
    if (marker) {
      fence = { marker, gallery: OPENING.test(line) }
      continue
    }
    const def = DEFINITION.exec(line)
    if (def && !defs.has(label(def[1]!))) defs.set(label(def[1]!), def[2]!)
    blocks.push({ line, start, gallery: false })
  }
  let comment = false
  for (const { line, start, gallery } of blocks) {
    if (gallery) {
      // Only a line that is one image is a gallery's item.
      const m = ITEM.exec(line)
      if (m) out.push({ alt: unescape(m[1]!), url: m[2]!, title: m[3] === undefined ? null : unescape(m[3]), from: start + line.indexOf('![') })
      continue
    }
    // An example in a code span or a comment is not one.
    let text = ''
    for (let i = 0; i < line.length; ) {
      if (comment) {
        const end = line.indexOf('-->', i)
        const to = end < 0 ? line.length : end + 3
        text += ' '.repeat(to - i)
        i = to
        if (end >= 0) comment = false
      } else if (line.startsWith('<!--', i)) {
        comment = true
      } else {
        text += line[i]
        i++
      }
    }
    text = text.replace(/`[^`]*`/g, (span) => ' '.repeat(span.length))
    const found: DocMedia[] = []
    for (const m of text.matchAll(INLINE_IMAGE)) found.push({ alt: unescape(m[1]!), url: m[2]!, title: m[3] === undefined ? null : unescape(m[3]), from: start + m.index })
    for (const m of text.matchAll(REF_IMAGE)) {
      const url = defs.get(label(m[2] || m[1]!))
      if (url) found.push({ alt: unescape(m[1]!), url, title: null, from: start + m.index })
    }
    out.push(...found.sort((a, b) => a.from - b.from))
  }
  return out
}

/// The storage keys a post's markdown shows (images and videos the site
/// keeps, /media/...), each once, in order: what counts as in its media
/// tray whether or not it was ever attached.
export function bodyKeys(markdown: string, key: (url: string) => string | null): string[] {
  const keys = new Set<string>()
  for (const m of mediaInDoc(markdown)) {
    const k = key(m.url)
    if (k && isTrayKey(k)) keys.add(k)
  }
  return [...keys]
}

/// Whether [key] is a file a post's tray can hold: an image or video the
/// site keeps, not a variant, a widget's file or a video's private upload.
export const isTrayKey = (key: string) => /^(images|video|avatar|other)\//.test(key) && !/^video\/.*\.jpg$/i.test(key)

/// The shape of a gallery's strip on a page, from its items' shapes (width
/// over height) where they are known. [tall] is what its height is made from:
/// the tallest item's, kept between 3:4 and 2:1, and 4:3 when none is known.
/// [wide] is its widest item's, the least tall, which an arrow is level with
/// the middle of, so it is over every photo and never moves.
export function stripShape(ratios: number[]): { tall: number; wide: number } {
  const tall = ratios.length ? Math.min(2, Math.max(0.75, Math.min(...ratios))) : 4 / 3
  return { tall, wide: Math.max(tall, ...ratios) }
}

/// "11 more photos", "1 more video", "3 more photos and videos".
export function moreLine(rest: { video: boolean }[]): string {
  const n = rest.length
  const videos = rest.filter((r) => r.video).length
  const noun = videos === 0 ? (n === 1 ? 'photo' : 'photos') : videos === n ? (n === 1 ? 'video' : 'videos') : 'photos and videos'
  return `${n} more ${noun} on the site`
}
