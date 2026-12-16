// Bearer token check shared by every Blackfish Worker. The login service signs each token (ES256 by
// default) and publishes the public keys as a JWKS; a Worker checks the signature, issuer,
// audience, expiry and, when asked, the token's purpose. The subject is the account: one GitHub
// user (multi-user from the start; no Worker assumes a single account).
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  errors,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey
} from 'jose'

export type BearerKeys = { jwks: JSONWebKeySet } | { jwksUrl: string }

export type BearerCheck = {
  issuer: string
  audience: string
  keys: BearerKeys
  /** When set, the token's `purpose` claim must equal it (a relay token is not a connector token). */
  purpose?: string
  /** Signature algorithms accepted; ES256 unless the login service says otherwise. */
  algorithms?: string[]
  /** Seconds of clock skew allowed on exp and nbf; 30 by default. */
  clockToleranceSeconds?: number
}


export type BearerResult =
  | { ok: true; account: string; claims: JWTPayload }
  | { ok: false; status: 401; reason: BearerFailure }

export type BearerFailure =
  | 'missing'
  | 'malformed'
  | 'expired'
  | 'bad-signature'
  | 'bad-claims'
  | 'wrong-purpose'
  | 'no-subject'
  | 'keys-unavailable'

// One remote key set per URL per isolate, so a Worker fetches the JWKS once, not per request.
const remoteKeySets = new Map<string, JWTVerifyGetKey>()

function keyGetter(keys: BearerKeys): JWTVerifyGetKey {
  if ('jwks' in keys) {
    return createLocalJWKSet(keys.jwks)
  }
  let getter = remoteKeySets.get(keys.jwksUrl)
  if (!getter) {
    getter = createRemoteJWKSet(new URL(keys.jwksUrl))
    remoteKeySets.set(keys.jwksUrl, getter)
  }
  return getter
}

/** The token in `Authorization: Bearer <token>`, or null. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+([A-Za-z0-9._~+/-]+=*)\s*$/i.exec(header)
  return match ? match[1]! : null
}

function failure(error: unknown): BearerFailure {
  if (error instanceof errors.JWTExpired) {
    return 'expired'
  }
  if (error instanceof errors.JWSSignatureVerificationFailed || error instanceof errors.JWKSNoMatchingKey) {
    return 'bad-signature'
  }
  if (error instanceof errors.JWTClaimValidationFailed) {
    return 'bad-claims'
  }
  if (error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid) {
    return 'keys-unavailable'
  }
  return 'malformed'
}

/** Checks a request's bearer token; never throws. */
export async function verifyBearer(request: Request, check: BearerCheck): Promise<BearerResult> {
  const token = bearerToken(request)
  if (!token) {
    return { ok: false, status: 401, reason: 'missing' }
  }
  return verifyToken(token, check)
}

/** Checks one token; never throws. */
export async function verifyToken(token: string, check: BearerCheck): Promise<BearerResult> {
  try {
    const { payload } = await jwtVerify(token, keyGetter(check.keys), {
      issuer: check.issuer,
      audience: check.audience,
      algorithms: check.algorithms ?? ['ES256'],
      clockTolerance: check.clockToleranceSeconds ?? 30,
      requiredClaims: ['exp', 'sub']
    })
    if (check.purpose !== undefined && payload.purpose !== check.purpose) {
      return { ok: false, status: 401, reason: 'wrong-purpose' }
    }
    if (typeof payload.sub !== 'string' || !payload.sub) {
      return { ok: false, status: 401, reason: 'no-subject' }
    }
    return { ok: true, account: payload.sub, claims: payload }
  } catch (error) {
    return { ok: false, status: 401, reason: failure(error) }
  }
}

/** The 401 a Worker answers with; the reason is a fixed word, never token content. */
export function unauthorized(reason: BearerFailure): Response {
  return new Response(JSON.stringify({ error: 'unauthorized', reason }), {
    status: 401,
    headers: {
      'content-type': 'application/json',
      'www-authenticate': `Bearer error="invalid_token", error_description="${reason}"`
    }
  })
}
