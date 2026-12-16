// Bearer tokens from the login service (login.<domain>): the desktop's session access token, an ES256 JWT checked
// against its JWKS, issuer and the `orca-share` audience. The account is the token's subject (an
// opaque acct_ id); everything stored is owned by it. A display name claim, when a token carries
// one, is the publisher name a share shows; the login service's tokens carry none today, so it is null.
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
  jwtVerify
} from 'jose'
import type { Env } from './env'
import { HttpError } from './http'

export type Account = { id: string; displayName: string | null }

let cachedKeys: { source: string; keys: JWTVerifyGetKey } | null = null

function keySet(env: Env): JWTVerifyGetKey {
  const source = env.AUTH_JWKS ?? env.AUTH_JWKS_URL ?? ''
  if (cachedKeys?.source === source) {
    return cachedKeys.keys
  }
  let keys: JWTVerifyGetKey
  if (env.AUTH_JWKS) {
    keys = createLocalJWKSet(JSON.parse(env.AUTH_JWKS) as JSONWebKeySet)
  } else if (env.AUTH_JWKS_URL) {
    keys = createRemoteJWKSet(new URL(env.AUTH_JWKS_URL), { cooldownDuration: 60_000 })
  } else {
    throw new HttpError(503, 'auth_unconfigured', 'Sign-in is not configured on this server.')
  }
  cachedKeys = { source, keys }
  return keys
}

function unauthorized(): HttpError {
  return new HttpError(401, 'unauthorized', 'Sign in to Blackfish to use share links.', {}, {
    'www-authenticate': 'Bearer'
  })
}

function claimText(value: unknown, maximum: number): string | null {
  if (typeof value !== 'string') {
    return null
  }
  // oxlint-disable-next-line no-control-regex -- names reach a page; drop control characters.
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  return text ? text.slice(0, maximum) : null
}

export async function authenticate(request: Request, env: Env): Promise<Account> {
  const header = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(\S+)$/i.exec(header)
  if (!match) {
    throw unauthorized()
  }
  try {
    const { payload } = await jwtVerify(match[1], keySet(env), {
      issuer: env.AUTH_ISSUER,
      audience: env.AUTH_AUDIENCE,
      algorithms: ['ES256'],
      requiredClaims: ['sub', 'exp']
    })
    const id = claimText(payload.sub, 200)
    // The login service marks its session access tokens; refresh or other tokens never reach here.
    if (!id || (payload.purpose !== undefined && payload.purpose !== 'access')) {
      throw unauthorized()
    }
    const displayName =
      claimText(payload.name, 120) ??
      claimText(payload.preferred_username, 120) ??
      claimText(payload.login, 120)
    return { id, displayName }
  } catch (error) {
    if (error instanceof HttpError && error.status !== 401) {
      throw error
    }
    throw unauthorized()
  }
}

export async function rememberAccount(env: Env, account: Account, now: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO accounts (id, display_name, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at
     WHERE accounts.display_name IS NOT excluded.display_name`
  )
    .bind(account.id, account.displayName, now)
    .run()
}
