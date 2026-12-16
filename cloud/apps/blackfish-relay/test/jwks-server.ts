// Serves a test issuer's public keys the way the login service publishes them, for the relay's
// RELAY_JWKS_URL.
import { createServer } from 'node:http'
import type { JSONWebKeySet } from 'jose'

export async function startJwksServer(jwks: JSONWebKeySet): Promise<{ url: string; close: () => void }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(jwks))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/.well-known/jwks.json`, close: () => server.close() }
}
