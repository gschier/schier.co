// Markdown to HTML for posts, reproducing the Go site's renderer
// (internal/renderer.go and internal/templates.go: blackfriday v2 with
// bfchroma), so a post reads the same after the port. Checked against the
// Go site by test/markdown.test.ts.

import type { Code, Definition, Emphasis, FootnoteDefinition, FootnoteReference, Heading, Html, Image, Link, Nodes, Paragraph, Parent, PhrasingContent, Root, RootContent, Text } from 'mdast'
import type { Node } from 'unist'
import type { Processor } from 'unified'
import { bundledLanguages, createHighlighter, type Highlighter } from 'shiki'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import rehypeStringify from 'rehype-stringify'
import { unified } from 'unified'
// Relative, with the extension: test/markdown.test.ts loads this file with
// Node alone, not through Vite.
import { fallbackFormat, isVideoKey, mediaKey, mediaPath, resizable, sizedPath, srcset, type MediaInfo } from '../lib/media.ts'
import { moreLine, parseGallery } from '../lib/gallery.ts'
import { parsePin, readProps, sizeStyle, type Pin } from '../lib/widgets.ts'
import type { Target } from './widgets.ts'

export type RenderOptions = {
  /// The post's address, which a widget's fallback line links to (absolute
  /// in the feed), as does a video's poster in the feed. Without it the
  /// line is plain text.
  url?: string
  /// What is known of the images and videos the site keeps
  /// (src/server/media.ts: mediaInfo). With it, each is drawn for [target];
  /// without it, an image is the plain <img> the Go site drew, which is what
  /// test/markdown.test.ts compares.
  media?: (keys: string[]) => Promise<Map<string, MediaInfo>>
  /// Where the HTML goes: a page (the post, the editor's preview), where an
  /// image is a <picture> of WebP and its own format in every size that
  /// fits, with its size and lazy loading after the first; or a feed,
  /// where it is one mid-size image and a video its poster linked to the
  /// post. A page by default.
  target?: 'page' | 'feed'
  /// The admin is reading, and is told about a video that does not play yet.
  admin?: boolean
}

