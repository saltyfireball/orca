// Loopback ports for a local Worker that must be told its port. Another process can take one between
// the pick and the bind, so the start runs again on new ports when that happens (BAD-2234).
import { createServer, type AddressInfo, type Server } from 'node:net'

const STARTS = 4

/** Free loopback ports, all different: each stays open until the last one is picked. */
export async function pickFreePorts(count: number): Promise<number[]> {
  const servers: Server[] = []
  try {
    for (let index = 0; index < count; index++) {
      const server = createServer()
      await new Promise<void>((resolve, reject) =>
        server.once('error', reject).listen(0, '127.0.0.1', resolve)
      )
      servers.push(server)
    }
    return servers.map((server) => (server.address() as AddressInfo).port)
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  }
}

/** Runs `start` on free ports, and again on new ones when it fails because an address was taken. */
export async function startOnFreePorts<T>(
  count: number,
  start: (ports: number[]) => Promise<T>,
  pickPorts: (count: number) => Promise<number[]> = pickFreePorts
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await start(await pickPorts(count))
    } catch (error) {
      // Wrangler's words for it, in its log and in its API's error alike.
      if (attempt === STARTS || !String(error).includes('Address already in use')) {
        throw error
      }
    }
  }
}
