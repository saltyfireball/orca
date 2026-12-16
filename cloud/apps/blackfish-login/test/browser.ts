// What a browser does in these flows: follow redirects until the app's loopback address, and
// read the hidden fields of a page's form.
import { createHash, randomBytes } from 'node:crypto'

export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

export type Landing = { url: string; response: Response }

/** Follows redirects from `start` and stops at the first loopback address (not fetched) or a page. */
export async function follow(start: string, isLoopback: (url: URL) => boolean): Promise<Landing> {
  let url = start
  for (let hop = 0; hop < 10; hop++) {
    if (isLoopback(new URL(url))) {
      return { url, response: new Response(null, { status: 204 }) }
    }
    const response = await fetch(url, { redirect: 'manual' })
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || !location) {
      return { url, response }
    }
    await response.body?.cancel()
    url = new URL(location, url).toString()
  }
  throw new Error('too many redirects')
}

/** The named hidden inputs of the first form on a page. */
export function formFields(html: string): Record<string, string> {
  const fields: Record<string, string> = {}
  for (const match of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
    fields[match[1]!] = match[2]!.replaceAll('&amp;', '&')
  }
  return fields
}
