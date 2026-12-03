// Linear from a token command (BAD-1387 follow-up, FORK.md "Linear on a host without Orca Cloud"):
// what the command printed, read the way the owner's own Linear CLI reads its one secret. Three
// shapes: a personal API key (lin_api_...), sent as `Authorization: KEY`; an OAuth app's client
// credentials as JSON {"client_id", "client_secret", "scope"}, exchanged at Linear's token endpoint
// (client_credentials grant, so the token acts as the app) for an access token; or an access token
// already in hand. Both OAuth shapes are sent as `Authorization: Bearer TOKEN`. Nothing here is
// written to a file, a log or an error message: a failure says what failed, never the value.
import { createHash } from 'node:crypto'

export const LINEAR_OAUTH_TOKEN_URL = 'https://api.linear.app/oauth/token'
const DEFAULT_SCOPE = 'read,write'
const EXCHANGE_TIMEOUT_MS = 20_000
// Linear's client-credentials token lasts 30 days when the answer names no expiry.
const DEFAULT_EXPIRES_IN_S = 30 * 24 * 3600
// Renew in the token's last day, or in the second half of a shorter life.
const RENEW_BEFORE_MS = 24 * 3600_000

export type LinearCommandSecret =
  | { kind: 'key'; key: string }
  | { kind: 'token'; token: string }
  | { kind: 'app'; clientId: string; clientSecret: string; scope: string }

/** How the Linear SDK is built for a secret: an API key, or an OAuth access token. */
export type LinearCommandAuth = { apiKey: string } | { accessToken: string }

/** The Authorization header value the SDK sends for `auth`. */
export function linearAuthorization(auth: LinearCommandAuth): string {
  return 'apiKey' in auth ? auth.apiKey : `Bearer ${auth.accessToken}`
}

/** The shape of what the command printed; a reason (with no value in it) when it is no secret. */
export function parseLinearCommandSecret(
  raw: string
): { ok: true; secret: LinearCommandSecret } | { ok: false; reason: string } {
  if (raw.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return {
        ok: false,
        reason: 'it printed a value that starts with a brace but is not JSON'
      }
    }
    const fields = (parsed ?? {}) as Record<string, unknown>
    const clientId = fields.client_id
    const clientSecret = fields.client_secret
    if (
      typeof clientId !== 'string' ||
      !clientId ||
      typeof clientSecret !== 'string' ||
      !clientSecret
    ) {
      return {
        ok: false,
        reason: 'its JSON needs client_id and client_secret'
      }
    }
    const scope =
      typeof fields.scope === 'string' && fields.scope.trim() ? fields.scope.trim() : DEFAULT_SCOPE
    return { ok: true, secret: { kind: 'app', clientId, clientSecret, scope } }
  }
  if (/\s/.test(raw)) {
    return { ok: false, reason: 'it printed more than one value' }
  }
  return raw.startsWith('lin_api_')
    ? { ok: true, secret: { kind: 'key', key: raw } }
    : { ok: true, secret: { kind: 'token', token: raw } }
}

/** A token exchange failure; its message names what failed and never a value. */
export class LinearTokenExchangeError extends Error {}

type AppToken = { cacheKey: string; accessToken: string; renewAt: number }

// The one app token this host holds, for the client credentials that got it; memory only.
let appToken: AppToken | null = null

function appCacheKey(secret: Extract<LinearCommandSecret, { kind: 'app' }>): string {
  return createHash('sha256')
    .update(`${secret.clientId}\n${secret.clientSecret}\n${secret.scope}`)
    .digest('hex')
}

/** Drops the app token, so the next read exchanges the client credentials again. */
export function forgetLinearAppToken(): void {
  appToken = null
}

// An OAuth error code is a short identifier (invalid_client, invalid_scope); anything else is dropped.
function oauthErrorCode(body: unknown): string | null {
  const code = (body as { error?: unknown } | null)?.error
  return typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? code : null
}

async function exchangeClientCredentials(
  secret: Extract<LinearCommandSecret, { kind: 'app' }>
): Promise<{ accessToken: string; expiresInS: number }> {
  const basic = Buffer.from(`${secret.clientId}:${secret.clientSecret}`).toString('base64')
  let response: Response
  try {
    response = await fetch(LINEAR_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        scope: secret.scope
      }).toString(),
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS)
    })
  } catch {
    throw new LinearTokenExchangeError("Linear's token endpoint could not be reached")
  }
  const body = (await response.json().catch(() => null)) as {
    access_token?: unknown
    expires_in?: unknown
  } | null
  if (!response.ok) {
    const code = oauthErrorCode(body)
    throw new LinearTokenExchangeError(
      `Linear refused the client credentials (HTTP ${response.status}${code ? `, ${code}` : ''})`
    )
  }
  const accessToken = body?.access_token
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new LinearTokenExchangeError("Linear's token endpoint answered with no access token")
  }
  const expiresIn = Number(body?.expires_in)
  return {
    accessToken,
    expiresInS: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : DEFAULT_EXPIRES_IN_S
  }
}

/**
 * How to call Linear with `secret`. Client credentials reuse the token held for them until it is
 * due for renewal; `renew` exchanges them again (Linear refused the held token).
 */
export async function linearCommandAuth(
  secret: LinearCommandSecret,
  options: { renew?: boolean } = {}
): Promise<LinearCommandAuth> {
  if (secret.kind === 'key') {
    return { apiKey: secret.key }
  }
  if (secret.kind === 'token') {
    return { accessToken: secret.token }
  }
  const cacheKey = appCacheKey(secret)
  const now = Date.now()
  if (!options.renew && appToken?.cacheKey === cacheKey && now < appToken.renewAt) {
    return { accessToken: appToken.accessToken }
  }
  const { accessToken, expiresInS } = await exchangeClientCredentials(secret)
  const lifeMs = expiresInS * 1000
  appToken = {
    cacheKey,
    accessToken,
    renewAt: now + lifeMs - Math.min(RENEW_BEFORE_MS, lifeMs / 2)
  }
  return { accessToken }
}
