// The public site's frame and shared pieces: the header, the footer, the
// light and dark switch, lists of posts, tags, the subscription forms and
// the 404 page, drawn as BRIEF.md, Mono and post colors, has them. What they
// do is the Go site's (its templates/layouts and templates/partials).

import { getRouteApi, useLocation } from '@tanstack/react-router'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { svgs, type IconName } from '#/lib/icons'
import { hotVotes, sanitizeTitle } from '#/lib/html'
import { loadTurnstile } from '#/lib/turnstile'
import type { HeadView, ListedView } from '#/lib/views'

/// Where the admin's links go. The admin pages live under /admin (BRIEF.md,
/// Admin and auth); these are the Go site's edit, drafts and new links
/// pointed there, and its logout link as it was. A project is edited, and its
/// versions are, where a post's are: the id says which it is.
export const adminLinks = {
  drafts: '/admin',
  newPost: '/admin/new',
  edit: (id: string) => `/admin/edit/${encodeURIComponent(id)}`,
  versions: (id: string) => `/admin/versions/${encodeURIComponent(id)}`,
  projects: '/admin/projects',
  newProject: '/admin/projects/new',
  logout: '/logout',
}

const ANALYTICS = 'https://analytics.schier.co/analytics/site_RPutoRaXSMBFj6hyzV'

const DEFAULT_DESCRIPTION = 'Thoughts on software, technology, and life.'

const rootApi = getRouteApi('__root__')

/// What the root route knows of this visit: whether it is the admin's, the
/// site's address for absolute links, and Turnstile's site key, if set.
export function useSite(): { admin: boolean; baseUrl: string; turnstileSiteKey: string | null } {
  return rootApi.useLoaderData()
}

// ---------------------------------------------------------------------------
// Head

type HeadContext = { matches: { loaderData?: unknown }[]; match: { pathname: string } }

/// A page's <title> and meta, as templates/layouts/wrapper.html set them
/// from pageTitle, pageDescription, pageImage and the published and
/// modified times.
export function pageHead(view: HeadView, { matches, match }: HeadContext) {
  const baseUrl = (matches[0]?.loaderData as { baseUrl?: string } | undefined)?.baseUrl ?? ''
  // An index route's pathname ends in a slash (/blog/tags/); Go's had none.
  const path = match.pathname.length > 1 ? match.pathname.replace(/\/+$/, '') : match.pathname
  const pageUrl = baseUrl + encodeURI(decodeURI(path))
  const title = view.title ? sanitizeTitle(view.title) : ''
  const description = view.description ?? DEFAULT_DESCRIPTION
  const meta: Record<string, string>[] = [
    { title: title ? `${title} – Gregory Schier` : 'Gregory Schier' },
    { name: 'description', content: description },
  ]
  if (view.publishedTime) meta.push({ property: 'article:published_time', content: view.publishedTime })
  if (view.modifiedTime) {
    meta.push({ property: 'article:modified_time', content: view.modifiedTime })
    meta.push({ property: 'og:updated_time', content: view.modifiedTime })
  }
  meta.push(
    { property: 'og:url', content: pageUrl },
    { property: 'og:title', content: title || 'Gregory Schier' },
    { property: 'og:description', content: description },
    { name: 'twitter:card', content: view.image ? 'summary_large_image' : 'summary' },
    // The site's own images (/media/...) are made absolute, as a card reader
    // cannot resolve a path against the page.
    { property: 'og:image', content: view.image ? (view.image.startsWith('/') && !view.image.startsWith('//') ? baseUrl + view.image : view.image) : `${baseUrl}/static/images/social/default.png` },
  )
  return {
    meta,
    links: [
      { rel: 'canonical', href: pageUrl },
      { rel: 'alternate', type: 'application/rss+xml', title: 'Gregory Schier', href: '/rss.xml' },
      { rel: 'feed', type: 'application/rss+xml', title: 'Gregory Schier', href: '/rss.xml' },
    ],
  }
}

// ---------------------------------------------------------------------------
// Light and dark

