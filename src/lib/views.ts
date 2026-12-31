// What the public pages are given about posts: everything worked out on the
// server (dates as the Go templates printed them, word counts, summaries,
// rendered markdown), so the browser is sent no markdown and draws the same
// thing the server did.

/// What the line under a post's title is made from.
export type MetaView = {
  /// The date as Go printed a time.Time, for the datetime and title.
  dateTime: string
  /// The date as it is shown: 2026-01-02, in UTC.
  dateLabel: string
  words: number
  readMinutes: number
  published: boolean
  votesTotal: number
  votesUsers: number
  views: number
  score: number
  /// Dated within the last 7 and 30 days, for the admin's fire.
  fresh7: boolean
  fresh30: boolean
}

/// A post in a list; with its tags on the blog's own pages.
export type ListedView = { slug: string; title: string; meta: MetaView; summary: string; tags?: string[] }

/// A post's own page.
export type PostView = {
  id: string
  slug: string
  title: string
  meta: MetaView
  html: string
  tags: string[]
  published: boolean
  votesTotal: number
  votesUsers: number
  /// The date of the last edit when it is over a year ago, for the "may be
  /// out of date" notice; null otherwise.
  outOfDate: string | null
  /// How many the newsletter went to, shown to the admin; null if unsent.
  notified: number | null
}

/// What every page's head is built from (src/components/site.tsx, pageHead).
export type HeadView = {
  title?: string
  description?: string
  image?: string
  publishedTime?: string
  modifiedTime?: string
}
