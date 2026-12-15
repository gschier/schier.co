import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { AutoConfirm } from '#/components/AutoConfirm'
import { Site, pageHead } from '#/components/site'
import { CONFIRM_ACTION, TOKEN_FIELD } from '#/lib/turnstile'
import { confirm, confirmationFor } from '#/server/newsletter'
import { clientAddress, fromOwnPage, redirect, textError } from '#/server/pages'
import { turnstileOn, turnstileReady, turnstileSiteKey, verifyTurnstile } from '#/server/turnstile'

// A link scanner can load this page without subscribing anyone. Only the
// POST can consume a link. Keep the path out of referrers and social tags.
const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'strict-origin' }

const getConfirmation = createServerFn({ method: 'GET' })
  .validator((token: string) => token)
  .handler(async ({ data: token }) => {
    const subscriber = await confirmationFor(token)
    if (!subscriber) return { mode: 'invalid' } as const
    if (!turnstileOn()) return { mode: 'manual', email: subscriber.email } as const
    const siteKey = turnstileSiteKey()
    if (!siteKey || !turnstileReady()) return { mode: 'unavailable' } as const
    return { mode: 'automatic', siteKey } as const
  })

export const Route = createFileRoute('/newsletter/confirm/$token')({
  loader: ({ params }) => getConfirmation({ data: params.token }),
  headers: () => privateHeaders,
  head: ({ matches }) => {
    const head = pageHead({ title: 'Confirm your subscription' }, { matches, match: { pathname: '/newsletter' } })
    return { ...head, meta: [...head.meta, { name: 'robots', content: 'noindex' }] }
  },
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        if (!fromOwnPage(request)) return textError(403, 'Forbidden')
        const automatic = turnstileOn()
        if (automatic) {
          const fields = await request.formData().catch(() => null)
          const token = fields?.get(TOKEN_FIELD)
          const verdict = await verifyTurnstile(typeof token === 'string' ? token : null, clientAddress(request), CONFIRM_ACTION)
          if (!verdict.ok) return textError(403, 'Verification failed. Please try again.')
        }
        const subscriber = await confirm(params.token)
        // The automatic page handles navigation so it can retry network errors.
        if (automatic) return new Response(null, { status: subscriber ? 204 : 410, headers: privateHeaders })
        // A link that does not work goes back to its page, which says so.
        return redirect(subscriber ? '/newsletter/confirmed' : new URL(request.url).pathname, 303)
      },
    },
  },
  component: Confirm,
})

function Confirm() {
  const data = Route.useLoaderData()
  const { token } = Route.useParams()
  return (
    <Site>
      <div className="container content">
        {data.mode === 'automatic' && <AutoConfirm key={token} token={token} siteKey={data.siteKey} />}
        {data.mode === 'unavailable' && (
          <>
            <h1>Confirmation is temporarily unavailable</h1>
            <p role="alert">Please open the link in your email again later.</p>
            <a href="">Try again</a>
          </>
        )}
        {data.mode === 'manual' && (
          <>
            <h1>Confirm your subscription</h1>
            <p>
              Subscribe <code>{data.email}</code> to the newsletter, to get an email when I publish a new post?
            </p>
            <form method="post">
              <button className="btn">Confirm</button>
            </form>
          </>
        )}
        {data.mode === 'invalid' && (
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
