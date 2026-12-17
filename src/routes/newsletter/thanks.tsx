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
        <p>Click the link in my email to finish signing up for the newsletter.</p>
        <p>
          <a href="/">&laquo; Home</a>
        </p>
      </div>
    </Site>
  ),
})
