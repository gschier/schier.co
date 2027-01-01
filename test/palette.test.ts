// A post's own colors (src/lib/palette.ts; BRIEF.md, Mono and post colors):
//   node --test test/palette.test.ts
//
// What is taken for an accent, and that the palette made from any of them
// reads well: every hue, pale to dark and gray to vivid, on the page and on
// a code block's ground, light and dark. How an accent is saved, kept and
// restored is in test/accent.test.ts.

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { RUST, cleanAccent, contrast, paletteOf } from '../src/lib/palette.ts'

/// A palette's colors in one theme, from its light-dark() pairs.
function shown(accent: string, theme: 'light' | 'dark') {
  const palette = paletteOf(accent)
  assert.ok(palette, accent)
  return Object.fromEntries(
    Object.entries(palette).map(([name, value]) => {
      const pair = /^light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)$/.exec(value)
      assert.ok(pair, `${accent} ${name}: ${value}`)
      return [name.slice(2), pair[theme === 'light' ? 1 : 2]!]
    }),
  )
}

/// The site's own palette, as the stylesheet has it.
function site(theme: 'light' | 'dark') {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  return Object.fromEntries([...css.matchAll(/^ {2}--(paper|ink|quiet|line|rule|plate|link): light-dark\((#\w{6}), (#\w{6})\);/gm)].map((m) => [m[1]!, m[theme === 'light' ? 2 : 3]!]))
}

test('an accent is #rrggbb or nothing', () => {
  assert.equal(cleanAccent(''), '')
  assert.equal(cleanAccent('  '), '')
  assert.equal(cleanAccent(' #3B6EA5 '), '#3b6ea5')
  for (const bad of ['3b6ea5', '#abc', '#12345g', '#1234567', 'red', 'rgb(1, 2, 3)', '#000000; } body { display: none', 'light-dark(#000000, #ffffff)']) {
    assert.equal(cleanAccent(bad), null, bad)
    assert.equal(paletteOf(bad), null, bad)
  }
  assert.equal(paletteOf(''), null, 'none is the site’s own')
})

test('the contrast sum is WCAG’s', () => {
  assert.equal(contrast('#000000', '#ffffff'), 21)
  assert.equal(contrast('#777777', '#777777'), 1)
  assert.equal(contrast('#767676', '#ffffff').toFixed(2), '4.54')
})

test('any accent gives a page that reads well, light and dark', () => {
  const level = ['00', '40', '80', 'c0', 'ff']
  const accents = level.flatMap((r) => level.flatMap((g) => level.map((b) => `#${r}${g}${b}`)))
  for (const accent of [...accents, RUST]) {
    for (const theme of ['light', 'dark'] as const) {
      const c = shown(accent, theme)
      for (const [text, least] of [['ink', 10], ['quiet', 4.5], ['link', 4.5]] as const) {
        for (const ground of ['paper', 'plate'] as const) {
          const got = contrast(c[text]!, c[ground]!)
          assert.ok(got >= least, `${accent} ${theme}: ${text} on ${ground} is ${got.toFixed(2)} to 1`)
        }
      }
      assert.ok(contrast(c.rule!, c.paper!) >= 2.5, `${accent} ${theme}: the underline is lost`)
    }
  }
})

test('the tints are as slight as the site’s own, and gray for a gray', () => {
  const spread = (hex: string) => {
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
    return Math.max(...channels) - Math.min(...channels)
  }
  for (const accent of ['#0033ff', '#00c853', '#ff00aa', '#ffd400', RUST]) {
    for (const theme of ['light', 'dark'] as const) {
      const c = shown(accent, theme)
      assert.ok(spread(c.paper!) > 1 && spread(c.paper!) <= 14, `${accent} ${theme}: paper ${c.paper}`)
      assert.ok(Math.abs(contrast(c.ink!, c.paper!) - contrast(site(theme).ink!, site(theme).paper!)) < 1.2, `${accent} ${theme}: as clear as the site`)
    }
  }
  assert.ok(spread(shown('#808080', 'light').paper!) <= 1)
})

// The app makes the same palettes for itself (native/SchierKit, Accent.swift)
// and its tests read the same file. After changing what an accent makes,
// write it again with UPDATE_PALETTES=1 and change the app to match.
test('the palettes are the ones the app makes too', () => {
  const file = new URL('./palettes.json', import.meta.url)
  const level = ['00', '55', 'aa', 'ff']
  const accents = [RUST, '#3b6ea5', '#8a5a2b', '#97c39f', '#164abe', ...level.flatMap((r) => level.flatMap((g) => level.map((b) => `#${r}${g}${b}`)))]
  const made = Object.fromEntries(accents.map((accent) => [accent, paletteOf(accent)]))
  if (process.env.UPDATE_PALETTES) writeFileSync(file, `{\n${accents.map((accent) => `  ${JSON.stringify(accent)}: ${JSON.stringify(made[accent])}`).join(',\n')}\n}\n`)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), made)
})

test('an accent that reads well as it is stays as it was chosen', () => {
  assert.equal(shown('#164abe', 'light').link, '#164abe')
  assert.equal(shown('#285c3e', 'light').link, '#285c3e')
  assert.equal(shown('#97c39f', 'dark').link, '#97c39f')
  assert.equal(shown(RUST, 'light').link, site('light').link)
})
