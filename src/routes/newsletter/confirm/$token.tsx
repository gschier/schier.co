import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { Site, pageHead } from '#/components/site'
import { confirm, confirmationFor } from '#/server/newsletter'
import { redirect, sameOrigin, textError } from '#/server/pages'

// The link in a confirmation email (BRIEF.md, Newsletter protection).
// Opening it changes nothing, so a mail scanner that follows links confirms
// no one: the page shows the address and a Confirm button, and the button's
// POST puts the address on the list and goes to /newsletter/confirmed. A
// link that was used, has expired or never was says so.

const getConfirmation = createServerFn({ method: 'GET' })
  .validator((token: string) => token)
  .handler(async ({ data: token }) => {
    const subscriber = await confirmationFor(token)
    return subscriber ? { email: subscriber.email } : { email: null }
  })

export const Route = createFileRoute('/newsletter/confirm/$token')({
  loader: ({ params }) => getConfirmation({ data: params.token }),
  head: (ctx) => {
    const head = pageHead({ title: 'Confirm your subscription' }, ctx)
    return { ...head, meta: [...head.meta, { name: 'robots', content: 'noindex' }] }
  },
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        if (!sameOrigin(request)) return textError(403, 'Forbidden')
        const subscriber = await confirm(params.token)
        // A link that does not work goes back to its page, which says so.
        return redirect(subscriber ? '/newsletter/confirmed' : new URL(request.url).pathname, 303)
      },
    },
  },
  component: Confirm,
})

function Confirm() {
  const { email } = Route.useLoaderData()
  return (
    <Site>
      <div className="container content">
        {email ? (
          <>
            <h1>Confirm your subscription</h1>
            <p>
              Subscribe <code>{email}</code> to the newsletter, to get an email when I publish a new post?
            </p>
            <form method="post">
              <button className="btn">Confirm</button>
            </form>
          </>
        ) : (
          <>
            <h1>This link no longer works</h1>
            <p>It was used already, or it is more than a week old. To subscribe, sign up again on the newsletter page.</p>
            <p>
              <a href="/newsletter">Newsletter &raquo;</a>
            </p>
          </>
        )}
        <p>
          <a href="/">&laquo; Home</a>
        </p>
      </div>
    </Site>
  )
}
