// Starts this package's real Worker in local workerd through wrangler, from its own wrangler.jsonc,
// on a loopback port picked before the start (the gateway binds its own public origin into every
// host proof, so the origin must be known up front).
import { createServer } from 'node:net'
import { join } from 'node:path'
import { unstable_startWorker } from 'wrangler'

export type LocalWorker = { origin: string; dispose: () => Promise<void> }

export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

export async function startLocalWorker(port: number, vars: Record<string, string>): Promise<LocalWorker> {
  const worker = await unstable_startWorker({
    config: join(import.meta.dirname, '..', 'wrangler.jsonc'),
    bindings: Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, { type: 'plain_text' as const, value }])),
    dev: { server: { hostname: '127.0.0.1', port }, inspector: false, watch: false, logLevel: 'error', persist: false }
  })
  await worker.ready
  return { origin: (await worker.url).origin, dispose: () => worker.dispose() }
}