declare global {
  interface Window {
    setTheme?: (theme: 'light' | 'dark') => void
  }
}

/// Run before the page is drawn: the theme chosen with the switch, else the
/// system's, set on <html> (the stylesheet's [theme="dark"]). With none
/// chosen the page follows the system as it changes; choosing what the
/// system already shows goes back to following it. Going back can bring a
/// page up just as it was left, so the choice is read again then.
export const THEME_SCRIPT = `(function () {
  var html = document.documentElement;
  var query = window.matchMedia('(prefers-color-scheme: dark)');
  var chosen = null;
  function system() { return query.matches ? 'dark' : 'light'; }
  function show() {
    html.setAttribute('theme', chosen || system());
    window.dispatchEvent(new Event('themechange'));
  }
  function read() {
    try { chosen = localStorage.getItem('theme'); } catch (e) {}
    if (chosen !== 'light' && chosen !== 'dark') chosen = null;
    show();
  }
  window.setTheme = function (theme) {
    chosen = theme === system() ? null : theme;
    try {
      if (chosen) localStorage.setItem('theme', chosen);
      else localStorage.removeItem('theme');
    } catch (e) {}
    show();
  };
  read();
  query.addEventListener('change', show);
  window.addEventListener('pageshow', read);
})();`

/// The half-dark disc in the header, switching between light and dark.
function ThemeSwitch() {
  const [dark, setDark] = useState(false)
  useEffect(() => {
    const read = () => setDark(document.documentElement.getAttribute('theme') === 'dark')
    read()
    window.addEventListener('themechange', read)
    return () => window.removeEventListener('themechange', read)
  }, [])
  return (
    <button type="button" className="site-head__theme" aria-label="Dark theme" aria-pressed={dark} onClick={() => window.setTheme?.(dark ? 'light' : 'dark')}>
      <svg viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r="7.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M9 1.75a7.25 7.25 0 0 1 0 14.5z" fill="currentColor" />
      </svg>
    </button>
  )
}

// ---------------------------------------------------------------------------
// Frame

/// An inline SVG from public/static/images.
export function Icon({ name }: { name: IconName }) {
  const [, attrs = '', inner = ''] = /^\s*<svg([^>]*)>([\s\S]*)<\/svg>\s*$/.exec(svgs[name]) ?? []
  return <svg {...svgAttributes(attrs)} dangerouslySetInnerHTML={{ __html: inner }} />
}

function svgAttributes(attrs: string): Record<string, string> {
  const props: Record<string, string> = {}
  for (const [, name, value] of attrs.matchAll(/([\w:-]+)="([^"]*)"/g)) {
    const key =
      name === 'class' ? 'className' : name === 'xmlns:xlink' ? 'xmlnsXlink' : /^(aria|data)-/.test(name!) ? name! : name!.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())
    props[key] = value!
  }
  return props
}

/// The site's name and its sections. On the home page the name is the
/// page's heading.
function Header() {
  const path = useLocation({ select: (l) => l.pathname })
  const search = path === '/blog/search'
  const link = (href: string, name: string, here: boolean) => (
    <a href={href} aria-current={here ? (path === href ? 'page' : 'true') : undefined}>
      {name}
    </a>
  )
  return (
    <header className="site-head">
      {path === '/' ? (
        <h1 className="site-head__home">Gregory Schier</h1>
      ) : (
        <a href="/" className="site-head__home">
          Gregory Schier
        </a>
      )}
      <nav className="plain-links" aria-label="Site">
        {link('/blog/page/1', 'Writing', !search && /^\/blog(\/|$)/.test(path))}
        {link('/projects', 'Projects', /^\/projects(\/|$)/.test(path))}
        {link('/blog/search', 'Search', search)}
      </nav>
      <ThemeSwitch />
    </header>
  )
}

