import { createFileRoute } from '@tanstack/react-router'
import { Site, pageHead } from '#/components/site'

// Where signing up lands (templates/pages/page/thanks.html). It says the
// same whatever became of the address, so the form tells no one whether an
// address is on the list.
export const Route = createFileRoute('/newsletter/thanks')({
  head: (ctx) => pageHead({ title: 'Check your email', description: 'Confirm your subscription to the newsletter' }, ctx),
  component: () => (
    <Site>
      <div className="container content">
        <h1>Check your email</h1>
        <p>If that address can be subscribed, an email with a link to confirm is on its way. Nothing happens until you open it and press Confirm.</p>
        <p>
          <a href="/">&laquo; Home</a>
        </p>
      </div>
    </Site>
  ),
})
