// What the app in native/ writes, as the site shows it:
//   node --test test/native.test.ts
//
// The app keeps its own documents and writes them as Markdown
// (native/SchierKit, MarkdownWriter). contract.json, beside its tests, holds
// documents, the Markdown it writes for each and how each block should
// look; here the site's own renderer draws that Markdown and what comes out
// is compared, so a change to either side that the other does not follow
// fails. native/README.md says how to write the file again. CONTRACT names
// another file, for the app's larger random runs.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import rehypeParse from 'rehype-parse'
import { unified } from 'unified'
import { APP_PAGE, appPage } from '../scripts/app-page.mjs'
import { root, scratch, site } from './help.ts'

type Block = { kind: string; level?: number; text: string; marks?: string; links?: string[]; of?: string }
type Case = { name: string; markdown: string; blocks: Block[] }
type El = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: El[] }

const cases = JSON.parse(readFileSync(process.env.CONTRACT ?? `${root}native/SchierKit/Tests/SchierKitTests/Fixtures/contract.json`, 'utf8')) as Case[]

let s: Awaited<ReturnType<typeof scratch>>
let app: Awaited<ReturnType<typeof site>>
let markdown: typeof import('../src/server/markdown.ts')

before(async () => {
  s = await scratch('native')
  app = await site(s.url)
  markdown = await app.load('/src/server/markdown.ts')
})
after(async () => {
  await app?.close()
  await s?.drop()
})

const BOLD = 1
const ITALIC = 2
const CODE = 4

/// The blocks of rendered [html], each as the app describes its own.
function blocksOf(html: string): Block[] {
  const tree = unified().use(rehypeParse, { fragment: true }).parse(html) as unknown as El
  const out: Block[] = []

  function inline(nodes: El[]) {
    let text = ''
    let marks = ''
    const links: string[] = []
    const visit = (node: El, style: number) => {
      if (node.type === 'text') {
        text += node.value
        marks += String(style).repeat([...node.value!].length)
        return
      }
      if (node.type !== 'element') return
      if (node.tagName === 'br') {
        text += ' '
        marks += '0'
        return
      }
      if (node.tagName === 'a') links.push(String(node.properties?.href))
      const more = node.tagName === 'strong' ? BOLD : node.tagName === 'em' ? ITALIC : node.tagName === 'code' ? CODE : 0
      assert.ok(['a', 'strong', 'em', 'code', 'sup', 'sub'].includes(node.tagName!), `<${node.tagName}> in the text`)
      for (const child of node.children ?? []) visit(child, style | more)
    }
    for (const node of nodes) visit(node, 0)
    return { text, marks, links }
  }

  const content = (node: El) => (node.children ?? []).filter((c) => !(c.type === 'text' && !c.value!.trim()))
  const all = (node: El): string => (node.type === 'text' ? node.value! : (node.children ?? []).map(all).join(''))

  function list(node: El, level: number) {
    for (const li of content(node)) {
      const own = li.children!.filter((c) => c.tagName !== 'ul' && c.tagName !== 'ol')
      assert.ok(!own.some((c) => c.tagName === 'p'), 'a loose list')
      out.push({ kind: node.tagName!, level, ...inline(own) })
      for (const child of li.children!) if (child.tagName === 'ul' || child.tagName === 'ol') list(child, level + 1)
    }
  }

  for (const node of content(tree)) {
    if (node.type === 'comment') {
      assert.equal(node.value, 'more')
      out.push({ kind: 'more', text: '' })
      continue
    }
    const kids = content(node)
    switch (node.tagName) {
      case 'p': {
        const only = kids[0]
        if (kids.length === 1 && only?.tagName === 'img') out.push({ kind: 'image', text: String(only.properties?.alt ?? ''), of: String(only.properties?.src) })
        else out.push({ kind: 'p', ...inline(node.children!) })
        break
      }
      case 'h2':
      case 'h3':
        out.push({ kind: node.tagName, ...inline(node.children!) })
        break
      case 'blockquote':
        for (const p of kids) {
          assert.equal(p.tagName, 'p')
          out.push({ kind: 'quote', ...inline(p.children!) })
        }
        break
      case 'ul':
      case 'ol':
        list(node, 0)
        break
      case 'pre':
        out.push({ kind: 'code', text: all(node) })
        break
      case 'hr':
        out.push({ kind: 'hr', text: '' })
        break
      case 'div':
        if ((node.properties?.className as string[] | undefined)?.includes('gallery')) {
          const all: El[] = []
          const find = (el: El, tag: string) => {
            if (el.tagName === tag) all.push(el)
            for (const child of el.children ?? []) find(child, tag)
          }
          find(node, 'img')
          // Each caption as it is read, under its photo and for who cannot see it.
          out.push({ kind: 'gallery', text: all.map((img) => String(img.properties?.alt ?? '')).join(' | '), links: all.map((img) => String(img.properties?.src)) })
          break
        }
        assert.ok(node.properties?.dataWidget, 'a <div> that is not a widget')
        assert.equal(node.properties?.dataWidgetError, undefined)
        out.push({ kind: 'widget', text: String(node.properties.dataWidgetProps), of: String(node.properties.dataWidget) })
        break
      default:
        assert.fail(`<${node.tagName ?? node.type}> among the blocks`)
    }
  }
  return out
}

