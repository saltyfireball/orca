// Test harness for Blackfish Workers (Node side only; never imported by a Worker). Starts the real
// Worker in local workerd through wrangler, from its own wrangler.jsonc, on a free loopback port,
// and signs test tokens the way the login service does, with a key made for the test run.
import { createServer } from 'node:net'
import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet, type JWTPayload } from 'jose'
import { unstable_startWorker } from 'wrangler'

export type LocalWorker = {
  /** The Worker's loopback origin, e.g. http://127.0.0.1:53111 */
  origin: string
  fetch: (path: string, init?: RequestInit) => Promise<Response>
  dispose: () => Promise<void>
}

export type LocalWorkerOptions = {
  /** Path to the Worker's wrangler.jsonc (its local, top-level Worker). */
  config: string
  /** Plain-text vars and test secrets, given as bindings (never written to disk). */
  vars?: Record<string, string>
  /**
   * A loopback port picked before the start (freePort), for a Worker whose vars name its own origin
   * (the push gateway binds it into host proofs, the relay director hands out its cell). Default: any.
   */
  port?: number
  /** Serve https with wrangler's self-signed local certificate (a client that dials only https/wss). */
  secure?: boolean
}

/** A free loopback port, for a Worker that must know its origin before it starts. */
export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

/** Starts the Worker in local workerd; dispose it in afterAll. */
export async function startLocalWorker(options: LocalWorkerOptions): Promise<LocalWorker> {
  const bindings = Object.fromEntries(
    Object.entries(options.vars ?? {}).map(([name, value]) => [name, { type: 'plain_text' as const, value }])
  )
  const worker = await unstable_startWorker({
    config: options.config,
    bindings,
    dev: {
      server: { hostname: '127.0.0.1', port: options.port ?? 0, secure: options.secure ?? false },
      inspector: false,
      watch: false,
      logLevel: 'error',
      // Each run starts empty: Durable Object and D1 state stays in memory.
      persist: false
    }
  })
  await worker.ready
  const origin = (await worker.url).origin
  return {
    origin,
    fetch: (path, init) => globalThis.fetch(new URL(path, origin), init),
    dispose: () => worker.dispose()
  }
}

export type TestClaims = {
  sub: string
  audience: string
  purpose?: string
  expiresIn?: string | number
  /** Stands in for the issuer's own origin, to test a token from elsewhere. */
  issuer?: string
} & JWTPayload

export type TestIssuer = {
  issuer: string
  jwks: JSONWebKeySet
  /** A token as the login service would mint it: ES256, the test key, sub required. */
  sign: (claims: TestClaims) => Promise<string>
}

/** A fresh ES256 signing key for one test run, and its public JWKS. */
export async function createTestIssuer(issuer = 'https://login.blackfish.example.test'): Promise<TestIssuer> {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true })
  const kid = `test-${crypto.randomUUID()}`
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' }
  return {
    issuer,
    jwks: { keys: [jwk] },
    sign: async ({ sub, audience, purpose, expiresIn, issuer: from, ...rest }) => {
      const jwt = new SignJWT({ ...rest, ...(purpose === undefined ? {} : { purpose }) })
        .setProtectedHeader({ alg: 'ES256', kid })
        .setIssuer(from ?? issuer)
        .setSubject(sub)
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime(expiresIn ?? '5m')
      return jwt.sign(privateKey)
    }
  }
}
