// When a project was made (BRIEF.md, Things I've made), which is not when it
// was written down or published. Shared by the site, its editor and the MCP;
// the app has the same rules (native/SchierKit, Made.swift), and both are
// tested against test/made.json.
//
// A date is only as exact as is known: 2022, 2022-12 or 2022-12-24, kept as
// that text. Nothing is filled in, and one not known at all is empty.

export type Made = {
  started: string
  /// When it was finished, where it took a while; empty otherwise.
  ended: string
  ongoing: boolean
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/// Whether [text] is a year, a month or a day there is.
function isPartial(text: string): boolean {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(text)
  if (!m || Number(m[1]) < 1900 || Number(m[1]) > 2100) return false
  if (!m[2]) return true
  const date = new Date(`${m[1]}-${m[2]}-${m[3] ?? '01'}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text)
}

/// Why [made] cannot be when something was made, or null.
export function madeProblem({ started, ended, ongoing }: Made): string | null {
  for (const text of [started, ended]) {
    if (text && !isPartial(text)) return `"${text}" is not a date; give a year, a month or a day, as in 2022, 2022-12 or 2022-12-24, or nothing when it is not known`
  }
  if (ended && ongoing) return 'What is ongoing has not ended; give one or the other'
  if (ended && !started) return 'It has an end and no start; when only one is known, give it as the start'
  // As far as both are known: 2022-05 to 2022 is in order.
  const known = Math.min(started.length, ended.length)
  if (ended && ended.slice(0, known) < started.slice(0, known)) return 'It ends before it starts'
  return null
}

function one(text: string): string {
  const [year, month, day] = text.split('-')
  if (!month) return year!
  return `${MONTHS[Number(month) - 1]} ${day ? `${Number(day)}, ` : ''}${year}`
}

/// When it was made, as a person says it: 2022, Dec 2022, 2014–2019, Mar
/// 2014 – Jul 2019, 2023–now. Ongoing alone when its start is not known, and
/// empty when nothing is.
export function madeLabel({ started, ended, ongoing }: Made): string {
  if (!started) return ongoing ? 'Ongoing' : ''
  const end = ongoing ? 'now' : ended && ended !== started ? one(ended) : ''
  if (!end) return one(started)
  const isPlain = started.length === 4 && ended.length <= 4
  return one(started) + (isPlain ? '–' : ' – ') + end
}

/// The year it goes under, its start's; empty when that is not known.
export const yearMade = ({ started }: Pick<Made, 'started'>) => started.slice(0, 4)

/// Orders by when a thing was made, the newest first, by its start. In one
/// year those whose month is known come first, and after every year those of
/// no known date. Zero is a tie, for the caller to settle.
export function compareMade(a: Pick<Made, 'started'>, b: Pick<Made, 'started'>): number {
  return a.started === b.started ? 0 : a.started < b.started ? 1 : -1
}
