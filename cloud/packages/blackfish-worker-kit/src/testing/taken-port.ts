import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pickFreePorts } from './free-ports'

/**
 * A port pick for startOnFreePorts whose first answer holds, at `index`, a port another server has
 * taken. That server answers 200 to everything, as another test's Worker does on its health route.
 */
export async function firstPickTaken(index: number) {
  const owner = createServer((_, response) => response.end('{}'))
  await new Promise<void>((resolve) => owner.listen(0, '127.0.0.1', resolve))
  const picks: number[][] = []
  return {
    picks,
    pickPorts: async (count: number): Promise<number[]> => {
      const ports = await pickFreePorts(count)
      if (picks.length === 0) {
        ports[index] = (owner.address() as AddressInfo).port
      }
      picks.push(ports)
      return ports
    },
    close: () => {
      owner.closeAllConnections()
      owner.close()
    }
  }
}
