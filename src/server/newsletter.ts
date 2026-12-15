// The newsletter: signing up and confirming, unsubscribing, bounces and
// complaints, and sending a post to every subscriber (BRIEF.md, Newsletter,
// and Newsletter protection). Pages, routes, the editor button and the MCP
// tools are built on these.
//
// Signing up makes a pending subscriber and sends one confirmation email;
// only a same-origin POST on the confirmation link's page (after Turnstile
// verification when configured) puts the address on the list. Confirmation
// emails are throttled per address, per client and
// site-wide, counted in newsletter_signups so restarts forget nothing.
// Pending signups not confirmed within a week are deleted, lazily, whenever
// the list is read or written.
//
// A post goes out once: a NewsletterSend row keyed post:{slug} is claimed
// before the first email and blocks a second send. Sends made by the Go
// site are keyed by the post's id, and block it too. As on the Go site, only
// a published post dated within the last day can be sent, and only to
// subscribers who are confirmed, not unsubscribed and not suppressed. With
// no real mailer (no RESEND_API_KEY) a send is refused rather than recorded
// as made; a dry run still works.

import { createHash, randomBytes } from 'node:crypto'
import type { BlogPost, NewsletterSend, NewsletterSubscriber, Prisma } from '#/generated/prisma/client'
import { db, newId } from '#/server/db'
import { confirmEmail, newPostEmail } from '#/server/emails'
import { mailConfigured, mailer, type Email } from '#/server/mail'

/// How old a post may be and still go out, as on the Go site.
export const MAX_POST_AGE_MS = 24 * 60 * 60 * 1000

/// How long a confirmation link works, and a pending signup is kept.
export const PENDING_MS = 7 * 24 * 60 * 60 * 1000
/// At most one confirmation email to an address in this long.
export const PER_ADDRESS_MS = 24 * 60 * 60 * 1000
/// At most this many confirmation emails an hour for one client, and for
/// the whole site.
export const PER_CLIENT_PER_HOUR = 5
export const SITE_PER_HOUR = 20
const HOUR_MS = 60 * 60 * 1000

/// Why a send is refused when email goes nowhere.
export const MAIL_OFF = 'Email is not set up on this site (RESEND_API_KEY is not set), so a send would reach nobody. A dry run still works.'

/// The NewsletterSend key that marks [slug] as sent.
export const sendKey = (slug: string) => `post:${slug}`

/// Who a newsletter goes to: confirmed, not unsubscribed, not suppressed.
export const RECIPIENTS = { pending: false, unsubscribed: false, suppressedAt: null } satisfies Prisma.NewsletterSubscriberWhereInput

/// Whether [s] would get the newsletter.
export const isRecipient = (s: NewsletterSubscriber) => !s.pending && !s.unsubscribed && !s.suppressedAt

const isUniqueViolation = (error: unknown) => (error as { code?: string } | null)?.code === 'P2002'

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

type Client = Prisma.TransactionClient | typeof db

const findByEmail = (email: string, client: Client = db) => client.newsletterSubscriber.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })

/// The subscriber whose address is [email], in any case.
export const subscriberByEmail = (email: string) => findByEmail(email.trim())

/// An address for the log: the first letter of the mailbox and the domain.
export const masked = (email: string) => {
  const at = email.lastIndexOf('@')
  return at > 0 ? `${email[0]}***${email.slice(at)}` : '***'
}

// ---------------------------------------------------------------------------
// Addresses

const LOCAL = /^[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+$/u
const LABEL = /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?$/u

/// [input] as one plausible email address, trimmed, or null: at most 254
/// characters, one @, a mailbox of at most 64 of the characters an address
/// may hold unquoted, and a domain of two or more labels whose last is not
/// a number. Nothing that could end a header or name a second address
/// (control characters, spaces, commas, semicolons, angle brackets, quotes)
/// gets through. Case is kept as typed; addresses match in any case.
export function validAddress(input: string): string | null {
  const email = input.trim()
  if (email.length < 3 || email.length > 254) return null
  const at = email.indexOf('@')
  if (at < 1 || at !== email.lastIndexOf('@')) return null
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (local.length > 64 || !LOCAL.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null
  const labels = domain.split('.')
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l)) || /^\d+$/.test(labels[labels.length - 1])) return null
  return email
}

/// A name as given, without control characters, at most 100 characters.
const cleanName = (name: string) => name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 100)

// ---------------------------------------------------------------------------
// Expiry