/// Text and its marks with what the site's typography changes left out
/// (quotes, dashes, dots), spaces made one and unstyled, and none at either
/// end or against nothing.
function plain(block: Block) {
  const chars = [...block.text]
  const marks = block.marks ?? ''
  let text = ''
  let kept = ''
  chars.forEach((ch, i) => {
    const mark = marks[i] ?? '0'
    if (/["'“”‘’`\-–—.…/⁄\u200b]/.test(ch)) return
    if (/\s/.test(ch)) {
      if (text && !text.endsWith(' ')) {
        text += ' '
        kept += ' '
      }
      return
    }
    text += ch
    kept += mark.repeat(ch.length)
  })
  return { text: text.trimEnd(), marks: kept.trimEnd() }
}

test('the site shows every document the app writes as the app shows it', async (t) => {
  assert.ok(cases.length > 20)
  let wrong = 0
  for (const c of cases) {
    try {
      const seen = blocksOf(await markdown.renderMarkdown(c.markdown))
      // A video is drawn as an <img> without what the site knows of it.
      const wanted = c.blocks.map((b) => (b.kind.startsWith('video') ? { ...b, kind: 'image' } : b))
      assert.deepEqual(
        seen.map((b) => [b.kind, b.level]),
        wanted.map((b) => [b.kind, b.level]),
      )
      for (const [i, want] of wanted.entries()) {
        const got = seen[i]!
        if (want.kind === 'code') assert.equal(got.text.replace(/\n$/, ''), want.text.replace(/\n$/, ''))
        else if (want.kind === 'widget') {
          assert.equal(got.of, want.of)
          for (const line of want.text.split('\n').slice(1, -1)) {
            const [, key, value] = /^([^:]+): (.*)$/.exec(line)!
            assert.equal(String(JSON.parse(got.text)[key!]), value)
          }
        } else {
          assert.deepEqual(plain(got), plain(want))
          assert.deepEqual((got.links ?? []).map(decodeURI), (want.links ?? []).map(decodeURI))
        }
      }
    } catch (error) {
      wrong++
      if (wrong <= 12) t.diagnostic(`${c.name}\n${c.markdown}\n${(await markdown.renderMarkdown(c.markdown)).slice(0, 600)}\n${(error as Error).message}`)
    }
  }
  assert.equal(wrong, 0, `${wrong} of ${cases.length} look different on the site`)
})

test("the app's galleries are the web editor's, to the letter", async () => {
  const { findGalleries, galleryFence, parseGallery } = await app.load<typeof import('../src/lib/gallery.ts')>('/src/lib/gallery.ts')
  let seen = 0
  for (const c of cases) {
    const wanted = c.blocks.filter((b) => b.kind === 'gallery')
    const found = findGalleries(c.markdown)
    assert.equal(found.length, wanted.length, c.name)
    for (const [i, fence] of found.entries()) {
      const { items, problems } = parseGallery(fence.body)
      assert.deepEqual(problems, [])
      assert.equal(items.map((item) => item.alt).join(' | '), wanted[i]!.text)
      assert.equal(galleryFence(items), c.markdown.slice(fence.from, fence.to))
      seen++
    }
  }
  if (!process.env.CONTRACT) assert.ok(seen >= 2)
})

test("the app's reader and preview run the site's own code over a post's photos", async () => {
  const page = await appPage()
  assert.equal(readFileSync(APP_PAGE, 'utf8'), page, 'run node scripts/app-page.mjs')
  // It is put in the page between script tags (PreviewPage.html).
  assert.doesNotMatch(page, /<\/script|<!--|^import |^export /m)
})

test('the app makes the address from a title that the site would', async () => {
  const { slugify } = await app.load<typeof import('../src/server/postActions.ts')>('/src/server/postActions.ts')
  const slugs = JSON.parse(readFileSync(`${root}native/SchierKit/Tests/SchierKitTests/Fixtures/slugs.json`, 'utf8')) as Record<string, string>
  for (const [title, slug] of Object.entries(slugs)) assert.equal(slugify(title), slug, title)
})

test('the summary ends where the app puts its break', () => {
  const c = cases.find((x) => x.name === 'a divider and the end of the summary')
  if (c) assert.equal(markdown.summarize(c.markdown), 'The opening.')
})
