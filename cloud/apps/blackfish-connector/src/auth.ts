// Who is calling: a host with a Blackfish login service connector token (ES256 JWT, purpose `connector`), or,
// until every host signs in there, a host key an operator issued (`bfk_...`, admin.ts).
import type { JSONWebKeySet } from 'jose'
import { z } from 'zod'
import { verifyToken, type BearerKeys } from '../../../packages/blackfish-worker-kit/src/auth'
import { hostByKey, rememberTokenHost, type HostIdentity } from './directory'
import type { Env } from './env'

export const HOST_KEY_PREFIX = 'bfk_'
export const CONNECTOR_TOKEN_PURPOSE = 'connector'

const ClaimsSchema = z.object({
  sub: z.string().min(1).max(128),
  mid: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  purpose: z.literal(CONNECTOR_TOKEN_PURPOSE),
  // BAD-1918: the worker kit requires it; a token that never expires is refused.
  exp: z.number(),
  github_id: z.string().regex(/^\d{1,20}$/).optional(),
  // A verified email resolves bot share invites sent to it (shares.ts).
  email: z.string().email().max(254).optional(),
  email_verified: z.boolean().optional(),
  // BAD-1987: the account's GitHub login, which resolves bot shares sent to that login.
  github_login: z.string().regex(/^[A-Za-z\d](?:[A-Za-z\d]|-(?=[A-Za-z\d])){0,38}$/).optional()
})

// Per isolate: login tokens already checked and recorded, each kept at most a minute and never past
// its own expiry. A host key is looked up on every request, so a removed key stops at once (BAD-1918).
const known = new Map<string, { identity: HostIdentity; until: number }>()
const CACHE_MS = 60_000

function keysOf(env: Env): BearerKeys {
  return env.LOGIN_JWKS_URL ? { jwksUrl: env.LOGIN_JWKS_URL } : { jwks: JSON.parse(env.LOGIN_JWKS ?? '{"keys":[]}') as JSONWebKeySet }
}

export function readBearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(\S{1,8192})$/i.exec(header)
  return match?.[1] ?? null
}

/** The calling host, or null for a missing, unknown or invalid credential. */
export async function authenticate(env: Env, request: Request): Promise<HostIdentity | null> {
  const token = readBearer(request)
  if (!token) {
    return null
  }
  if (token.startsWith(HOST_KEY_PREFIX)) {
    return hostByKey(env.DB, token)
  }
  const cached = known.get(token)
  if (cached && cached.until > Date.now()) {
    return cached.identity
  }
  known.delete(token)
  const checked = await fromJwt(env, token)
  if (checked) {
    known.set(token, { identity: checked.identity, until: Math.min(Date.now() + CACHE_MS, checked.expiresAt) })
    if (known.size > 10_000) {
      known.clear()
    }
  }
  return checked?.identity ?? null
}

/** BAD-1918: the worker kit's shared check (signature, issuer, audience, exp and sub required, purpose). */
async function fromJwt(env: Env, token: string): Promise<{ identity: HostIdentity; expiresAt: number } | null> {
  const checked = await verifyToken(token, {
    issuer: env.LOGIN_ISSUER,
    audience: env.CONNECTOR_TOKEN_AUDIENCE,
    keys: keysOf(env),
    purpose: CONNECTOR_TOKEN_PURPOSE
  })
  if (!checked.ok) {
    return null
  }
  const claims = ClaimsSchema.safeParse(checked.claims)
  if (!claims.success) {
    return null
  }
  const identity = { accountId: claims.data.sub, hostId: `${claims.data.sub}:${claims.data.mid}` }
  await rememberTokenHost(env.DB, identity, claims.data.github_id ?? null)
  const withEmail = claims.data.email && claims.data.email_verified === true ? { ...identity, email: claims.data.email.trim().toLowerCase() } : identity
  const withGitHub = claims.data.github_login && claims.data.github_id ? { ...withEmail, githubLogin: claims.data.github_login.toLowerCase(), githubId: claims.data.github_id } : withEmail
  return { identity: withGitHub, expiresAt: claims.data.exp * 1000 }
}

/** Constant-time comparison of the operator's key. */
export function sameSecret(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given)
  const b = new TextEncoder().encode(expected)
  let diff = a.length ^ b.length
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0)
  }
  return diff === 0
}
