// Who is calling: a host with a Blackfish login service connector token (ES256 JWT, purpose `connector`), or,
// until every host signs in there, a host key an operator issued (`bfk_...`, admin.ts).
import { createLocalJWKSet, createRemoteJWKSet, jwtVerify, type JSONWebKeySet, type JWTVerifyGetKey } from 'jose'
import { z } from 'zod'
import { hostByKey, rememberTokenHost, type HostIdentity } from './directory'
import type { Env } from './env'

export const HOST_KEY_PREFIX = 'bfk_'
export const CONNECTOR_TOKEN_PURPOSE = 'connector'

const ClaimsSchema = z.object({
  sub: z.string().min(1).max(128),
  mid: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  purpose: z.literal(CONNECTOR_TOKEN_PURPOSE),
  github_id: z.string().regex(/^\d{1,20}$/).optional(),
  // A verified email resolves bot share invites sent to it (shares.ts).
  email: z.string().email().max(254).optional(),
  email_verified: z.boolean().optional()
})

// Per isolate: the key set per source, and hosts already recorded (or keys already looked up).
const keySets = new Map<string, JWTVerifyGetKey>()
const known = new Map<string, { identity: HostIdentity; until: number }>()
const CACHE_MS = 60_000

function keysFor(env: Env): JWTVerifyGetKey {
  const source = env.LOGIN_JWKS_URL ?? `inline:${env.LOGIN_JWKS ?? ''}`
  let keys = keySets.get(source)
  if (!keys) {
    keys = env.LOGIN_JWKS_URL
      ? createRemoteJWKSet(new URL(env.LOGIN_JWKS_URL))
      : createLocalJWKSet(JSON.parse(env.LOGIN_JWKS ?? '{"keys":[]}') as JSONWebKeySet)
    keySets.set(source, keys)
  }
  return keys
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
  const cached = known.get(token)
  if (cached && cached.until > Date.now()) {
    return cached.identity
  }
  const identity = token.startsWith(HOST_KEY_PREFIX) ? await hostByKey(env.DB, token) : await fromJwt(env, token)
  if (identity) {
    known.set(token, { identity, until: Date.now() + CACHE_MS })
    if (known.size > 10_000) {
      known.clear()
    }
  }
  return identity
}

async function fromJwt(env: Env, token: string): Promise<HostIdentity | null> {
  try {
    const { payload } = await jwtVerify(token, keysFor(env), {
      issuer: env.LOGIN_ISSUER,
      audience: env.CONNECTOR_TOKEN_AUDIENCE,
      algorithms: ['ES256']
    })
    const claims = ClaimsSchema.parse(payload)
    const identity = { accountId: claims.sub, hostId: `${claims.sub}:${claims.mid}` }
    await rememberTokenHost(env.DB, identity, claims.github_id ?? null)
    return claims.email && claims.email_verified === true ? { ...identity, email: claims.email.trim().toLowerCase() } : identity
  } catch {
    return null
  }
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
