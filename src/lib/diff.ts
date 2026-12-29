// What changed from one text to another, for a person to read: line by line,
// and within a line that was only edited, word by word. The app has the same
// in native/SchierKit/Sources/SchierKit/TextDiff.swift, and test/diff.json
// is checked by both.

export type Part = { kind: 'same' | 'removed' | 'added'; text: string }

export type DiffRow =
  | Part
  /// One line, edited.
  | { kind: 'changed'; parts: Part[] }
  /// Lines that are the same in both, left out.
  | { kind: 'skipped'; lines: number }

/// The most comparisons made before a stretch is called replaced whole.
const MOST = 4_000_000

/// Lines kept around a change.
const AROUND = 2

/// The longest run of steps from [a] to [b] that keeps what they share, in
/// order.
function steps(a: string[], b: string[]): Part[] {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const from = a.slice(start, a.length - end)
  const to = b.slice(start, b.length - end)
  const part = (kind: Part['kind']) => (text: string): Part => ({ kind, text })
  const out = a.slice(0, start).map(part('same'))

  const n = from.length
  const m = to.length
  if (n * m > MOST || !n || !m) {
    out.push(...from.map(part('removed')), ...to.map(part('added')))
  } else {
    // How much the rest of each shares, from every pair of places.
    const width = m + 1
    const shared = new Uint32Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--) shared[i * width + j] = from[i] === to[j] ? shared[(i + 1) * width + j + 1]! + 1 : Math.max(shared[(i + 1) * width + j]!, shared[i * width + j + 1]!)
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && from[i] === to[j]) {
        out.push({ kind: 'same', text: from[i]! })
        i++
        j++
      } else if (i < n && (j === m || shared[(i + 1) * width + j]! >= shared[i * width + j + 1]!)) out.push({ kind: 'removed', text: from[i++]! })
      else out.push({ kind: 'added', text: to[j++]! })
    }
  }
  out.push(...a.slice(a.length - end).map(part('same')))
  return out
}

/// Words, the space between them, and marks, each on its own.
const words = (line: string) => line.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? []

/// [from] edited into [to], or null when they share too little to be the
/// same line.
function edited(from: string, to: string): Part[] | null {
  const parts = steps(words(from), words(to))
  const kept = parts.reduce((n, p) => n + (p.kind === 'same' && p.text.trim() ? p.text.length : 0), 0)
  if (kept * 5 < Math.max(from.length, to.length) * 2) return null
  // Neighbours of a kind are one.
  const out: Part[] = []
  for (const p of parts) {
    const last = out[out.length - 1]
    if (last?.kind === p.kind) last.text += p.text
    else out.push({ ...p })
  }
  return out
}

/// What changed from [from] to [to], with long runs of the same left out.
export function diff(from: string, to: string): DiffRow[] {
  const rows: DiffRow[] = []
  let removed: string[] = []
  let added: string[] = []
  const settle = () => {
    // Lines taken out and put in at one place are paired in order.
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      const [was, is] = [removed[i], added[i]]
      const parts = was !== undefined && is !== undefined ? edited(was, is) : null
      if (parts) rows.push({ kind: 'changed', parts })
      else {
        if (was !== undefined) rows.push({ kind: 'removed', text: was })
        if (is !== undefined) rows.push({ kind: 'added', text: is })
      }
    }
    removed = []
    added = []
  }
  for (const step of steps(from.split('\n'), to.split('\n'))) {
    if (step.kind === 'removed') removed.push(step.text)
    else if (step.kind === 'added') added.push(step.text)
    else {
      settle()
      rows.push(step)
    }
  }
  settle()

  const near = rows.map(() => false)
  rows.forEach((row, i) => {
    if (row.kind !== 'same') for (let k = Math.max(0, i - AROUND); k <= Math.min(rows.length - 1, i + AROUND); k++) near[k] = true
  })
  const out: DiffRow[] = []
  rows.forEach((row, i) => {
    const last = out[out.length - 1]
    if (near[i]) out.push(row)
    else if (last?.kind === 'skipped') last.lines++
    else out.push({ kind: 'skipped', lines: 1 })
  })
  return out
}
