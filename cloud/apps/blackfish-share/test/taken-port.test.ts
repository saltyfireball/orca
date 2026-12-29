// BAD-2234: a port taken between the pick and the start, through the real wrangler. Its new owner
// answers 200, as another test's Worker does on /healthz.
import { expect, it } from 'vitest'
import { firstPickTaken } from '../../../packages/blackfish-worker-kit/src/testing/taken-port'
import { startLocalShareWorker } from './local-share-worker.mjs'

it('starts the Worker on another port when its own was taken', async () => {
  const taken = await firstPickTaken(0)
  const worker = await startLocalShareWorker({ pickPorts: taken.pickPorts }).finally(taken.close)
  try {
    expect(taken.picks).toHaveLength(2)
    expect(worker.origin).toBe(`http://127.0.0.1:${taken.picks[1]![0]}`)
    // The port's other owner answers 200 to this too.
    expect((await fetch(`${worker.origin}/v1/artifacts`)).status).toBe(401)
  } finally {
    await worker.stop()
  }
})
