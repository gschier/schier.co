// What the public pages are given about posts: everything worked out on the
// server (dates as the Go templates printed them, word counts, summaries,
// rendered markdown), so the browser is sent no markdown and draws the same
// thing the server did.

import type { Made } from '#/lib/made'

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
export type ListedView = {
  slug: string
  title: string
  meta: MetaView
  summary: string
  /// A small copy of its featured image, when it has one.
  thumb?: string
  tags?: string[]
}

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

/// A project on the timeline.
export type ListedProject = {
  slug: string
  title: string
  summary: string
  /// Its icon, for software that has one.
  icon?: string
  /// A small copy of its featured photo, when it has one.
  thumb?: string
  /// What else there is to say, each in a few words: when it was made where
  /// the year does not say it all, its status and its revenue.
  facts: string[]
}

/// The timeline at /projects.
export type TimelineView = {
  /// The category chosen, in lower case as its address has it; empty for
  /// all.
  category: string
  /// Every category there is, to choose from.
  categories: { slug: string; name: string }[]
  /// The newest first. An empty year is for those of no known date.
  years: { year: string; projects: ListedProject[] }[]
}

/// A project as a post links to it.
export type ProjectRef = { slug: string; title: string }

/// A project's own page. What it does not have is empty.
export type ProjectView = Made & {
  id: string
  slug: string
  title: string
  published: boolean
  status: string
  revenue: string
  categories: string[]
  website: string
  sourceUrl: string
  summary: string
  html: string
  /// Its featured image, when it is a small one to go beside the title.
  thumb?: string
}

/// What every page's head is built from (src/components/site.tsx, pageHead).
export type HeadView = {
  title?: string
  description?: string
  image?: string
  publishedTime?: string
  modifiedTime?: string
}
