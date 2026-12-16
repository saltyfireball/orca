// What the Worker is given (wrangler.jsonc vars, Worker secrets, the D1 binding).
export type Env = {
  DB: D1Database
  /** The public origin tokens name as `iss`; empty in local dev, where the request's origin is used. */
  ISSUER?: string
  /** Comma-separated client ids the desktop and orcad sign in with. */
  DESKTOP_CLIENT_IDS?: string
  /** Comma-separated GitHub logins or `id:<number>` that may sign in; `*` is anyone, empty is nobody. */
  ALLOWED_GITHUB_USERS?: string
  GITHUB_CLIENT_ID?: string
  /** Secret. */
  GITHUB_CLIENT_SECRET?: string
  GITHUB_WEB_URL?: string
  GITHUB_API_URL?: string
  /** Secret: the ES256 private JWK (with `kid`) that signs every token. */
  SIGNING_KEY?: string
  /** Optional: a JSON array of retired public JWKs still published while their tokens live. */
  PREVIOUS_PUBLIC_KEYS?: string
  /** Rate limits (scripts/rate-limits.mjs); unset in a Worker that has none, which is then not limited. */
  SIGN_IN_IP_LIMIT?: RateLimit
  TOKEN_IP_LIMIT?: RateLimit
  ACCOUNT_LIMIT?: RateLimit
}

export function issuerFor(env: Env, request: Request): string {
  const configured = env.ISSUER?.trim()
  return (configured || new URL(request.url).origin).replace(/\/+$/, '')
}

export function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

export function isDesktopClient(env: Env, clientId: string | null | undefined): clientId is string {
  return typeof clientId === 'string' && list(env.DESKTOP_CLIENT_IDS).includes(clientId)
}
