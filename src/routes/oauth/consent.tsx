import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { Site, pageHead } from '#/components/site'
import { answerConsent, consentShown, openConsent } from '#/server/oauth'

// Where the owner allows an app into the admin MCP, or does not
// (src/server/oauth.ts, BRIEF.md, OAuth for the MCP). Signed out, it is
// /login first and back here. Opening it changes nothing; Allow and Deny
// are the form's POST, and both go back to the app.

const getConsent = createServerFn({ method: 'GET' }).handler(async () => consentShown())

export const Route = createFileRoute('/oauth/consent')({
  loader: () => getConsent(),
  // Never kept, never in another site's frame, and its address (the app's
  // request) never told to another site. Not no-referrer, which would have
  // the browser send the form with no Origin.
  headers: () => ({
    'cache-control': 'no-store',
    'content-security-policy': "frame-ancestors 'none'",
    'x-frame-options': 'DENY',
    'referrer-policy': 'same-origin',
  }),
  head: (ctx) => {
    const head = pageHead({ title: 'Connect an app' }, ctx)
    return { ...head, meta: [...head.meta, { name: 'robots', content: 'noindex' }] }
  },
  server: {
    handlers: {
      GET: async ({ request, next }) => (await openConsent(request)) ?? next(),
      POST: ({ request }) => answerConsent(request),
    },
  },
  component: Consent,
})

function Consent() {
  const ask = Route.useLoaderData()
  return (
    <Site>
      <div className="container content">
        {ask ? (
          <>
            <h1>Connect an app</h1>
            <p>
              <strong>{ask.app}</strong> wants to manage this site as <code>{ask.email}</code>.
            </p>
            <p>If you allow it, for {ask.days} days it can:</p>
            <ul>
              <li>Read every post, drafts included</li>
              <li>Write, publish, unlist and delete posts</li>
              <li>Upload photos and videos</li>
              <li>Send posts to the newsletter and see how many people get it</li>
            </ul>
            <p>
              You will be sent to <strong>{ask.destination}</strong>
              {ask.local && ', an app on this computer'}:
              <br />
              <code className="oauth-destination">{ask.redirectUri}</code>
            </p>
            <p>The app chose its own name, so allow it only if you just asked to connect it and that address is where it should be.</p>
            <form method="post">
              <input type="hidden" name="csrf" value={ask.csrf} />
              <div className="form-actions">
                <button className="btn btn--gray" name="decision" value="deny">
                  Deny
                </button>
                <button className="btn" name="decision" value="allow">
                  Allow
                </button>
              </div>
            </form>
          </>
        ) : (
          <>
            <h1>Nothing to connect</h1>
            <p>Start again from the app you want to connect.</p>
          </>
        )}
      </div>
    </Site>
  )
}
