const SECRET_HEADER =
  /(?:^|[-_])(?:authorization|auth|cookie|(?:api|access|private|secret)?key|keys|token|secret|password|credentials?)$/i
const NOT_SECRET = new Set(['idempotency-key', 'sec-websocket-key'])

const isSecretHeader = (name: string): boolean =>
  SECRET_HEADER.test(name) && !NOT_SECRET.has(name.toLowerCase())

export function holdsSecretHeader(headers: HeadersInit | undefined): boolean {
  return [...new Headers(headers).keys()].some(isSecretHeader)
}

/** A sign-in or key was meant for the server it was sent to, not one a redirect names. */
export function dropSecretHeaders(headers: Headers): void {
  for (const name of [...headers.keys()].filter(isSecretHeader)) {
    headers.delete(name)
  }
}
