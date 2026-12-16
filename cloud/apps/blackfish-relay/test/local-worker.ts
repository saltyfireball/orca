// Starts this package's real Worker in local workerd through wrangler, from its own wrangler.jsonc,
// on a loopback port picked before the start (the director hands out its own cell origin, so the
// origin must be known up front), plus a test token issuer and its JWKS endpoint.
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet, type JWTPayload } from 'jose'
import { unstable_startWorker } from 'wrangler'

export type LocalWorker = { origin: string; dispose: () => Promise<void> }

export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

/** `secure` serves https with wrangler's self-signed local certificate (the phone dials only https and wss). */
export async function startLocalWorker(port: number, vars: Record<string, string>, secure = false): Promise<LocalWorker> {
  const worker = await unstable_startWorker({
    config: join(import.meta.dirname, '..', 'wrangler.jsonc'),
    bindings: Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, { type: 'plain_text' as const, value }])),
    dev: { server: { hostname: '127.0.0.1', port, secure }, inspector: false, watch: false, logLevel: 'error', persist: false }
  })
  await worker.ready
  return { origin: (await worker.url).origin, dispose: () => worker.dispose() }
}

export type TestIssuer = {
  jwks: JSONWebKeySet
  sign: (claims: { sub: string; audience: string } & JWTPayload) => Promise<string>
}

/** A fresh ES256 key standing in for the login service's, and its public JWKS. */
export async function createTestIssuer(issuer: string): Promise<TestIssuer> {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true })
  const kid = `test-${crypto.randomUUID()}`
  return {
    jwks: { keys: [{ ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' }] },
    sign: ({ sub, audience, ...rest }) =>
      new SignJWT(rest).setProtectedHeader({ alg: 'ES256', kid }).setIssuer(issuer).setSubject(sub).setAudience(audience).setIssuedAt().setExpirationTime('10m').sign(privateKey)
  }
}

/** Serves `jwks` the way the login service publishes it. */
export async function startJwksServer(jwks: JSONWebKeySet): Promise<{ url: string; close: () => void }> {
  const server = createHttpServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(jwks))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/.well-known/jwks.json`, close: () => server.close() }
}
