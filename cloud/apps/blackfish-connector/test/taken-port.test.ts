// BAD-2234: the harness's own start, with the real wrangler: a port taken between the pick and the
// start, and a start that fails for another reason.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { pickFreePorts } from '../../../packages/blackfish-worker-kit/src/testing/free-ports'
import { firstPickTaken } from '../../../packages/blackfish-worker-kit/src/testing/taken-port'
import { startConnectorWorker } from './worker-harness'

describe('startConnectorWorker', () => {
  it.each([
    ['web', 0],
    ['inspector', 1]
  ])('starts on new ports when its %s port was taken after the pick', async (_, index) => {
    const taken = await firstPickTaken(index)
    const worker = await startConnectorWorker({}, { pickPorts: taken.pickPorts }).finally(
      taken.close
    )
    try {
      expect(taken.picks).toHaveLength(2)
      expect(worker.origin).toBe(`http://127.0.0.1:${taken.picks[1]![0]}`)
      // This Worker, not the port's other owner: it refuses a call without its admin token.
      expect((await fetch(`${worker.origin}/admin/hosts/none/queue`)).status).toBe(401)
      expect((await worker.admin('GET', '/admin/hosts/none/queue')).status).not.toBe(401)
    } finally {
      await worker.stop()
    }
  })

  it('fails at once with the log when wrangler stops for another reason', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'connector-start-'))
    writeFileSync(join(stateDir, 'state'), 'a file where wrangler needs a folder')
    let picks = 0
    const pickPorts = (count: number) => {
      picks++
      return pickFreePorts(count)
    }
    try {
      await expect(startConnectorWorker({}, { stateDir, pickPorts })).rejects.toThrow(
        /wrangler dev did not start:[^]*state/
      )
      expect(picks).toBe(1)
    } finally {
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
})