/// A post's markdown as the HTML the Go site renders for it.
export async function renderMarkdown(markdown: string, options: RenderOptions = {}): Promise<string> {
  // The Go site's markdown filter: blackfriday does not like Windows line
  // endings.
  const source = prepare(markdown.replace(/\r\n/g, '\n'))
  const highlighter = await shiki()
  await loadLanguages(highlighter, source)
  // Only a post that may have a widget fence looks the widgets up
  // (src/server/widgets.ts, the manifest and on the dev server the local
  // folders). Loosely: a fence in a list or a quote, or of four backticks,
  // is one too.
  let target: Context['page']['target'] = () => ({ error: 'Widgets are not available here' })
  if (/(?:`{3,}|~{3,})[ \t]*widget/.test(source)) {
    const widgets = await import('./widgets.ts')
    const all = widgets.catalog()
    target = (pin) => widgets.target(pin, all)
  }
  const file = await unified()
    .use(remarkParse)
    .use(remarkGfm, { singleTilde: false })
    .use(withoutHtmlFlow)
    .use(() => async (tree: Root) => {
      const media = options.media
        ? { info: await options.media(mediaKeys(tree)), target: options.target ?? 'page', admin: !!options.admin, images: 0 }
        : undefined
      blackfriday(tree, source, highlighter, { target, url: options.url, media })
    })
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeStringify, { allowDangerousHtml: true })
    .process(source)
  return String(file)
}

/// What follows `widget` on each widget fence in [markdown] (null for a bare
/// one), found as renderMarkdown finds them, so a fence in a list or a quote
/// counts too, and one inside an HTML block (a comment) does not.
export function widgetInfos(markdown: string): (string | null)[] {
  const source = prepare(markdown.replace(/\r\n/g, '\n'))
  const tree = unified().use(remarkParse).use(remarkGfm, { singleTilde: false }).use(withoutHtmlFlow).parse(source)
  htmlBlocks(tree, source)
  const infos: (string | null)[] = []
  const visit = (node: Nodes) => {
    if (node.type === 'code' && node.lang === 'widget') infos.push(node.meta ?? null)
    if ('children' in node) for (const child of node.children) visit(child)
  }
  visit(tree)
  return infos
}

/// The storage keys of the site's own files [markdown] shows (/media/...),
/// each once, in order, read as renderMarkdown reads it: images on their
/// own or in text, by reference too, and a gallery's items, but not an
/// example in code or a commented-out line.
export function mediaKeysIn(markdown: string): string[] {
  const source = prepare(markdown.replace(/\r\n/g, '\n'))
  const tree = unified().use(remarkParse).use(remarkGfm, { singleTilde: false }).use(withoutHtmlFlow).parse(source)
  htmlBlocks(tree, source)
  const defs = definitions(tree)
  const keys: string[] = []
  const add = (url: string | undefined) => {
    const key = url ? mediaKey(url) : null
    if (key) keys.push(key)
  }
  const visit = (node: Nodes) => {
    if (node.type === 'image') add(node.url)
    // A reference counts only where an image uses it.
    if (node.type === 'imageReference') add(defs.get(node.identifier)?.url)
    if (node.type === 'code' && isGallery(node)) parseGallery(node.value).items.forEach((item) => add(item.url))
    if ('children' in node) for (const child of node.children) visit(child)
  }
  visit(tree)
  return [...new Set(keys)]
}

/// HTML blocks are found the way blackfriday finds them (htmlBlocks), not
/// by CommonMark's rules, so micromark is told not to look for them.
function withoutHtmlFlow(this: Processor) {
  const data = this.data()
  ;(data.micromarkExtensions ??= []).push({ disable: { null: ['htmlFlow'] } })
}

/// Source rewrites for what blackfriday reads differently and the tree
/// cannot recover:
/// - a list nested under an item by fewer spaces than the item's text is
///   indented (blackfriday nests any item indented more than its parent);
/// - `1)`, which blackfriday does not take as a list item;
/// - a line indented less than four spaces after a blank line in a list,
///   which ends the list in blackfriday;
/// - a paragraph ended by an indented line or a list item with no blank line
///   between (NoEmptyLineBeforeBlock: blackfriday starts a code block or a
///   list, where CommonMark carries on the paragraph);
/// - a link whose destination escapes a closing parenthesis inside a pair,
///   as in `(Fortune_(Unix\))`.
function prepare(source: string): string {
  const lines = source.split('\n')
  const out: string[] = []
  let fence = ''
  let paragraph = false
  const items: { indent: number; content: number }[] = []
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence || f) {
      if (f && (!fence || f[1]!.startsWith(fence))) fence = fence ? '' : f[1]![0]!.repeat(3)
      out.push(line)
      paragraph = false
      continue
    }
    const blank = line.trim() === ''
    const afterBlank = i === 0 || lines[i - 1]!.trim() === ''
    if (afterBlank && line.startsWith('<')) {
      // An HTML block is left as it is.
      const size = htmlBlock(lines.slice(i).join('\n'))
      if (size > 0) {
        const block = lines.slice(i).join('\n').slice(0, size).replace(/\n$/, '')
        const count = block.split('\n').length
        out.push(...lines.slice(i, i + count))
        i += count - 1
        paragraph = false
        continue
      }
    }
    line = line.replace(/\]\(([^()\s]*)\(([^()\s]*)\\\)\)/g, ']($1($2))')
    // `1)` does not start a list item in blackfriday.
    line = line.replace(/^(\s*\d{1,9})\)(?=[ \t])/, '$1\\)')
    if (items.length && afterBlank && !blank && !LIST_ITEM.test(line) && /^ {1,3}\S/.test(line)) {
      // After a blank line, an item goes on only with lines indented four
      // spaces; anything less ends the list.
      line = line.trimStart()
    }
    if (/^\S/.test(line) && !LIST_ITEM.test(line) && afterBlank) items.length = 0
    const indented = /^( {4}|\t)/.test(line)
    const m = LIST_ITEM.exec(line)
    if (paragraph && !items.length && !blank && (indented || m)) out.push('')
    if (m) {
      let indent = m[1]!.length
      while (items.length && items[items.length - 1]!.indent >= indent) items.pop()
      const parent = items[items.length - 1]
      if (parent && indent < parent.content) {
        line = ' '.repeat(parent.content) + line.slice(indent)
        indent = parent.content
      }
      items.push({ indent, content: indent + m[2]!.length + m[3]!.length })
    }
    paragraph = !blank && !m && !items.length && (paragraph || !indented) && !/^ {0,3}(#|>|([-*_] *){3,}$|=+ *$)/.test(line)
    out.push(line)
  }
  return out.join('\n')
}

const LIST_ITEM = /^( *)([-*+]|\d{1,9}\.)( +)\S/

// ---------------------------------------------------------------------------
// The tree, reworked as blackfriday renders it

function blackfriday(tree: Root, source: string, highlighter: Highlighter, page: Context['page']) {
  htmlBlocks(tree, source)
  blockQuirks(tree, source)
  const ctx: Context = { source, highlighter, sp: new Smartypants(), notes: footnotes(tree), definitions: definitions(tree), page }
  walk(tree, ctx)
  if (ctx.notes.order.length) tree.children.push(...footnoteList(ctx))
}

type Context = {
  source: string
  highlighter: Highlighter
  sp: Smartypants
  notes: Notes
  definitions: Map<string, Definition>
  /// What widget fences need: where a pin's module is, and the post's
  /// address; and what images and videos need (RenderOptions), with how
  /// many images have been drawn so far.
  page: { target: (pin: Pin) => Target; url?: string; media?: Media }
}

type Media = { info: Map<string, MediaInfo>; target: 'page' | 'feed'; admin: boolean; images: number }

/// The keys of every image (and link definition) in [tree] that points at
/// the site's own /media/.
function mediaKeys(tree: Root): string[] {
  const keys: string[] = []
  const visit = (node: Nodes) => {
    const key = (node.type === 'image' || node.type === 'definition') && mediaKey(node.url)
    if (key) keys.push(key)
    if (node.type === 'code' && isGallery(node)) {
      for (const item of parseGallery(node.value).items) {
        const k = mediaKey(item.url)
        if (k) keys.push(k)
      }
    }
    if ('children' in node) for (const child of node.children) visit(child)
  }
  visit(tree)
  return keys
}

function walk(parent: Parent, ctx: Context) {
  const children = parent.children as RootContent[]
  for (let i = 0; i < children.length; i++) {
    let node = children[i]!
    if (node.type === 'linkReference' || node.type === 'imageReference') {
      const def = ctx.definitions.get(node.identifier)
      if (def) {
        node = children[i] =
          node.type === 'linkReference'
            ? { type: 'link', url: def.url, title: def.title, children: node.children, position: node.position }
            : { type: 'image', url: def.url, title: def.title, alt: node.alt, position: node.position }
      }
    }
    let replaced: RootContent[] | undefined
    switch (node.type) {
      case 'text':
        children[i] = raw(ctx.sp.process(escapeHTML(textValue(node, ctx.source))))
        continue
      case 'heading':
        headingId(node, ctx.source)
        break
      case 'link':
        replaced = link(node, ctx.source)
        break
      case 'emphasis':
        replaced = intraword(node, ctx.source) ?? strongFirst(node, ctx.source)
        break
      case 'image':
        children[i] = image(node, ctx.sp, ctx.page)
        continue
      case 'code':
        children[i] = node.lang === 'widget' ? widget(node, ctx.page) : isGallery(node) ? gallery(node, ctx.sp, ctx.page) : code(node, ctx.highlighter)
        continue
      case 'list':
        // blackfriday always starts a numbered list at 1.
        node.start = null
        break
      case 'footnoteReference':
        children[i] = footnoteRef(node, ctx.notes)
        continue
    }
    if (replaced) {
      children.splice(i, 1, ...replaced)
      i--
      continue
    }
    if ('children' in node) walk(node, ctx)
  }
}

/// Link and image reference definitions, by identifier; the first wins.
function definitions(tree: Root): Map<string, Definition> {
  const found = new Map<string, Definition>()
  const visit = (node: Nodes) => {
    if (node.type === 'definition' && !found.has(node.identifier)) found.set(node.identifier, node)
    if ('children' in node) for (const child of node.children) visit(child)
  }
  visit(tree)
  return found
}

const start = (node: Node) => node.position?.start.offset ?? -1
const end = (node: Node) => node.position?.end.offset ?? -1

// ---------------------------------------------------------------------------
// Blocks

/// Raw HTML blocks as blackfriday finds them: at the start of a block, a
/// block-level tag whose matching close ends a line followed by a blank
/// line (or the end), or a comment or <hr> followed by a blank line.
/// Everything in between is left as written, blank lines included. Any other
/// HTML at the start of a block is inline HTML in a paragraph.
function htmlBlocks(parent: Parent, source: string) {
  const children = parent.children as RootContent[]
  for (let i = 0; i < children.length; i++) {
    const node = children[i]!
    const from = start(node)
    // At the top level the tag must start the line; in a list item or a
    // quote, blackfriday has taken the indent or marker off already.
    const atStart = parent.type !== 'root' || node.position?.start.column === 1
    if (from >= 0 && atStart && source[from] === '<' && node.type !== 'html') {
      const size = htmlBlock(source.slice(from))
      if (size > 0) {
        let to = from + size
        let j = i
        while (j + 1 < children.length && start(children[j + 1]!) < to) j++
        to = Math.max(to, end(children[j]!))
        children.splice(i, j - i + 1, { type: 'html', value: source.slice(from, to).replace(/\n+$/, ''), position: { start: node.position!.start, end: children[j]!.position!.end } })
        continue
      }
    }
    if ('children' in node && node.type !== 'paragraph' && node.type !== 'heading') htmlBlocks(node as Parent, source)
  }
}

/// blackfriday's html(): the length of the HTML block at the start of
/// [data], or 0.
function htmlBlock(data: string): number {
  if (data[0] !== '<') return 0
  let i = 1
  while (i < data.length && isalnum(data[i]!)) i++
  const tag = data.slice(1, i)
  if (!BLOCK_TAGS.has(tag)) return htmlComment(data) || htmlHr(data)
  if (tag === 'ins' || tag === 'del') return 0
  i = 1
  while (i < data.length) {
    i++
    while (i < data.length && !(data[i - 1] === '<' && data[i] === '/')) i++
    if (i + 2 + tag.length >= data.length) break
    const j = htmlFindEnd(tag, data.slice(i - 1))
    if (j > 0) return i + j - 1
  }
  return 0
}

function htmlFindEnd(tag: string, data: string): number {
  if (tag === 'hr') return 2
  const close = `</${tag}>`
  if (!data.startsWith(close)) return 0
  let i = close.length
  let skip = isEmpty(data.slice(i))
  if (skip === 0) return 0
  i += skip
  if (i >= data.length) return i
  skip = isEmpty(data.slice(i))
  if (skip === 0) return 0
  return i + skip
}

function htmlComment(data: string): number {
  if (!data.startsWith('<!--') || data.length < 5) return 0
  let i = 5
  while (i < data.length && !(data[i - 2] === '-' && data[i - 1] === '-' && data[i] === '>')) i++
  if (i >= data.length) return 0
  i++
  const j = isEmpty(data.slice(i))
  return j > 0 ? i + j : 0
}

function htmlHr(data: string): number {
  if (!/^<[hH][rR][ />]/.test(data)) return 0
  let i = 3
  while (i < data.length && data[i] !== '>' && data[i] !== '\n') i++
  if (data[i] !== '>') return 0
  i++
  const j = isEmpty(data.slice(i))
  return j > 0 ? i + j : 0
}

/// The length of a blank line at the start of [data], newline included.
function isEmpty(data: string): number {
  if (!data) return 0
  let i = 0
  for (; i < data.length && data[i] !== '\n'; i++) if (data[i] !== ' ' && data[i] !== '\t') return 0
  if (data[i] === '\n') i++
  return i
}

const isalnum = (c: string) => /^[A-Za-z0-9]$/.test(c)

const BLOCK_TAGS = new Set(
  'blockquote del div dl fieldset form h1 h2 h3 h4 h5 h6 iframe ins math noscript ol pre p script style table ul address article aside canvas figcaption figure footer header hgroup main nav output progress section video'.split(' '),
)

/// Two block rules where blackfriday differs from CommonMark:
/// - a line of dashes straight after a list item, with no blank line, is
///   more of the item's text, not a rule;
/// - a setext heading is only the line above the underline; the lines before
///   it stay a paragraph.
function blockQuirks(parent: Parent, source: string) {
  const children = parent.children as RootContent[]
  for (let i = 0; i < children.length; i++) {
    const node = children[i]!
    const prev = children[i - 1]
    if (node.type === 'thematicBreak' && prev?.type === 'list' && !/\n[ \t]*\n/.test(source.slice(end(prev), start(node)))) {
      const para = lastParagraph(prev)
      if (para) {
        para.children.push({ type: 'text', value: '\n' + source.slice(start(node), end(node)) })
        children.splice(i, 1)
        i--
        continue
      }
    }
    if (node.type === 'heading' && source[start(node)] !== '#') {
      const split = splitSetext(node)
      if (split) {
        children.splice(i, 1, ...split)
        i++
        continue
      }
    }
    if ('children' in node) blockQuirks(node as Parent, source)
  }
}

function lastParagraph(node: Nodes): Paragraph | undefined {
  if (node.type === 'paragraph') return node
  if ('children' in node && node.children.length) return lastParagraph(node.children[node.children.length - 1] as Nodes)
  return undefined
}

function splitSetext(heading: Heading): [Paragraph, Heading] | undefined {
  const kids = heading.children
  for (let k = kids.length - 1; k >= 0; k--) {
    const kid = kids[k]!
    if (kid.type === 'break') {
      return [
        { type: 'paragraph', children: kids.slice(0, k + 1) },
        { ...heading, children: kids.slice(k + 1) },
      ]
    }
    if (kid.type !== 'text') continue
    const nl = kid.value.lastIndexOf('\n')
    if (nl < 0) continue
    return [
      { type: 'paragraph', children: [...kids.slice(0, k), { type: 'text', value: kid.value.slice(0, nl) }] },
      { ...heading, children: [{ type: 'text', value: kid.value.slice(nl + 1) }, ...kids.slice(k + 1)] },
    ]
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Inline

const raw = (value: string): Html => ({ type: 'html', value })
const text = (value: string): Text => ({ type: 'text', value })

/// Links as blackfriday makes them, or the text it would leave instead:
/// - one with an empty destination, `[Jekyll]()`, is not a link;
/// - bare email addresses and www. addresses are not linked (blackfriday's
///   autolinks need a scheme);
/// - links that leave the site open in a new tab with rel="noopener"
///   (HrefTargetBlank and NoopenerLinks); relative ones are left alone.
function link(node: Link, source: string): PhrasingContent[] | undefined {
  const written = source.slice(start(node), end(node))
  if (node.url === '' && written.startsWith('[') && written.endsWith('()')) {
    return [text('['), ...node.children, text(']()')]
  }
  const bare = !written.startsWith('[') && !written.startsWith('<')
  if (bare && (node.url.startsWith('mailto:') || /^www\./i.test(written))) return [text(written)]
  if (isRelativeLink(node.url)) return undefined
  // blackfriday writes href, target, rel, then title.
  const title = node.title
  node.title = null
  node.data = {
    ...node.data,
    hProperties: { ...node.data?.hProperties, target: '_blank', rel: ['noopener'], ...(title != null ? { title } : {}) },
  }
  return undefined
}

/// NoIntraEmphasis: a single `*` that closes emphasis must not be followed
/// by a letter or digit, or it is just an asterisk.
function intraword(node: Emphasis, source: string): PhrasingContent[] | undefined {
  const after = source[end(node)]
  if (after === undefined || isspace(after) || ispunct(after)) return undefined
  const mark = source[start(node)]!
  return [text(mark), ...node.children, text(mark)]
}

/// `***both***` is strong around emphasis in blackfriday, the other way
/// round in CommonMark.
function strongFirst(node: Emphasis, source: string): PhrasingContent[] | undefined {
  const only = node.children[0]
  if (node.children.length !== 1 || only?.type !== 'strong') return undefined
  const written = source.slice(start(node), end(node))
  if (!/^(\*\*\*|___)/.test(written)) return undefined
  return [{ ...only, children: [{ ...node, children: only.children }] }]
}

/// A text's value with backslash escapes as blackfriday reads them: only its
/// own set of characters can be escaped, so `\"` keeps its backslash.
function textValue(node: Text, source: string): string {
  const written = source.slice(start(node), end(node))
  if (!written.includes('\\') || /[&\n]/.test(written)) return node.value
  let out = ''
  let commonmark = ''
  for (let i = 0; i < written.length; i++) {
    const c = written[i]!
    const next = written[i + 1]
    if (c === '\\' && next !== undefined && ispunct(next)) {
      out += BF_ESCAPES.includes(next) ? next : c + next
      commonmark += next
      i++
      continue
    }
    out += c
    commonmark += c
  }
  // Only when the source reads back as the parser read it.
  return commonmark === node.value ? out : node.value
}

const BF_ESCAPES = '\\`*_{}[]()#+-.!:|&<>~'

// ---------------------------------------------------------------------------
// Footnotes, as blackfriday writes them

type Notes = { order: string[]; definitions: Map<string, FootnoteDefinition> }

/// Takes the footnote definitions out of the tree; references number them
/// in the order they are first used.
function footnotes(tree: Root): Notes {
  const definitions = new Map<string, FootnoteDefinition>()
  tree.children = tree.children.filter((node) => {
    if (node.type !== 'footnoteDefinition') return true
    if (!definitions.has(node.identifier)) definitions.set(node.identifier, node)
    return false
  })
  return { order: [], definitions }
}

function footnoteRef(node: FootnoteReference, notes: Notes): Html {
  let n = notes.order.indexOf(node.identifier) + 1
  if (n === 0) n = notes.order.push(node.identifier)
  const slug = slugify(node.label ?? node.identifier)
  return raw(`<sup class="footnote-ref" id="fnref:${slug}"><a href="#fn:${slug}">${n}</a></sup>`)
}

/// The list blackfriday puts after the post: a rule, then each note's text
/// in a numbered list.
function footnoteList(ctx: Context): RootContent[] {
  const notes = ctx.notes
  const element = (tagName: string, properties: Record<string, string>, children: unknown[]) =>
    ({ type: 'paragraph', data: { hName: tagName, hProperties: properties }, children }) as Paragraph
  const items = notes.order.flatMap((id) => {
    const def = notes.definitions.get(id)
    if (!def) return []
    const li = element('li', { id: `fn:${slugify(def.label ?? id)}` }, def.children.flatMap((c) => (c.type === 'paragraph' ? c.children : [])))
    walk(li, ctx)
    return [li]
  })
  return [element('div', { className: 'footnotes' }, [raw('<hr />'), element('ol', {}, items)])]
}

/// blackfriday's slugify for footnote anchors.
function slugify(label: string): string {
  let out = ''
  let sym = false
  for (const ch of label) {
    if (isalnum(ch)) {
      sym = false
      out += ch
    } else if (!sym) {
      out += '-'
      sym = true
    }
  }
  return out.replace(/^-+/, '').replace(/-+$/, '')
}

/// Headings get an id from their markdown source (blackfriday's
/// AutoHeadingIDs with sanitized_anchor_name), or the one given with
/// `{#id}`. No link is inserted; the post page's script adds that.
function headingId(node: Heading, source: string) {
  if (start(node) < 0) return
  let text = source.slice(start(node), end(node))
  let id = ''
  if (/^ {0,3}#/.test(text)) {
    text = text.replace(/^ *#+ */, '')
    const custom = /\{#([^}]*)\}/.exec(text)
    if (custom) {
      id = custom[1]!
      text = text.slice(0, custom.index).replace(/ +$/, '')
    }
    text = text.replace(/#+$/, '').replace(/ +$/, '')
  } else {
    // Setext: the line above the underline.
    const lines = text.split('\n')
    text = lines[lines.length - 2] ?? ''
  }
  if (id) {
    // `{#id}` is not part of the heading's text.
    const last = node.children[node.children.length - 1]
    if (last?.type === 'text') last.value = last.value.replace(/ *\{#[^}]*\} *$/, '')
  } else {
    id = anchorName(text)
  }
  node.data = { ...node.data, hProperties: { ...node.data?.hProperties, id } }
}

/// github.com/shurcooL/sanitized_anchor_name: letters and numbers,
/// lowercased, with any run of other characters between them one hyphen.
function anchorName(text: string): string {
  let out = ''
  let dash = false
  for (const ch of text) {
    if (/[\p{L}\p{N}]/u.test(ch)) {
      if (dash && out) out += '-'
      dash = false
      out += ch.toLowerCase()
    } else {
      dash = true
    }
  }
  return out
}

function isRelativeLink(link: string): boolean {
  return link.startsWith('#') || (link.startsWith('/') && !link.startsWith('//')) || link.startsWith('./') || link.startsWith('../')
}

/// blackfriday writes images itself, the alt text through smartypants.
/// With what is known of the site's media, one the site keeps is drawn for
/// where it goes (media below); one hosted elsewhere stays as it was.
function image(node: Image, sp: Smartypants, page: Context['page'], alt = sp.process(escapeHTML(node.alt ?? ''))): Html {
  // The first image, wherever it is kept, is the one not loaded lazily.
  const first = page.media ? page.media.images++ === 0 : false
  const key = page.media ? mediaKey(node.url) : null
  if (page.media && key) return raw(media(node, key, alt, first, page.media, page.url))
  let html = `<img src="${escapeHTML(node.url)}" alt="${alt}`
  if (node.title != null) html += `" title="${escapeHTML(node.title)}`
  return raw(`${html}" />`)
}

// ---------------------------------------------------------------------------
// The site's own images and videos (BRIEF.md, Responsive images and video)

/// The width the post's column gives an image, for the browser to pick a
/// size by before the stylesheet has loaded: the window less the
/// container's padding (src/styles.css, .container), at most 38rem of 18px.
const SIZES = '(max-width: 600px) calc(100vw - 40px), (max-width: 756px) calc(100vw - 72px), 684px'

/// The size a feed or email shows.
const FEED_WIDTH = 960
/// The size a page's fallback src and a video's poster are.
const PAGE_WIDTH = 1280

/// An image or video the site keeps, at [key], as [m.target] wants it.
function media(node: Image, key: string, alt: string, first: boolean, m: Media, url: string | undefined): string {
  const info = m.info.get(key)
  const title = node.title != null ? ` title="${escapeHTML(node.title)}"` : ''
  if (isVideoKey(key)) return video(node, key, alt, info, m, url)
  if (!resizable(info)) {
    // Not one made smaller (a GIF, an SVG, one never read): as it is, with
    // its size when known.
    const size = info?.width && info.height ? sized(info.width, info.height) : ''
    const lazy = m.target === 'page' && !first ? ' loading="lazy"' : ''
    return `<img src="${escapeHTML(node.url)}" alt="${alt}"${title}${size}${lazy} />`
  }
  const fallback = fallbackFormat(info.format)
  if (m.target === 'feed') {
    const width = Math.min(FEED_WIDTH, info.width)
    return `<img src="${sizedPath(key, info, FEED_WIDTH, fallback)}" alt="${alt}"${title} width="${width}" height="${Math.round((info.height * width) / info.width)}" />`
  }
  const lazy = first ? '' : ' loading="lazy"'
  const img = `<img src="${sizedPath(key, info, PAGE_WIDTH, fallback)}" srcset="${srcset(key, info.width, fallback)}" sizes="${SIZES}" alt="${alt}"${title}${sized(info.width, info.height)}${lazy} decoding="async" />`
  if (fallback === 'webp') return img
  return `<picture><source type="image/webp" srcset="${srcset(key, info.width, 'webp')}" sizes="${SIZES}" />${img}</picture>`
}

/// width and height, so the page holds the space while it loads, and the
/// ratio the stylesheet keeps when it fits it to the column and the window.
const sized = (width: number, height: number) => ` width="${width}" height="${height}" class="sized" style="--ar:${(width / height).toFixed(4)}"`

/// A video: once converted, a player with its poster and size, or, with the
/// title "loop", a clip that plays muted on a loop; in a feed, its poster
/// linked to the post. Until then (or when it failed), nothing for a
/// reader, and the admin a line saying so. One the site has no record of
/// is a plain player.
function video(node: Image, key: string, alt: string, info: MediaInfo | undefined, m: Media, url: string | undefined): string {
  const src = mediaPath(key)
  if (!info) return m.target === 'feed' ? '' : `<video controls playsinline preload="metadata" src="${escapeHTML(src)}"></video>`
  if (info.status !== 'ready') {
    if (!m.admin || m.target === 'feed') return ''
    const said = info.status === 'failed' ? `Video conversion failed${info.error ? `: ${escapeHTML(info.error)}` : ''}. Readers see nothing here; upload it again.` : 'Video processing. Readers see nothing here until it is ready.'
    return `<span class="video-pending" data-video-status="${info.status}">${said}</span>`
  }
  const poster = info.poster
  const posterSize = poster && info.width && info.height ? { width: info.width, height: info.height } : null
  if (m.target === 'feed') {
    if (!poster || !posterSize) return ''
    const width = Math.min(FEED_WIDTH, posterSize.width)
    const img = `<img src="${sizedPath(poster, posterSize, FEED_WIDTH, 'jpg')}" alt="${alt}" width="${width}" height="${Math.round((posterSize.height * width) / posterSize.width)}" />`
    return url ? `<a href="${escapeHTML(url)}">${img}</a>` : img
  }
  const loop = node.title?.trim().toLowerCase() === 'loop'
  const title = node.title != null && !loop ? ` title="${escapeHTML(node.title)}"` : ''
  const play = loop ? 'autoplay muted loop playsinline' : 'controls playsinline preload="metadata"'
  const posterAttr = poster && posterSize ? ` poster="${sizedPath(poster, posterSize, PAGE_WIDTH, 'jpg')}"` : ''
  const size = info.width && info.height ? sized(info.width, info.height) : ''
  const caption = alt ? ` data-caption="${alt}" aria-label="${alt}"` : ''
  return `<video ${play}${posterAttr}${size}${caption}${title}><source src="${escapeHTML(src)}" type="video/mp4" /></video>`
}

// ---------------------------------------------------------------------------
// Galleries (BRIEF.md, Gallery, media tray and large view)

/// A ```gallery fence: nothing after the word.
const isGallery = (node: Code) => node.lang === 'gallery' && !node.meta

/// The shape of a gallery's frame, width over height: its tallest item's,
/// kept between 3:4 and 2:1, so mixed upright and wide photos share one
/// frame and each fits inside it whole; 4:3 when no size is known.
function frameRatio(sizes: { width: number; height: number }[]): number {
  if (!sizes.length) return 4 / 3
  return Math.min(2, Math.max(0.75, Math.min(...sizes.map((s) => s.width / s.height))))
}

/// A gallery fence: on a page, one item wide in the column, swiped with the
/// browser's own scroll snapping (so it works before any script runs),
/// every item in one frame whose shape is known from the items' sizes, so
/// nothing moves as they load, each with its caption under it, and a line
/// under the frame that the post page's script makes arrows and a "3 of
/// 12" counter (src/lib/galleryView.ts). Images are drawn as anywhere else
/// in a post; the first counts as the post's next image, so it is lazy
/// unless it is the post's first, and every other is lazy. A video plays in
/// place. In a feed: the first item (a video's poster), and a line saying
/// how many more there are, linked to the post. Lines that are not images
/// are left out, and the admin told which.
function gallery(node: Code, sp: Smartypants, page: Context['page']): Html {
  const { items, problems } = parseGallery(node.value)
  const m = page.media
  const notice =
    m?.admin && m.target === 'page' && problems.length
      ? `<ul class="gallery__notice">${problems.map((p) => `<li>Line ${p.line + 1} of the gallery ${p.reason}, so it is left out: <code>${escapeHTML(p.text.trim())}</code></li>`).join('')}</ul>`
      : ''
  // What each item is, leaving out a video a reader cannot play yet (the
  // admin sees its line saying so).
  const shown = items.flatMap((item) => {
    const key = mediaKey(item.url)
    const info = key ? m?.info.get(key) : undefined
    const video = !!key && isVideoKey(key)
    if (video && m && info && info.status !== 'ready' && !(m.admin && m.target === 'page')) return []
    if (video && m?.target === 'feed' && !info) return []
    return [{ item, key, info, video }]
  })
  if (!shown.length) return raw(notice ? `<div class="gallery gallery--empty">${notice}</div>` : '')

  if (m?.target === 'feed') {
    const [first, ...rest] = shown
    const node: Image = { type: 'image', url: first!.item.url, alt: first!.item.alt, title: first!.item.title }
    const drawn = image(node, sp, page)
    const more = rest.length ? moreLine(rest) : ''
    const line = more ? `<p>${page.url ? `<a href="${escapeHTML(page.url)}">${more}</a>` : more}</p>` : ''
    return raw(`<p>${drawn.value}</p>${line}`)
  }

  const sizes = shown.flatMap(({ info }) => (info?.width && info.height ? [{ width: info.width, height: info.height }] : []))
  const n = shown.length
  const noun = shown.every((s) => s.video) ? (n === 1 ? 'video' : 'videos') : shown.some((s) => s.video) ? (n === 1 ? 'item' : 'photos and videos') : n === 1 ? 'photo' : 'photos'
  const slides = shown.map(({ item }, i) => {
    const alt = sp.process(escapeHTML(item.alt))
    const drawn = image({ type: 'image', url: item.url, alt: item.alt, title: item.title }, sp, page, alt).value
    const caption = alt ? `<figcaption>${alt}</figcaption>` : ''
    return `<figure class="gallery__item" aria-label="${i + 1} of ${n}"><div class="gallery__frame">${drawn}</div>${caption}</figure>`
  })
  const bar =
    n > 1
      ? `<div class="gallery__bar"><button type="button" class="gallery__prev" aria-label="Previous" tabindex="-1"></button><span class="gallery__count">${n} ${noun}</span><button type="button" class="gallery__next" aria-label="Next" tabindex="-1"></button></div>`
      : ''
  return raw(
    `<div class="gallery" style="--gallery-ar:${frameRatio(sizes).toFixed(4)}">${notice}<div class="gallery__track" tabindex="0" role="group" aria-label="Gallery, ${n} ${noun}">${slides.join('')}</div>${bar}</div>`,
  )
}

// ---------------------------------------------------------------------------
// Code blocks

let highlighterPromise: Promise<Highlighter> | undefined
const shiki = () => (highlighterPromise ??= createHighlighter({ themes: [THEMES.light, THEMES.dark], langs: [] }))

/// Shiki's two themes: the light one's colours are written inline, the dark
/// one's as --shiki-dark variables on each token, which the stylesheet
/// switches to in dark mode (src/styles.css, "Code blocks").
const THEMES = { light: 'github-light', dark: 'github-dark' } as const

/// A fenced block in its language, through Shiki; with no language, or one
/// Shiki does not know, plain (chroma's fallback lexer, as bfchroma is set up
/// without autodetection). chroma is given the whole info string, so
/// anything after the language makes the block plain too.
function code(node: Code, highlighter: Highlighter): Html {
  const lang = language(node.meta ? `${node.lang} ${node.meta}` : node.lang)
  // A browser drops a newline straight after <pre>, so the Go site's blocks
  // never start with a blank line.
  const value = node.value.replace(/^\n/, '')
  return raw(highlighter.codeToHtml(value, { lang, themes: THEMES }))
}

function language(info: string | null | undefined): string {
  const name = (info ?? '').trim().toLowerCase()
  if (name && Object.hasOwn(bundledLanguages, name)) return name
  return 'text'
}

/// Loads every language the posts use before rendering, since Shiki's
/// codeToHtml is synchronous.
async function loadLanguages(highlighter: Highlighter, source: string) {
  const wanted = new Set<string>()
  for (const m of source.matchAll(/^ {0,3}(?:```|~~~)[ \t]*([^\s`]+)/gm)) {
    const lang = language(m[1])
    if (lang !== 'text') wanted.add(lang)
  }
  const missing = [...wanted].filter((l) => !highlighter.getLoadedLanguages().includes(l))
  if (missing.length) await highlighter.loadLanguage(...(missing as (keyof typeof bundledLanguages)[]))
}

// ---------------------------------------------------------------------------
// Widgets (BRIEF.md, Widgets)

/// A ```widget fence as the element the page mounts the widget into
/// (src/lib/widgetMount.ts): its pin, module and props as data attributes,
/// the space its size hint asks for, and inside it the line a reader without
/// the widget sees (the feed, the newsletter, no script). A fence that pins
/// nothing there is says why in data-widget-error, which the page shows the
/// admin; a reader sees the line alone.
function widget(node: Code, page: Context['page']): Html {
  const pin = parsePin(node.meta)
  const fallback = page.url
    ? `<p class="widget__fallback"><a href="${escapeHTML(page.url)}">Interactive demo: open on the site</a></p>`
    : '<p class="widget__fallback">Interactive demo: open on the site</p>'
  if (!pin) {
    const error = node.meta
      ? `"widget ${node.meta}" pins no widget: write it as widget {name}@{version}, as in widget hello@1`
      : 'A widget fence needs a name and version, as in widget hello@1'
    return raw(`<div class="widget" data-widget-error="${escapeHTML(error)}">${fallback}</div>`)
  }
  const found = page.target(pin)
  const name = `${pin.name}@${pin.version}`
  if ('error' in found) return raw(`<div class="widget" data-widget="${name}" data-widget-error="${escapeHTML(found.error)}">${fallback}</div>`)
  const { props } = readProps(node.value, found.widget.props)
  const style = sizeStyle(found.widget.size)
  return raw(
    `<div class="widget" data-widget="${name}" data-widget-src="${escapeHTML(found.src)}" data-widget-props="${escapeHTML(JSON.stringify(props))}"${style ? ` style="${style}"` : ''}>${fallback}</div>`,
  )
}

// ---------------------------------------------------------------------------
// Escaping and smartypants, as blackfriday does them

function escapeHTML(s: string): string {
  return s.replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'))
}

const PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'
const isspace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v'
const ispunct = (c: string) => c !== '' && PUNCT.includes(c)
const isdigit = (c: string) => c >= '0' && c <= '9' && c.length === 1
const wordBoundary = (c: string) => c === '' || isspace(c) || ispunct(c)
const lower = (c: string | undefined) => (c ?? '').toLowerCase()

/// blackfriday's SPRenderer with CommonHTMLFlags: smart quotes, LaTeX
/// dashes, fractions, ellipses and (c) (r) (tm). Quote state carries across
/// the document. '' stands for blackfriday's 0 byte, the edge of a text.
class Smartypants {
  inSingle = false
  inDouble = false

  process(text: string): string {
    let out = ''
    let mark = 0
    for (let i = 0; i < text.length; i++) {
      const action = this.action(text[i]!)
      if (!action) continue
      if (i > mark) out += text.slice(mark, i)
      const prev = i > 0 ? text[i - 1]! : ''
      const [html, skip] = action.call(this, prev, text.slice(i))
      out += html
      i += skip
      mark = i + 1
    }
    if (mark < text.length) out += text.slice(mark)
    return out
  }

  private action(c: string): ((prev: string, text: string) => [string, number]) | undefined {
    switch (c) {
      case '"':
        return this.doubleQuote
      case '&':
        return this.amp
      case "'":
        return this.singleQuote
      case '(':
        return this.parens
      case '-':
        return this.dash
      case '.':
        return this.period
      case '`':
        return this.backtick
      case '<':
        return this.leftAngle
    }
    if (c >= '1' && c <= '9') return this.number
    return undefined
  }

  private quote(prev: string, next: string, quote: 'd' | 's', which: 'inSingle' | 'inDouble'): string {
    let open: boolean
    if (prev === '' && next === '') open = !this[which]
    else if (isspace(prev) && next === '') open = true
    else if (ispunct(prev) && next === '') open = false
    else if (next === '') open = false
    else if (prev === '' && isspace(next)) open = false
    else if (isspace(prev) && isspace(next)) open = !this[which]
    else if (ispunct(prev) && isspace(next)) open = false
    else if (isspace(next)) open = false
    else if (prev === '' && ispunct(next)) open = false
    else if (isspace(prev) && ispunct(next)) open = true
    else if (ispunct(prev) && ispunct(next)) open = !this[which]
    else if (ispunct(next)) open = false
    else if (prev === '') open = true
    else if (isspace(prev)) open = true
    else if (ispunct(prev)) open = true
    else open = false
    this[which] = open
    return `&${open ? 'l' : 'r'}${quote}quo;`
  }

  private singleQuote(prev: string, text: string): [string, number] {
    if (text.length >= 2) {
      const t1 = lower(text[1])
      if (t1 === "'") return [this.quote(prev, text[2] ?? '', 'd', 'inDouble'), 1]
      if ((t1 === 's' || t1 === 't' || t1 === 'm' || t1 === 'd') && (text.length < 3 || wordBoundary(text[2]!))) return ['&rsquo;', 0]
      if (text.length >= 3) {
        const t2 = lower(text[2])
        if (((t1 === 'r' && t2 === 'e') || (t1 === 'l' && t2 === 'l') || (t1 === 'v' && t2 === 'e')) && (text.length < 4 || wordBoundary(text[3]!))) {
          return ['&rsquo;', 0]
        }
      }
    }
    return [this.quote(prev, text[1] ?? '', 's', 'inSingle'), 0]
  }

  private parens(_prev: string, text: string): [string, number] {
    const t1 = lower(text[1])
    const t2 = lower(text[2])
    if (text.length >= 3) {
      if (t1 === 'c' && t2 === ')') return ['&copy;', 2]
      if (t1 === 'r' && t2 === ')') return ['&reg;', 2]
      if (text.length >= 4 && t1 === 't' && t2 === 'm' && text[3] === ')') return ['&trade;', 3]
    }
    return [text[0]!, 0]
  }

  private dash(_prev: string, text: string): [string, number] {
    if (text.startsWith('---')) return ['&mdash;', 2]
    if (text.startsWith('--')) return ['&ndash;', 1]
    return ['-', 0]
  }

  private amp(prev: string, text: string): [string, number] {
    if (text.startsWith('&quot;')) return [this.quote(prev, text[6] ?? '', 'd', 'inDouble'), 5]
    if (text.startsWith('&#0;')) return ['', 3]
    return ['&', 0]
  }

  private period(_prev: string, text: string): [string, number] {
    if (text.startsWith('...')) return ['&hellip;', 2]
    if (text.startsWith('. . .')) return ['&hellip;', 4]
    return ['.', 0]
  }

  private backtick(prev: string, text: string): [string, number] {
    if (text.startsWith('``')) return [this.quote(prev, text[2] ?? '', 'd', 'inDouble'), 1]
    return ['`', 0]
  }

  private doubleQuote(prev: string, text: string): [string, number] {
    return [this.quote(prev, text[1] ?? '', 'd', 'inDouble'), 0]
  }

  private leftAngle(_prev: string, text: string): [string, number] {
    const i = text.indexOf('>')
    if (i < 0) return [text, text.length - 1]
    return [text.slice(0, i + 1), i]
  }

  /// SmartypantsFractions: digits/digits at word boundaries become a
  /// superscript over a subscript.
  private number(prev: string, text: string): [string, number] {
    if (wordBoundary(prev) && prev !== '/' && text.length >= 3) {
      let numEnd = 0
      while (numEnd < text.length && isdigit(text[numEnd]!)) numEnd++
      if (numEnd === 0) return [text[0]!, 0]
      let denStart = numEnd + 1
      if (text.length > numEnd + 1 && text[numEnd] === '⁄') denStart = numEnd + 1
      else if (text.length < numEnd + 2 || text[numEnd] !== '/') return [text[0]!, 0]
      let denEnd = denStart
      while (denEnd < text.length && isdigit(text[denEnd]!)) denEnd++
      if (denEnd === denStart) return [text[0]!, 0]
      if (text.length === denEnd || (wordBoundary(text[denEnd]!) && text[denEnd] !== '/')) {
        return [`<sup>${text.slice(0, numEnd)}</sup>&frasl;<sub>${text.slice(denStart, denEnd)}</sub>`, denEnd - 1]
      }
    }
    return [text[0]!, 0]
  }
}

// ---------------------------------------------------------------------------
// Summaries

/// Plain text of a post's opening, for previews and descriptions: the part
/// before `<!--more-->`, or else the first paragraph, stripped of markdown
/// as the Go site's Summary (internal/helpers.go) does with go-strip-markdown,
/// newlines as spaces and -- and --- as dashes. With [words], cut to that
/// many words, with an ellipsis if anything was cut.
export function summarize(markdown: string, words?: number): string {
  // A gallery's captions are not the post's opening; one that opens the
  // post leaves the paragraph after it.
  let md = markdown.replace(/\r\n/g, '\n')
  const withoutGalleries = md.replace(/^ {0,3}(`{3,}|~{3,})[ \t]*gallery[ \t]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*(?:\n|$)|(?![\s\S]))/gm, '')
  if (withoutGalleries !== md) md = withoutGalleries.replace(/^\s+/, '')
  const opening = md.includes('<!--more-->') ? md.split('<!--more-->')[0]! : md.split('\n\n')[0]!
  const summary = strip(opening).replace(/\n+/g, ' ').replaceAll('---', '\u2014').replaceAll('--', '\u2013').trim()
  if (words === undefined) return summary
  const all = summary.split(/\s+/).filter(Boolean)
  return all.length > words ? `${all.slice(0, words).join(' ')}\u2026` : summary
}

// RE2's \s and \S, which are ASCII only.
const S = '[\\t\\n\\f\\r ]'
const N = '[^\\t\\n\\f\\r ]'

/// github.com/writeas/go-strip-markdown v2.0.1, rule for rule, quirks
/// included (its "P1" patterns were meant as backreferences and match a
/// literal P1).
const STRIP: [RegExp, string][] = [
  [new RegExp(`^(${S}*)([*\\-+]|\\d\\.)${S}+`, 'gm'), '$1'],
  [/\n={2,}/g, '\n'],
  [/~~/g, ''],
  [/`{3}.*\n/g, ''],
  [/\*\*([^*]+)\*\*/g, '$1'],
  [/\*([^*]+)\*/g, '$1'],
  [/__([^_]+)__/g, '$1'],
  [/_([^_]+)_/g, '$1'],
  [/<(.*?)>/g, '$1'],
  [new RegExp(`^[=\\-]{2,}${S}*$`, 'g'), ''],
  [/\[\^.+?\](: .*?$)?/g, ''],
  [new RegExp(`${S}{0,2}\\[.*?\\]: .*?$`, 'g'), ''],
  [new RegExp(`!\\[(.*?)\\]${S}?[[(].*?[\\])]`, 'g'), '$1'],
  [/\[(.*?)\][[(].*?[\])]/g, '$1'],
  [new RegExp(`>${S}*`, 'g'), '  '],
  [new RegExp(`^${S}{1,2}\\[(.*?)\\]: (${N}+)( ".*?")?${S}*$`, 'g'), ''],
  [/^#{1,6}[\t\n\f\r ]*([^#]+)[\t\n\f\r ]*(#{1,6})?$/gm, '$1'],
  [new RegExp(`([*_]{1,3})(${N}.*?${N})?P1`, 'g'), '$2'],
  [/(`{3,})(.*?)?P1/gm, '$2'],
  [new RegExp(`^-{3,}${S}*$`, 'g'), ''],
  [/`(.+?)`/g, '$1'],
  [/\n{2,}/g, '\n\n'],
]

function strip(md: string): string {
  return STRIP.reduce((s, [re, to]) => s.replace(re, to), md)
}