/// Deletes pending signups whose latest confirmation email is a week old,
/// but not suppressed ones (their confirmation bounced or was reported),
/// which are kept so the address is never mailed again; forgets week-old
/// confirmation tokens of anyone else (someone who unsubscribed and asked
/// again); and drops week-old rows of the signup log. Called whenever the
/// list is read or written; it costs three small queries.
export async function expire(now = Date.now()): Promise<void> {
  const cutoff = new Date(now - PENDING_MS)
  await db.newsletterSubscriber.deleteMany({
    where: { pending: true, suppressedAt: null, OR: [{ confirmSentAt: { lt: cutoff } }, { confirmSentAt: null, createdAt: { lt: cutoff } }] },
  })
  await db.newsletterSubscriber.updateMany({ where: { pending: false, confirmToken: { not: null }, confirmSentAt: { lt: cutoff } }, data: { confirmToken: null } })
  await db.newsletterSignup.deleteMany({ where: { createdAt: { lt: cutoff } } })
}

// ---------------------------------------------------------------------------
// Signing up

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

/// Why a confirmation email was not sent: the address is on the list
/// already or suppressed, or a throttle held it.
export type Held = '' | 'subscribed' | 'suppressed' | 'address' | 'client' | 'site'

export type Requested = {
  /// Whether a confirmation email was due and handed to the mailer.
  sent: boolean
  held: Held
}

/// Any number will do, as long as nothing else in the database takes the
/// same advisory lock.
const SIGNUP_LOCK = 720_812_001

