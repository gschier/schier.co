export const CONFIRM_ACTION = 'newsletter-confirm'
export const TOKEN_FIELD = 'cf-turnstile-response'

export type Turnstile = {
  render: (container: HTMLElement, options: Record<string, unknown>) => string
  remove: (id: string) => void
}

let loading: Promise<Turnstile> | null = null

/// Share the script across forms. A failed or stalled load can be retried.
export function loadTurnstile(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const api = () => (window as { turnstile?: Turnstile }).turnstile
    if (api()) return resolve(api()!)
    const script = document.createElement('script')
    const fail = () => {
      clearTimeout(timer)
      script.remove()
      reject(new Error('Turnstile did not load'))
    }
    const timer = window.setTimeout(fail, 15_000)
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.onerror = fail
    script.onload = () => {
      clearTimeout(timer)
      const loaded = api()
      if (loaded) resolve(loaded)
      else fail()
    }
    document.head.appendChild(script)
  }).catch((error) => {
    loading = null
    throw error
  })
  return loading
}
