// A page of posts by year, for /blog/page/{n} and /blog/tags/{tag}.

import { PostList, Site, adminLinks, useSite } from '#/components/site'
import type { ListedView } from '#/lib/views'

export type BlogListData = { posts: ListedView[]; tag: string; page: number; previous: number; next: number }

/// The title and description Go's routeBlogPosts gave a list.
export function listHead(tag: string, page: number) {
  let title = 'Blog'
  let description = 'An archive of blog posts'
  if (tag) {
    description += ` for tag ${tag}`
    title += ` ${tag} Tag`
  }
  if (page > 1) {
    description += ` (page ${page})`
    title += ` (Page ${page})`
  }
  return { title, description }
}

const yearOf = (post: ListedView) => post.meta.dateLabel.slice(0, 4)

export function BlogList({ posts, tag, page, previous, next }: BlogListData) {
  const { admin } = useSite()
  // Newest first, so a year's posts are together.
  const years = [...new Set(posts.map(yearOf))]
  return (
    <Site>
      <div className="content">
        <h1>{tag ? `Posts in ${tag}` : page === 1 ? 'Welcome to the Blog!' : `Page ${page}`}</h1>
        {!tag && page === 1 && (
          <>
            <p>This is where I write about life, programming, and other interests.</p>
            <p>
              Browse recent posts below, view <a href="/blog/tags">Tags</a>, or subscribe via <a href="/newsletter">Newsletter</a> or <a href="/rss.xml">RSS</a>.
            </p>
            {admin && (
              <div className="notice notice--warning">
                <a href={adminLinks.drafts} className="btn btn--warning btn--sm">
                  Drafts
                </a>{' '}
                <a href={adminLinks.newPost} className="btn btn--warning btn--sm">
                  Create New
                </a>
              </div>
            )}
          </>
        )}
        {posts.length === 0 && <p>No posts found 🧐</p>}
      </div>

      {years.map((year) => (
        <PostList key={year} posts={posts.filter((post) => yearOf(post) === year)} heading={year} />
      ))}

      <nav className="pagination plain-links" aria-label="Pages">
        <span>{previous !== page && <a href={`/blog/page/${previous}`}>&laquo; Previous</a>}</span>
        <span className="pagination__page">Page {page}</span>
        <span>{next !== page && <a href={`/blog/page/${next}`}>Next &raquo;</a>}</span>
      </nav>
    </Site>
  )
}
