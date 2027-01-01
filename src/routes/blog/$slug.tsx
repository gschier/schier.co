import { createFileRoute, redirect } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeader } from '@tanstack/react-start/server'
import { Article } from '#/components/article'
import { Cheers } from '#/components/cheers'
import { FullSubscriptionForm, NotFound, PostList, Site, Tags, adminLinks, pageHead, useSite } from '#/components/site'
import { articleInner } from '#/lib/html'
import { paletteOf } from '#/lib/palette'
import { isAdmin } from '#/server/admin'
import { sendStatus } from '#/server/newsletter'
import { notFoundData } from '#/server/pages'
import { countView, postBySlug, recommendedPosts } from '#/server/posts'
import { projectsAbout } from '#/server/projects'
import { cards, description, goTime, postView, socialImage } from '#/server/views'

// A post, what it is about that has a page of its own, its cheers and tags,
// the newsletter and three posts to read next, in the post's own colors when
// it has them. A reader's view is counted. Unlisted posts show here like any
// other; a draft shows only to the admin.

const getPost = createServerFn({ method: 'GET' })
  .validator((slug: string) => slug)
  .handler(async ({ data: slug }) => {
    const post = await postBySlug(slug)
    const admin = await isAdmin()
    if (!post || (!post.published && !admin)) return notFoundData()
    const sent = admin ? (await sendStatus(post)).send : null
    const [view, projects, recommended, image] = await Promise.all([
      postView(post, sent?.recipients ?? null),
      projectsAbout(post.id),
      recommendedPosts(post.id).then(cards),
      socialImage(post.image),
    ])
    // Counted after the page is on its way, as Go did in a goroutine.
    countView(post, getRequestHeader('user-agent') ?? '', admin).catch((error) => console.error(`posts: counting a view of ${post.slug} failed:`, error))
    return {
      post: view,
      projects,
      // The page's own colors, or null for the site's (src/routes/__root.tsx).
      palette: paletteOf(post.accent),
      recommended,
      head: {
        title: post.title,
        description: description(post),
        image,
        publishedTime: goTime(post.date),
        modifiedTime: goTime(post.updatedAt),
      },
    }
  })

export const Route = createFileRoute('/blog/$slug')({
  loader: ({ params }) => {
    // /blog/{slug}.html, as the very old static site had it.
    if (params.slug.endsWith('.html')) throw redirect({ href: `/blog/${encodeURIComponent(params.slug.slice(0, -5))}`, statusCode: 302 })
    return getPost({ data: params.slug })
  },
  head: (ctx) => pageHead(ctx.loaderData && 'head' in ctx.loaderData ? ctx.loaderData.head : {}, ctx),
  component: PostPage,
})

function PostPage() {
  const data = Route.useLoaderData()
  const { admin } = useSite()
  if ('notFound' in data) return <NotFound posts={data.posts} />
  const { post, projects, recommended } = data
  return (
    <Site>
      <div className="blog-post-container">
        <Article html={articleInner(post, admin, adminLinks.edit(post.id))} />
        {projects.length > 0 && (
          <p className="post-projects">
            {projects.length > 1 ? 'Projects: ' : 'Project: '}
            {projects.map(({ slug, title }, i) => (
              <span key={slug}>
                {i > 0 && ', '}
                <a href={`/projects/${slug}`}>{title}</a>
              </span>
            ))}
          </p>
        )}
        <Cheers post={post}>
          <Tags tags={post.tags} />
        </Cheers>
        <FullSubscriptionForm />
        <PostList posts={recommended} heading="Recommended Posts ✍🏻">
          <p className="more plain-links">
            <a href="/blog" title="See all blog posts">
              See All &raquo;
            </a>
          </p>
        </PostList>
      </div>
    </Site>
  )
}
