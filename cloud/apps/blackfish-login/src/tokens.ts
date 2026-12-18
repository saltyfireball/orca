// Every token login mints is an ES256 JWT signed with SIGNING_KEY and checkable by anyone from the
// JWKS at /.well-known/jwks.json (docs/blackfish-cloud.md "Tokens"). The relay and connector
// Workers verify the same way upstream's relay does (cloud/apps/relay/src/authentication).
import { importJWK, jwtVerify, SignJWT, createLocalJWKSet, type JWK, type JSONWebKeySet } from 'jose'
import type { Env } from './env'

export const ACCESS_AUDIENCES = ['orca-login', 'orca-share']
export const RELAY_AUDIENCE = 'orca-relay'
export const CONNECTOR_AUDIENCE = 'orca-connector'
export const CONNECTOR_WAKE_AUDIENCE = 'orca-connector-wake'

export const ACCESS_TTL_MS = 15 * 60_000
export const RELAY_TTL_MS = 60 * 60_000
export const CONNECTOR_TTL_MS = 60 * 60_000
export const WAKE_TTL_MS = 24 * 60 * 60_000

type SigningKey = { key: CryptoKey; kid: string; publicJwk: JWK }

let cached: { source: string; key: SigningKey } | null = null

async function signingKey(env: Env): Promise<SigningKey> {
  const source = env.SIGNING_KEY ?? ''
  if (cached?.source === source) {
    return cached.key
  }
  if (!source) {
    throw new Error('signing_key_missing')
  }
  const jwk = JSON.parse(source) as JWK
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d || !jwk.kid) {
    throw new Error('signing_key_invalid')
  }
  const key = (await importJWK(jwk, 'ES256')) as CryptoKey
  const { d: _private, ...publicJwk } = jwk
  const loaded = { key, kid: jwk.kid, publicJwk: { ...publicJwk, alg: 'ES256', use: 'sig' } }
  cached = { source, key: loaded }
  return loaded
}

export async function jwks(env: Env): Promise<JSONWebKeySet> {
  const current = await signingKey(env)
  const previous = env.PREVIOUS_PUBLIC_KEYS ? (JSON.parse(env.PREVIOUS_PUBLIC_KEYS) as JWK[]) : []
  return { keys: [current.publicJwk, ...previous.filter((key) => key.kid !== current.kid)] }
}

export type Subject = { accountId: string; profileId: string; githubId: number }

async function sign(
  env: Env,
  issuer: string,
  audience: string | string[],
  subject: Subject,
  claims: Record<string, unknown>,
  ttlMs: number,
  now: number
): Promise<{ token: string; expiresAt: number }> {
  const { key, kid } = await signingKey(env)
  const expiresAt = now + ttlMs
  const token = await new SignJWT({ prof: subject.profileId, github_id: String(subject.githubId), ...claims })
    .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(subject.accountId)
    .setIssuedAt(Math.floor(now / 1000))
    .setExpirationTime(Math.floor(expiresAt / 1000))
    .setJti(crypto.randomUUID())
    .sign(key)
  // Whole seconds, as the token says, so a client never renews later than the token lives.
  return { token, expiresAt: Math.floor(expiresAt / 1000) * 1000 }
}

export function mintAccessToken(env: Env, issuer: string, subject: Subject, sessionId: string, now = Date.now()) {
  return sign(env, issuer, ACCESS_AUDIENCES, subject, { sid: sessionId, purpose: 'access' }, ACCESS_TTL_MS, now)
}

export function mintRelayToken(env: Env, issuer: string, subject: Subject, relayHostId: string, now = Date.now()) {
  return sign(env, issuer, RELAY_AUDIENCE, subject, { relayHostId, purpose: 'host-control' }, RELAY_TTL_MS, now)
}

// GitHub's no-reply address stands in for an account with no verified primary email (github.ts).
const NO_REPLY_EMAIL = /@users\.noreply\.github\.com$/i

/**
 * BAD-1896: the account's email rides along as `email` with `email_verified: true` only when GitHub
 * verified it, so the connector resolves a bot share sent to that email to this account. BAD-1987:
 * `github_login`, the login GitHub gave at the account's last sign-in (lower case), resolves a bot
 * share sent to that login; `github_id` (every token's) names the same GitHub user.
 */
export function mintConnectorToken(env: Env, issuer: string, subject: Subject, machineId: string, now = Date.now(), email?: string, githubLogin?: string) {
  const verified = email && !NO_REPLY_EMAIL.test(email) ? { email: email.trim().toLowerCase(), email_verified: true } : {}
  const login = githubLogin ? { github_login: githubLogin.toLowerCase() } : {}
  return sign(env, issuer, CONNECTOR_AUDIENCE, subject, { mid: machineId, purpose: 'connector', ...verified, ...login }, CONNECTOR_TTL_MS, now)
}

export function mintWakeToken(env: Env, issuer: string, subject: Subject, machineId: string, now = Date.now()) {
  return sign(env, issuer, CONNECTOR_WAKE_AUDIENCE, subject, { mid: machineId, purpose: 'connector-wake' }, WAKE_TTL_MS, now)
}

export type AccessClaims = { accountId: string; profileId: string; sessionId: string }

/** The access token's claims when it is ours, unexpired and for the login API; else null. */
export async function verifyAccessToken(env: Env, issuer: string, token: string): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(await jwks(env)), {
      issuer,
      audience: 'orca-login',
      algorithms: ['ES256']
    })
    const { sub, prof, sid, purpose } = payload as Record<string, unknown>
    if (purpose !== 'access' || typeof sub !== 'string' || typeof prof !== 'string' || typeof sid !== 'string') {
      return null
    }
    return { accountId: sub, profileId: prof, sessionId: sid }
  } catch {
    return null
  }
}
