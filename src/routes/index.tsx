import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { FullSubscriptionForm, PostList, Site, pageHead } from '#/components/site'
import { recentPosts } from '#/server/posts'
import { card } from '#/server/views'

// The home page: who Greg is, the five
// newest posts and the newsletter.

const getHome = createServerFn({ method: 'GET' }).handler(async () => (await recentPosts(5)).map(card))

export const Route = createFileRoute('/')({
  loader: () => getHome(),
  head: (ctx) => pageHead({}, ctx),
  component: Home,
})

function Home() {
  const posts = Route.useLoaderData()
  return (
    <Site>
      <div className="content">
        <p>
          I've spent over 15 years making a living building software like <a href="https://yaak.app">Yaak</a>. Now I'm taking a chance on doing the same in my workshop, building keyboards, truck campers, and whatever else comes to mind.
        </p>
      </div>
      <PostList posts={posts} heading="Blog Posts 👇🏼">
        <p className="more plain-links">
          <a href="/blog" title="See all blog posts">
            See All &raquo;
          </a>
        </p>
      </PostList>
      <FullSubscriptionForm />
    </Site>
  )
}
