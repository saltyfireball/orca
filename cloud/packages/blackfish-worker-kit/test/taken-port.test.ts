// BAD-2234: a port taken between the pick and the start, through the real wrangler local server.
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { startLocalWorker, startOnFreePorts } from '../src/testing/index'
import { firstPickTaken } from '../src/testing/taken-port'

it('starts the Worker on another port when its own was taken', async () => {
  const taken = await firstPickTaken(0)
  const config = join(import.meta.dirname, 'fixture', 'wrangler.jsonc')
  const vars = {
    DOMAIN: 'blackfish.example.test',
    JWKS: '{"keys":[]}',
    AUDIENCE: 'fixture',
    PURPOSE: 'relay'
  }
  const worker = await startOnFreePorts(
    1,
    ([port]) => startLocalWorker({ config, port, vars }),
    taken.pickPorts
  ).finally(taken.close)
  try {
    expect(taken.picks).toHaveLength(2)
    expect(worker.origin).toBe(`http://127.0.0.1:${taken.picks[1]![0]}`)
    // The fixture refuses a call with no token; the port's other owner answers 200.
    expect((await worker.fetch('/')).status).toBe(401)
  } finally {
    await worker.dispose()
  }
})
