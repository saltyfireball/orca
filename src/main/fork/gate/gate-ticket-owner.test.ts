// BAD-2097: while the process a build slot was given to runs, no other gives it back. Through the runtime's
// real local socket, with a second real process as the other caller.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_GATE_METHODS } from '../../runtime/rpc/methods/fork/fork-gate'
import { RuntimeClient } from '../../../cli/runtime/client'
import { runForkGate } from '../../../cli/fork/gate-run'
import type { ForkGateAcquireResult, ForkGateSnapshot } from '../../../shared/fork/gate'
import { standInCliCall } from '../pairing-person/socket-cli-stand-in.test-fixture'
import {
  forkGateRelease,
  forkGateSnapshot,
  installForkGateSettings,
  resetForkGateForTests
} from './gate-service'

let userDataPath: string
let server: OrcaRuntimeRpcServer

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-gate-owner-'))
  installForkGateSettings(() => ({ forkGateSlots: 1 }))
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods: [...STATUS_METHODS, ...FORK_GATE_METHODS],
    userDataPath,
    enableWebSocket: false
  })
  await server.start()
})

afterEach(async () => {
  resetForkGateForTests()
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

const here = async <T>(method: string, params: unknown): Promise<T> =>
  (await new RuntimeClient(userDataPath, 10_000, null, null).call<T>(method, params)).result

async function elsewhere<T>(method: string, params: unknown): Promise<T> {
  const metadata = JSON.parse(readFileSync(join(userDataPath, 'orca-runtime.json'), 'utf8'))
  const reply = await standInCliCall('bash', metadata.transports[0].endpoint, {
    id: 'other',
    authToken: metadata.authToken,
    method,
    params
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's reply to `method`, whose result type the caller names.
  return (reply as { result: T }).result
}

describe.runIf(process.platform === 'linux' || process.platform === 'darwin')(
  'a build slot ticket',
  () => {
    it('is refused from another process and taken from its own', async () => {
      const held = await here<ForkGateAcquireResult>('fork.gate.acquire', { label: 'mine' })
      const ticket = held.ticket
      expect(held.granted).toBe(true)
      expect(await elsewhere('fork.gate.release', { ticket })).toEqual({ released: false })
      expect(forkGateSnapshot().holders).toHaveLength(1)
      expect(await here('fork.gate.release', { ticket })).toEqual({ released: true })
      expect(forkGateSnapshot().holders).toHaveLength(0)
    })

    it('is taken from a second command once the one that got it has exited', async () => {
      const held = await elsewhere<ForkGateAcquireResult>('fork.gate.acquire', { label: 'split' })
      expect(held.granted).toBe(true)
      expect(await elsewhere('fork.gate.release', { ticket: held.ticket })).toEqual({
        released: true
      })
      expect(forkGateSnapshot().holders).toHaveLength(0)
    })

    it('is in no list, for its holder or for others', async () => {
      const held = await here<ForkGateAcquireResult>('fork.gate.acquire', { label: 'mine' })
      const waits = await here<ForkGateAcquireResult>('fork.gate.acquire', { label: 'next' })
      for (const list of [
        await elsewhere<ForkGateSnapshot>('fork.gate.list', {}),
        await here<ForkGateSnapshot>('fork.gate.list', {})
      ]) {
        expect(list.holders.map((entry) => entry.label)).toEqual(['mine'])
        expect(list.waiting.map((entry) => entry.label)).toEqual(['next'])
        expect(JSON.stringify(list)).not.toContain(held.ticket)
        expect(JSON.stringify(list)).not.toContain(waits.ticket)
      }
    })

    it('goes back at the end of orca gate run', async () => {
      const code = await runForkGate(['build'], 'build', {
        call: here,
        note: () => {},
        start: () => ({ exit: Promise.resolve(4), kill: () => {} })
      })
      expect(code).toBe(4)
      expect(forkGateSnapshot().holders).toHaveLength(0)
    })

    it('is taken from a caller the host cannot name', async () => {
      const { ticket } = await here<ForkGateAcquireResult>('fork.gate.acquire', { label: 'mine' })
      expect(await forkGateRelease(ticket, async () => null)).toEqual({ released: true })
    })
  }
)