/// Asks to subscribe [email] (already through validAddress), from the
/// client at [client]: a new address becomes a pending subscriber, and a
/// pending one or one that unsubscribed is sent a fresh confirmation link,
/// unless a throttle holds it. An address already on the list, or
/// suppressed, is sent nothing. Whatever happens, the form answers the same.
/// Signups are taken one at a time (an advisory lock), so the throttles
/// hold under a burst.
export async function requestSubscription(email: string, options: { name?: string; client?: string } = {}): Promise<Requested> {
  const address = validAddress(email)
  if (!address) throw new Error('An email address is required')
  const client = (options.client || 'unknown').slice(0, 100)
  const key = address.toLowerCase()
  await expire()

  const token = randomBytes(32).toString('base64url')
  const plan = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${SIGNUP_LOCK})`)
    const now = Date.now()
    const existing = await findByEmail(address, tx)
    const sentSince = (since: number, where: Prisma.NewsletterSignupWhereInput) =>
      tx.newsletterSignup.count({ where: { ...where, sent: true, createdAt: { gte: new Date(since) } } })

    let held: Held = ''
    if (existing?.suppressedAt) held = 'suppressed'
    else if (existing && isRecipient(existing)) held = 'subscribed'
    else if ((await sentSince(now - PER_ADDRESS_MS, { email: key })) > 0) held = 'address'
    else if ((await sentSince(now - HOUR_MS, { client })) >= PER_CLIENT_PER_HOUR) held = 'client'
    else if ((await sentSince(now - HOUR_MS, {})) >= SITE_PER_HOUR) held = 'site'

    await tx.newsletterSignup.create({ data: { email: key, client, sent: !held, held } })
    if (held) return { held, subscriber: existing }

    const confirm = { confirmToken: hashToken(token), confirmSentAt: new Date(now) }
    const subscriber = existing
      ? await tx.newsletterSubscriber.update({ where: { id: existing.id }, data: confirm })
      : await tx.newsletterSubscriber.create({ data: { id: newId('sub_'), email: address, name: cleanName(options.name ?? ''), pending: true, ...confirm } })
    return { held, subscriber }
  })

  if (plan.held) {
    console.log(`newsletter: no confirmation email to ${masked(address)} from ${client}: held (${plan.held})`)
    return { sent: false, held: plan.held }
  }
  try {
    await mailer().send({ to: plan.subscriber!.email, ...confirmEmail(token) })
  } catch (error) {
    // Counted all the same, so a failing mailer cannot be used to retry
    // past the throttle.
    console.error(`newsletter: confirmation email to ${plan.subscriber!.id} failed: ${reason(error)}`)
  }
  return { sent: true, held: '' }
}

/// The subscriber a confirmation link [token] is for, while it works.
export async function confirmationFor(token: string): Promise<NewsletterSubscriber | null> {
  if (!token || token.length > 200) return null
  await expire()
  return db.newsletterSubscriber.findFirst({ where: { confirmToken: hashToken(token), confirmSentAt: { gte: new Date(Date.now() - PENDING_MS) } } })
}

/// Puts the subscriber of confirmation link [token] on the list (subscribed
/// again, if they had unsubscribed) and forgets the token, returning them;
/// null if the link does not work, or no longer does.
export async function confirm(token: string): Promise<NewsletterSubscriber | null> {
  const subscriber = await confirmationFor(token)
  if (!subscriber) return null
  const { count } = await db.newsletterSubscriber.updateMany({
    where: { id: subscriber.id, confirmToken: subscriber.confirmToken },
    data: { pending: false, unsubscribed: false, confirmedAt: new Date(), confirmToken: null },
  })
  if (!count) return null
  console.log(`newsletter: ${subscriber.id} confirmed`)
  return db.newsletterSubscriber.findUnique({ where: { id: subscriber.id } })
}

// ---------------------------------------------------------------------------
// Unsubscribing, bounces and complaints

/// The subscriber [id], for the unsubscribe page; null if there is none.
export function subscriberById(id: string): Promise<NewsletterSubscriber | null> {
  if (!id || id.length > 25) return Promise.resolve(null)
  return db.newsletterSubscriber.findUnique({ where: { id } })
}

/// Unsubscribes the subscriber [id], returning them (for the address the
/// page shows), or null if there is no such subscriber.
export async function unsubscribe(id: string): Promise<NewsletterSubscriber | null> {
  const subscriber = await subscriberById(id)
  if (!subscriber) return null
  if (subscriber.unsubscribed) return subscriber
  return db.newsletterSubscriber.update({ where: { id }, data: { unsubscribed: true } })
}

/// Sends no more mail to [email]: a hard bounce or a complaint, with why.
/// The first reason and time are kept. An address with no row (a pending
/// signup deleted after its week, whose confirmation is reported late) gets
/// a suppressed one, so it is not sent a confirmation again. Returns whether
/// there was such a subscriber already.
export async function suppress(email: string, why: string): Promise<boolean> {
  const address = validAddress(email)
  if (!address) return false
  const subscriber = await findByEmail(address)
  if (!subscriber) {
    try {
      const made = await db.newsletterSubscriber.create({ data: { id: newId('sub_'), email: address, name: '', pending: true, suppressedAt: new Date(), suppressedReason: why } })
      console.log(`newsletter: ${made.id} suppressed (no subscriber before): ${why}`)
    } catch (error) {
      // Made at the same moment by another event or a signup: suppress that.
      if (!isUniqueViolation(error)) throw error
      return suppress(address, why)
    }
    return false
  }
  // Only where none is recorded yet, so two events at once keep the first.
  const { count } = await db.newsletterSubscriber.updateMany({ where: { id: subscriber.id, suppressedAt: null }, data: { suppressedAt: new Date(), suppressedReason: why } })
  if (count) console.log(`newsletter: ${subscriber.id} suppressed: ${why}`)
  return true
}

/// Counts a temporary bounce for [email], and does nothing else.
export async function softBounce(email: string): Promise<boolean> {
  const subscriber = await findByEmail(email.trim())
  if (!subscriber) return false
  await db.newsletterSubscriber.update({ where: { id: subscriber.id }, data: { softBounces: { increment: 1 } } })
  return true
}

// ---------------------------------------------------------------------------
// The list

/// Every subscriber, newest first, pending, unsubscribed and suppressed
/// ones included (the newsletter page's list for the admin).
export async function listSubscribers(): Promise<NewsletterSubscriber[]> {
  await expire()
  return db.newsletterSubscriber.findMany({ orderBy: { createdAt: 'desc' } })
}

export type Counts = {
  /// On the list: who a send goes to.
  confirmed: number
  /// Signed up, not yet confirmed.
  pending: number
  /// Unsubscribed (and not suppressed).
  unsubscribed: number
  /// A hard bounce or a complaint.
  suppressed: number
}

/// The list, counted by state; each subscriber is in one count.
export async function subscriberCounts(): Promise<Counts> {
  await expire()
  const count = (where: Prisma.NewsletterSubscriberWhereInput) => db.newsletterSubscriber.count({ where })
  const [confirmed, pending, unsubscribed, suppressed] = await Promise.all([
    count(RECIPIENTS),
    count({ pending: true, unsubscribed: false, suppressedAt: null }),
    count({ unsubscribed: true, suppressedAt: null }),
    count({ suppressedAt: { not: null } }),
  ])
  return { confirmed, pending, unsubscribed, suppressed }
}

/// Why [address] cannot get a test send, or null if it can.
export async function testSendRefusal(address: string): Promise<string | null> {
  const subscriber = await findByEmail(address.trim())
  if (!subscriber) return `No subscriber has the address ${address.trim()}`
  if (subscriber.unsubscribed) return `${subscriber.email} has unsubscribed`
  if (subscriber.suppressedAt) return `${subscriber.email} is suppressed (${subscriber.suppressedReason || 'a bounce or complaint'})`
  if (subscriber.pending) return `${subscriber.email} has not confirmed`
  return null
}

// ---------------------------------------------------------------------------
// Sending

type Sendable = Pick<BlogPost, 'id' | 'slug' | 'published' | 'date'>

/// The send that already took [post] out, by this site's key or the Go site's.
function findSend(post: Sendable): Promise<NewsletterSend | null> {
  return db.newsletterSend.findFirst({ where: { key: { in: [sendKey(post.slug), post.id] } }, orderBy: { createdAt: 'asc' } })
}

/// Why [post] cannot be sent, or null if it can, ignoring earlier sends.
function refusal(post: Sendable, now = Date.now()): string | null {
  if (!post.published) return `"${post.slug}" is not published`
  if (now - post.date.getTime() > MAX_POST_AGE_MS) return `"${post.slug}" is dated more than a day ago (${post.date.toISOString()}); only a new post goes to the newsletter`
  return null
}

const alreadySent = (post: Sendable, send: NewsletterSend) =>
  `The newsletter already went out for "${post.slug}" (${send.id}, ${send.createdAt.toISOString()}, ${send.recipients} recipients)`

export type SendStatus = {
  /// The send that took the post out, if there was one.
  send: NewsletterSend | null
  canSend: boolean
  /// Why it cannot be sent, when it cannot.
  reason: string | null
}

/// Whether [post] can go to the newsletter, for the editor's button. Mail
/// not being set up is not counted here, since a dry run still works; see
/// mailConfigured and MAIL_OFF.
export async function sendStatus(post: Sendable): Promise<SendStatus> {
  const send = await findSend(post)
  const why = send ? alreadySent(post, send) : refusal(post)
  return { send, canSend: !why, reason: why }
}

export type SendOptions = {
  /// Render and count, but send and record nothing.
  dryRun?: boolean
  /// A test send to this one subscriber's address only. It is recorded
  /// under a TEST: key, as the Go site did, and does not block the real send.
  to?: string
}

export type SendResult = {
  /// Emails sent, or with dryRun, emails that would be.
  recipients: number
  failed: number
  /// The email as the first recipient gets it; null with no recipients.
  sample: Email | null
  dryRun: boolean
}

/// Sends the post [slug] to every confirmed subscriber who has not
/// unsubscribed and is not suppressed, one at a time. A failed email is
/// logged and the rest go on; if every one fails, nothing is recorded so the
/// send can be tried again. Refused, but for a dry run, when email goes
/// nowhere.
export async function sendPost(slug: string, options: SendOptions = {}): Promise<SendResult> {
  const dryRun = !!options.dryRun
  const post = await db.blogPost.findUnique({ where: { slug } })
  if (!post) throw new Error(`No post has the slug "${slug}"`)
  const refused = refusal(post)
  if (refused) throw new Error(refused)
  if (!dryRun && !mailConfigured()) throw new Error(MAIL_OFF)
  await expire()

  let key = sendKey(post.slug)
  let subscribers: NewsletterSubscriber[]
  if (options.to) {
    const why = await testSendRefusal(options.to)
    if (why) throw new Error(why)
    const subscriber = (await findByEmail(options.to.trim()))!
    subscribers = [subscriber]
    key = `TEST:${subscriber.email}:${Math.floor(Date.now() / 1000)}:${key}`
  } else {
    const send = await findSend(post)
    if (send) throw new Error(alreadySent(post, send))
    subscribers = await db.newsletterSubscriber.findMany({ where: RECIPIENTS, orderBy: { createdAt: 'asc' } })
  }

  const render = (subscriber: NewsletterSubscriber): Email => ({ to: subscriber.email, ...newPostEmail(post, subscriber) })
  const sample = subscribers.length ? render(subscribers[0]) : null
  if (dryRun) return { recipients: subscribers.length, failed: 0, sample, dryRun }

  // Claim the key before the first email, so two sends at once cannot both
  // go out: the second fails on the unique key.
  let claim: NewsletterSend
  try {
    claim = await db.newsletterSend.create({ data: { id: newId('snd_'), key, description: post.title, recipients: 0 } })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    const send = await findSend(post)
    throw new Error(send ? alreadySent(post, send) : `The newsletter for "${post.slug}" is already being sent`)
  }

  const m = mailer()
  let sent = 0
  let failed = 0
  let firstFailure = ''
  for (const subscriber of subscribers) {
    try {
      await m.send(render(subscriber))
      sent++
    } catch (error) {
      failed++
      firstFailure ||= reason(error)
      console.error(`newsletter: "${post.slug}" to ${subscriber.id} failed: ${reason(error)}`)
    }
  }

  if (sent === 0 && failed > 0) {
    await db.newsletterSend.delete({ where: { id: claim.id } })
    throw new Error(`Every email for "${post.slug}" failed (${failed}), so nothing was recorded and it can be sent again. The first failure: ${firstFailure}`)
  }
  await db.newsletterSend.update({ where: { id: claim.id }, data: { recipients: sent } })
  console.log(`newsletter: sent "${post.slug}" to ${sent} of ${subscribers.length} subscribers, ${failed} failed`)
  return { recipients: sent, failed, sample, dryRun }
}