function Footer() {
  const { admin, baseUrl } = useSite()
  const pageUrl = baseUrl + useLocation({ select: (l) => l.pathname })
  return (
    <footer className="site-foot">
      <nav className="plain-links" aria-label="Elsewhere">
        <a href="/newsletter">Newsletter</a>
        <a href="/blog/rss.xml">RSS</a>
        <a href="https://github.com/gschier" rel="noopener">
          GitHub
        </a>
        <a href="https://mastodon.social/@gschier" rel="me">
          Mastodon
        </a>
        <a href="https://twitter.com/GregorySchier" rel="noopener">
          Twitter
        </a>
      </nav>
      <p>&copy; Greg Schier</p>
      {admin && (
        <div className="notice notice--warning">
          <a href={adminLinks.logout} className="btn btn--sm btn--warning">
            Logout
          </a>{' '}
          <a href={ANALYTICS} className="btn btn--sm btn--warning">
            Analytics
          </a>{' '}
          <a href={pageUrl}>{pageUrl}</a>
        </div>
      )}
    </footer>
  )
}

/// Every page: the header, the page and the footer.
export function Site({ children }: { children: ReactNode }) {
  return (
    <div className="site-page">
      <Header />
      <main>{children}</main>
      <Footer />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Posts

export function Tags({ tags }: { tags: string[] }) {
  return (
    <div className="tags plain-links">
      {tags.filter(Boolean).map((tag) => (
        <a key={tag} href={`/blog/tags/${tag}`}>
          {tag}
        </a>
      ))}
    </div>
  )
}

/// One line of a list, a post's or a project's: its title, what it is about,
/// what else there is to say of it ([children]), and its featured image,
/// small, at the right. Without one the words have the whole width. A
/// project's [icon] is beside its title.
export function Entry({ href, title, summary, icon, thumb, children }: { href: string; title: string; summary: string; icon?: string; thumb?: string; children?: ReactNode }) {
  return (
    <li className={thumb && 'has-thumb'}>
      <div>
        <h3 className="plain-links">
          <a href={href}>
            {icon && <img className="post-list__icon" src={icon} width={22} height={22} alt="" />}
            {title}
          </a>
        </h3>
        {summary && <p>{summary}</p>}
        {children}
      </div>
      {/* The title is the link; this is the same one for a thumb. */}
      {thumb && (
        <a href={href} className="thumb" tabIndex={-1} aria-hidden="true">
          <img src={thumb} width={96} height={96} alt="" loading="lazy" decoding="async" />
        </a>
      )}
    </li>
  )
}

/// A list of posts under a quiet heading: each one's title, what it is about
/// and its date, and for the admin its votes and views.
export function PostList({ posts, heading, children }: { posts: ListedView[]; heading?: string; children?: ReactNode }) {
  const { admin } = useSite()
  return (
    <section className="post-list">
      {heading && <h2>{heading}</h2>}
      <ol>
        {posts.map(({ slug, title, summary, thumb, tags, meta }) => (
          <Entry key={slug} href={`/blog/${slug}`} title={title} summary={summary} thumb={thumb}>
            {tags && <Tags tags={tags} />}
            {admin && (
              <p className="post-list__counts" title={`${meta.score} score`}>
                {meta.votesTotal} votes{hotVotes(meta) && ' 🔥'}, {meta.views} views
              </p>
            )}
            <time dateTime={meta.dateTime} title={meta.dateTime}>
              {meta.dateLabel}
            </time>
          </Entry>
        ))}
      </ol>
      {children}
    </section>
  )
}

/// The top of one of the admin's lists: the way to the other, and to a new
/// one of these.
export function AdminHead({ title, other, create }: { title: string; other: { href: string; name: string }; create: { href: string; name: string } }) {
  return (
    <div className="row-spaced admin__head">
      <h1>{title}</h1>
      <div className="row-spaced">
        <a href={other.href}>{other.name}</a>
        <a href={create.href} className="btn">
          {create.name}
        </a>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Newsletter

/// The username field is a trap
/// for bots, moved off the page by the stylesheet. With a Turnstile site key
/// (BRIEF.md, Newsletter protection), Cloudflare's challenge runs in the
/// form, unseen unless it needs a click; its script is fetched only once the
/// form is focused or scrolled near, so a page does not load it up front.
/// Subscribing before the challenge has answered waits for it, then sends.
export function SubscriptionForm() {
  const { turnstileSiteKey: siteKey } = useSite()
  const form = useRef<HTMLFormElement>(null)
  const challenge = useRef<HTMLDivElement>(null)
  const state = useRef({ started: false, token: '', waiting: false, failed: false })

  const send = () => {
    state.current.waiting = false
    form.current?.requestSubmit()
  }

  const start = () => {
    const s = state.current
    if (!siteKey || s.started || !challenge.current) return
    s.started = true
    loadTurnstile()
      .then((turnstile) =>
        turnstile.render(challenge.current!, {
          sitekey: siteKey,
          appearance: 'interaction-only',
          callback: (token: string) => {
            s.token = token
            s.failed = false
            if (s.waiting) send()
          },
          'expired-callback': () => (s.token = ''),
          // A form whose challenge failed, now or before Subscribe is
          // pressed, is sent anyway: the server says what went wrong rather
          // than the button doing nothing.
          'error-callback': () => {
            s.token = ''
            s.failed = true
            if (s.waiting) form.current?.submit()
          },
        }),
      )
      .catch(() => {
        s.started = false
        if (s.waiting) form.current?.submit()
      })
  }

  useEffect(() => {
    if (!siteKey || !form.current || typeof IntersectionObserver === 'undefined') return
    const near = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        near.disconnect()
        start()
      },
      { rootMargin: '200px' },
    )
    near.observe(form.current)
    return () => near.disconnect()
    // start reads only refs and siteKey.
  }, [siteKey])

  const submit = (e: FormEvent) => {
    if (!siteKey || state.current.token || state.current.failed) return
    e.preventDefault()
    state.current.waiting = true
    start()
  }

  return (
    <form ref={form} action="/forms/newsletter/subscribe" method="post" className="subscription-form" onFocus={start} onSubmit={submit}>
      <div className="button-input">
        <input id="subscription-email" name="email" type="email" placeholder="me@example.com" />
        <input id="subscription-username" name="username" type="text" placeholder="username" />
        <button className="btn">Subscribe</button>
      </div>
      {siteKey && <div ref={challenge} />}
    </form>
  )
}

const HIDDEN_FOR = 1209600000 // two weeks

const hiddenRecently = () => {
  try {
    const time = parseInt(localStorage.schierSubHide)
    return !isNaN(time) && Date.now() - time < HIDDEN_FOR
  } catch {
    return false
  }
}

/// Hides the form at once, before the page is drawn, for someone who closed
/// it in the last two weeks, as the Go partial's inline script did.
const HIDE_SCRIPT = `(function () { try { var t = parseInt(localStorage.schierSubHide); if (!isNaN(t) && Date.now() - t < ${HIDDEN_FOR}) document.currentScript.parentNode.style.display = 'none'; } catch (e) {} })();`

/// The boxed invitation to subscribe, which a reader can close for two weeks.
export function FullSubscriptionForm() {
  const [hidden, setHidden] = useState(false)
  useEffect(() => setHidden(hiddenRecently()), [])
  const hide = () => {
    localStorage.schierSubHide = String(Date.now())
    setHidden(true)
  }
  return (
    <div className="subscribe" style={hidden ? { display: 'none' } : undefined} suppressHydrationWarning>
      <script dangerouslySetInnerHTML={{ __html: HIDE_SCRIPT }} />
      <label htmlFor="subscription-email">
        Subscribe for musings on <strong>indie dev, software, and life</strong> 💌
      </label>
      <SubscriptionForm />
      <button type="button" className="subscribe__hide" aria-label="Hide subscription form" title="Hide subscription form" onClick={hide}>
        &times;
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Not found

/// The 404 page, with recent posts to go to instead.
export function NotFound({ posts }: { posts: ListedView[] }) {
  return (
    <Site>
      <div className="content">
        <h1>Page Not Found</h1>
        <p>
          I'm sorry, this page doesn't exist. Want to go <a href="/">back Home?</a>
        </p>
      </div>
      <PostList posts={posts} heading="Or, perhaps you were looking for a recent blog post." />
    </Site>
  )
}
