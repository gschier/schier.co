import { createFileRoute } from '@tanstack/react-router'
import { Site, pageHead } from '#/components/site'

// Where the Confirm button lands (BRIEF.md, Newsletter protection). There
// is no welcome email; this page is the welcome.
export const Route = createFileRoute('/newsletter/confirmed')({
  head: (ctx) => {
    const head = pageHead({ title: 'Subscribed' }, ctx)
    return { ...head, meta: [...head.meta, { name: 'robots', content: 'noindex' }] }
  },
  component: () => (
    <Site>
      <div className="container content">
        <h1>Subscribed!</h1>
        <p>Thanks for subscribing. I will send you an email when I publish a new post.</p>
        <p>
          <a href="/">&laquo; Home</a>
        </p>
      </div>
    </Site>
  ),
})
