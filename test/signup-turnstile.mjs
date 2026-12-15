// Preloaded only by signup-check's throwaway server. Siteverify's test key
// omits the action. Supply that one field on successful dummy responses.
// The browser check independently checks the action passed to render().
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  const response = await realFetch(url, init)
  if (url !== 'https://challenges.cloudflare.com/turnstile/v0/siteverify' || !response.ok) return response
  const result = await response.clone().json()
  if (!result.success || !result.metadata?.result_with_testing_key || result.action !== undefined) return response
  return Response.json({ ...result, action: 'newsletter-confirm' })
}
