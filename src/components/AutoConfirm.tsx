import { useEffect, useRef, useState } from 'react'
import { CONFIRM_ACTION, TOKEN_FIELD, loadTurnstile } from '#/lib/turnstile'

/// Each attempt owns one widget and at most one POST. Unmounting or retrying
/// retires its callbacks, including late answers from a timed-out challenge.
export function AutoConfirm({ token, siteKey }: { token: string; siteKey: string }) {
  const [failed, setFailed] = useState(false)
  const container = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (failed) return
    let started = false
    let answered = false
    let timer: number
    let remove: (() => void) | undefined
    const controller = new AbortController()
    const { signal } = controller

    function fail() {
      if (signal.aborted || answered) return
      answered = true
      setFailed(true)
    }

    async function submit(response: string) {
      if (signal.aborted || answered) return
      answered = true
      clearTimeout(timer)
      const path = `/newsletter/confirm/${encodeURIComponent(token)}`
      timer = window.setTimeout(() => {
        controller.abort()
        setFailed(true)
      }, 15_000)
      try {
        const result = await fetch(path, {
          method: 'POST',
          body: new URLSearchParams({ [TOKEN_FIELD]: response }),
          redirect: 'error',
          signal,
        })
        if (signal.aborted) return
        if (result.status === 204) window.location.replace('/newsletter/confirmed')
        else if (result.status === 410) window.location.replace(path)
        else setFailed(true)
      } catch {
        if (!signal.aborted) setFailed(true)
      } finally {
        clearTimeout(timer)
      }
    }

    async function start() {
      if (started || document.visibilityState !== 'visible' || ('prerendering' in document && document.prerendering)) return
      started = true
      try {
        // Turnstile can read the page URL. Mask the email link before loading
        // it, without triggering a router navigation or storing the token.
        History.prototype.replaceState.call(history, history.state, '', '/newsletter/thanks')
        const api = await loadTurnstile()
        if (signal.aborted || !container.current) return
        timer = window.setTimeout(fail, 30_000)
        const id = api.render(container.current, {
          sitekey: siteKey,
          action: CONFIRM_ACTION,
          appearance: 'interaction-only',
          retry: 'never',
          'refresh-expired': 'never',
          'refresh-timeout': 'never',
          'before-interactive-callback': () => {
            if (answered || signal.aborted) return
            clearTimeout(timer)
            timer = window.setTimeout(fail, 300_000)
          },
          callback: submit,
          'timeout-callback': fail,
          'expired-callback': fail,
          'unsupported-callback': fail,
          'error-callback': () => {
            fail()
            return true
          },
        })
        remove = () => api.remove(id)
      } catch {
        fail()
      }
    }

    document.addEventListener('visibilitychange', start, { signal })
    document.addEventListener('prerenderingchange', start, { signal })
    void start()
    return () => {
      controller.abort()
      clearTimeout(timer)
      remove?.()
    }
  }, [failed, siteKey, token])

  return (
    <>
      <h1>{failed ? 'Could not confirm your subscription' : 'Confirming your subscription…'}</h1>
      {failed ? (
        <>
          <p role="alert">Verification failed. Check your connection or content blocker and try again.</p>
          <button type="button" className="btn" onClick={() => setFailed(false)}>
            Try again
          </button>
        </>
      ) : (
        <p role="status">If a verification check appears below, complete it to subscribe.</p>
      )}
      <div ref={container} />
      <noscript>JavaScript is required to confirm your subscription. Enable it and reopen the link in your email.</noscript>
    </>
  )
}
