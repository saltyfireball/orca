// Blackfish Cloud phone push gateway: push-contract's HTTP API (cloud/packages/push-contract), as
// upstream's Cloud Run gateway (cloud/apps/push) serves it, on a Worker. The router is stateless;
// each desktop host's state lives in its own PushHost object.
//   GET    /health
//   POST   /v1/host/challenge          {v, hostPublicKeyB64}       -> challenge sealed to the host key
//   POST   /v1/host/session            {v, challengeId, proofB64}  -> 24 h bearer session
//   POST   /v1/devices                 bearer                      -> {registrationId}
//   GET    /v1/devices                 bearer                      -> {devices}
//   DELETE /v1/devices/:registrationId bearer                      -> 204
//   POST   /v1/send                    bearer                      -> {results}
import { PushDeviceRegistrationRequestSchema } from '../../../packages/push-contract/src/device-registration-messages'
import { PushHostChallengeRequestSchema, PushHostSessionRequestSchema } from '../../../packages/push-contract/src/host-auth-messages'
import { PUSH_LIMITS } from '../../../packages/push-contract/src/push-limits'
import { publicOrigin, type Env } from './env'
import { b64url, challengeHost, decodeCanonicalBase64, issueChallenge, sessionHost, sha256 } from './host-auth'
import { BlackfishPushSendRequestSchema } from './messages'
import { PushHost } from './push-host'
import { PushPhone } from './push-phone'

export { PushHost, PushPhone }

const json = (body: unknown, status = 200, headers?: Record<string, string>) => Response.json(body, { status, headers })

async function readJson(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length') ?? 0) > PUSH_LIMITS.maxHttpBodyBytes) {
    return TOO_LARGE
  }
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > PUSH_LIMITS.maxHttpBodyBytes) {
    return TOO_LARGE
  }
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
const TOO_LARGE = Symbol('too_large')

// Counted per source per colo by the Rate Limiting binding; fails open so a limiter outage never
// refuses live hosts. Unbound (local runs): nothing is limited.
async function admitUnauthenticated(env: Env, request: Request): Promise<boolean> {
  if (!env.UNAUTH_LIMITER) {
    return true
  }
  try {
    const source = request.headers.get('cf-connecting-ip') ?? 'unknown'
    return (await env.UNAUTH_LIMITER.limit({ key: source })).success
  } catch {
    return true
  }
}

function host(env: Env, fingerprint: string) {
  return env.PUSH_HOST.get(env.PUSH_HOST.idFromName(fingerprint))
}

async function challenge(env: Env, request: Request): Promise<Response> {
  const raw = await readJson(request)
  if (raw === TOO_LARGE) {
    return json({ error: 'request_too_large' }, 413)
  }
  const body = PushHostChallengeRequestSchema.safeParse(raw)
  const hostPublicKey = body.success ? decodeCanonicalBase64(body.data.hostPublicKeyB64, 32) : null
  if (!hostPublicKey) {
    return json({ error: 'invalid_request' }, 400)
  }
  const now = Date.now()
  const issued = await issueChallenge(publicOrigin(env), hostPublicKey, now)
  await host(env, issued.hostFingerprint).storeChallenge(issued.hostFingerprint, issued.response.challengeId, issued.proofDigest, issued.response.expiresAt, now)
  return json(issued.response)
}

async function session(env: Env, request: Request): Promise<Response> {
  const raw = await readJson(request)
  if (raw === TOO_LARGE) {
    return json({ error: 'request_too_large' }, 413)
  }
  const body = PushHostSessionRequestSchema.safeParse(raw)
  if (!body.success) {
    return json({ error: 'invalid_request' }, 400)
  }
  const fingerprint = challengeHost(body.data.challengeId)
  if (!fingerprint) {
    return json({ error: 'invalid_challenge' }, 401)
  }
  const proof = decodeCanonicalBase64(body.data.proofB64, 32)
  const stub = host(env, fingerprint)
  const now = Date.now()
  const verified = await stub.consumeChallenge(body.data.challengeId, proof ? b64url(await sha256(proof)) : null, now)
  if (!verified.ok) {
    return json({ error: verified.reason === 'unknown_challenge' ? 'invalid_challenge' : 'invalid_proof' }, 401)
  }
  return json(await stub.createSession(now))
}

async function authenticated(env: Env, request: Request, path: string): Promise<Response> {
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? null
  const fingerprint = token ? sessionHost(token) : null
  if (!token || !fingerprint) {
    return json({ error: 'invalid_token' }, 401)
  }
  const stub = host(env, fingerprint)
  const now = Date.now()
  const lookup = await stub.resolveSession(token, now)
  if (!lookup.ok) {
    if (lookup.reason === 'rate_limited') {
      return json({ error: 'rate_limited' }, 429)
    }
    return json({ error: lookup.reason === 'session_expired' ? 'session_expired' : 'invalid_token' }, 401)
  }
  if (path === '/v1/devices' && request.method === 'GET') {
    return json({ devices: await stub.listDevices() })
  }
  const remove = /^\/v1\/devices\/([^/]+)$/.exec(path)
  if (remove && request.method === 'DELETE') {
    const deleted = await stub.deleteDevice(decodeURIComponent(remove[1]!))
    return deleted ? new Response(null, { status: 204 }) : json({ error: 'not_found' }, 404)
  }
  const raw = request.method === 'POST' ? await readJson(request) : null
  if (raw === TOO_LARGE) {
    return json({ error: 'request_too_large' }, 413)
  }
  if (path === '/v1/devices' && request.method === 'POST') {
    const body = PushDeviceRegistrationRequestSchema.safeParse(raw)
    if (!body.success) {
      return json({ error: 'invalid_request' }, 400)
    }
    const { deviceId, platform, token: deviceToken, apnsEnvironment } = body.data
    const registered = await stub.registerDevice({ deviceId, platform, token: deviceToken, ...(apnsEnvironment ? { apnsEnvironment } : {}) }, now)
    return registered.ok ? json({ registrationId: registered.registrationId }) : json({ error: 'too_many_devices' }, 409)
  }
  if (path === '/v1/send' && request.method === 'POST') {
    const body = BlackfishPushSendRequestSchema.safeParse(raw)
    if (!body.success) {
      return json({ error: 'invalid_request' }, 400)
    }
    return json({ results: await stub.send(body.data.registrationIds, body.data.notification, now) })
  }
  return json({ error: 'not_found' }, 404)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname
    try {
      if (path === '/health' && request.method === 'GET') {
        return json({ ok: true, pushProtocol: 1, deliveryProtocol: 2, mode: 'serve' })
      }
      if ((path === '/v1/host/challenge' || path === '/v1/host/session') && request.method === 'POST') {
        if (!(await admitUnauthenticated(env, request))) {
          return json({ error: 'rate_limited' }, 429)
        }
        return path === '/v1/host/challenge' ? await challenge(env, request) : await session(env, request)
      }
      if (path === '/v1/send' || path === '/v1/devices' || path.startsWith('/v1/devices/')) {
        return await authenticated(env, request, path)
      }
      return json({ error: 'not_found' }, 404)
    } catch (error) {
      // Error names only: tokens, titles, bodies and fingerprints never reach a log line.
      console.warn(JSON.stringify({ event: 'blackfish_push_request_failed', error: error instanceof Error ? error.name : 'unknown' }))
      return json({ error: 'internal' }, 500)
    }
  }
} satisfies ExportedHandler<Env>
