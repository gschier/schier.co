import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { NotFound, Site, pageHead } from '#/components/site'
import { subscriberById, unsubscribe } from '#/server/newsletter'
import { notFoundData, redirect, sameOrigin, textError } from '#/server/pages'

// The unsubscribe link in every newsletter email, old ones included
// (BRIEF.md, Newsletter protection). Opening it changes nothing, so a mail
// scanner that follows links unsubscribes no one: the page shows the
// address and an Unsubscribe button, whose POST unsubscribes and comes back
// here to say so. The same address takes a mail app's one-click POST
// (List-Unsubscribe-Post: List-Unsubscribe=One-Click, RFC 8058), which
// comes from the mail provider's servers, with no Origin. An id that is no
// subscriber's gets the 404 page.

const getSubscriber = createServerFn({ method: 'GET' })
  .validator((id: string) => id)
  .handler(async ({ data: id }) => {
    const subscriber = await subscriberById(id)
    if (!subscriber) return notFoundData()
    return { email: subscriber.email, unsubscribed: subscriber.unsubscribed }
  })

export const Route = createFileRoute('/newsletter/unsubscribe/$id')({
  loader: ({ params }) => getSubscriber({ data: params.id }),
  head: (ctx) => {
    const head = pageHead(ctx.loaderData && 'email' in ctx.loaderData ? { title: ctx.loaderData.unsubscribed ? 'Unsubscribed' : 'Unsubscribe' } : {}, ctx)
    return { ...head, meta: [...head.meta, { name: 'robots', content: 'noindex' }] }
  },
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const body = await request.text().catch(() => '')
        const oneClick = new URLSearchParams(body).get('List-Unsubscribe') === 'One-Click'
        if (!oneClick && !sameOrigin(request)) return textError(403, 'Forbidden')
        const subscriber = await unsubscribe(params.id)
        if (!subscriber) return textError(404, 'Not found')
        console.log(`newsletter: ${subscriber.id} unsubscribed${oneClick ? ' (one-click)' : ''}`)
        if (oneClick) return new Response('Unsubscribed\n', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })
        return redirect(new URL(request.url).pathname, 303)
      },
    },
  },
  component: Unsubscribe,
})

function Unsubscribe() {
  const data = Route.useLoaderData()
  if ('notFound' in data) return <NotFound posts={data.posts} />
  return (
    <Site>
      <div className="container content">
        {data.unsubscribed ? (
          <>
            <h1>Unsubscribed</h1>
            <p>
              You will no longer receive newsletter emails to <code>{data.email}</code> 🙂
            </p>
          </>
        ) : (
          <>
            <h1>Unsubscribe</h1>
            <p>
              Stop sending newsletter emails to <code>{data.email}</code>?
            </p>
            <form method="post">
              <button className="btn">Unsubscribe</button>
            </form>
          </>
        )}
        <p>
          <a href="/">&laquo; Home</a>
        </p>
      </div>
    </Site>
  )
}
