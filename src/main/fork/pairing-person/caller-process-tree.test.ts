// BAD-1731: an agent that clears its markers (`env -u CLAUDECODE ... orca`) is still an agent. The
// orca CLI sends its process id over the runtime socket and the host reads who started it. Through
// the real runtime socket, its admission, the dispatcher and forkRequireOwnerPerson; the agent is a
// real process named claude (`exec -a`), the person a plain shell. Since BAD-1761 the stand-in CLI
// is a node process that connects to the socket itself, as the host walks from the socket's peer.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { defineMethod } from '../../runtime/rpc/core'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { RuntimeClient } from '../../../cli/runtime/client'
import { pairingCallerReportParams } from '../../../shared/fork/pairing-caller-report-params'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { forkRequireOwnerPerson } from './pairing-person-rpc'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { forkCallerProcessAgent, setForkCallerProcessRead } from './caller-process-tree'
import { setForkSocketPeerPidRead } from './socket-peer-pid'
import {
  idleProcessUnder,
  standInCliCall,
  type StandInClaim
} from './socket-cli-stand-in.test-fixture'

const posix = process.platform === 'linux' || process.platform === 'darwin'

const METHODS = [
  ...STATUS_METHODS,
  defineMethod({
    name: 'test.ownerOnly',
    permission: 'host-admin',
    share: 'not-shared',
    params: z.object(pairingCallerReportParams()),
    handler: async (params, ctx) => {
      await forkRequireOwnerPerson(ctx, 'resume-all', params, 'Test.')
      return { done: true }
    }
  }),
  defineMethod({
    name: 'test.socketCaller',
    permission: 'host-admin',
    share: 'not-shared',
    params: null,
    handler: async (_params, ctx) => ({
      pid: ctx.forkSocketCallerPid ?? 'none',
      peer: (await ctx.forkSocketPeerPid?.()) ?? 'none'
    })
  })
]

let userDataPath: string
let server: OrcaRuntimeRpcServer
const children: ChildProcess[] = []

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-caller-tree-'))
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods: METHODS,
    userDataPath,
    enableWebSocket: false
  })
  await server.start()
  // The test itself may run inside an agent: every call below reports no marker.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  setForkCallerProcessRead(null)
  setForkSocketPeerPidRead(null)
  vi.unstubAllEnvs()
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

/** The call as the orca CLI makes it, from a stand-in CLI under `argv0`: no marker, no terminal,
 *  and the process id it sends (its own unless the test forges one). */
function ownerOnly(argv0: string, claim: StandInClaim = 'own'): Promise<Record<string, unknown>> {
  const { transports, authToken } = readRuntimeMetadata(userDataPath)!
  return standInCliCall(
    argv0,
    transports[0]!.endpoint,
    { id: 'req-1', authToken, method: 'test.ownerOnly', params: {} },
    claim
  )
}

const refusal = (response: Record<string, unknown>) =>
  (response.error as { message?: string } | undefined)?.message ?? ''

describe.runIf(posix)('the person check reads the process tree of the orca CLI', () => {
  it('reads a CLI under an agent with its markers cleared as an agent', async () => {
    const response = await ownerOnly('claude')
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(/^Refused: .*an agent \(the orca CLI runs under claude/)
  })

  it('asks the person for it in the app, and goes on their yes', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    const response = await ownerOnly('codex')
    expect(response).toMatchObject({ ok: true, result: { done: true } })
    expect(asks).toHaveLength(1)
    expect(asks[0]!.askedBy).toMatch(/runs under codex/)
  })

  it("lets a person's plain shell through at once", async () => {
    const response = await ownerOnly('bash')
    expect(response).toMatchObject({ ok: true, result: { done: true } })
  })

  it('reads a call with no process id, or one of no running process, as no person', async () => {
    expect(refusal(await ownerOnly('bash', 'none'))).toMatch(/spoke the runtime socket without/)
    const gone = spawn('true')
    await new Promise((resolve) => gone.once('exit', resolve))
    expect(refusal(await ownerOnly('bash', gone.pid!))).toMatch(
      new RegExp(`named process ${gone.pid} while process \\d+ connected`)
    )
  })

  it('reads a CLI detached from the shell that started it as no person', async () => {
    setForkCallerProcessRead(async (pid) =>
      pid === 5000 ? { ppid: 1, command: 'node orca devices deny x' } : null
    )
    expect(await forkCallerProcessAgent(5000)).toMatch(/detached/)
  })

  it('the orca CLI sends its process id, which the host reads from the socket', async () => {
    const client = new RuntimeClient(userDataPath, 10_000, null, null)
    const reply = await client.call<{ pid: number | string; peer: number | string }>(
      'test.socketCaller',
      {}
    )
    expect(reply.result.pid).toBe(process.pid)
    // BAD-1761: and the kernel names the same process as the socket's peer.
    expect(reply.result.peer).toBe(process.pid)
  })
})

// BAD-1761: the sent process id is the caller's own word. The host walks from the process the
// kernel names as the socket's peer, and reads a request naming any other process as an agent's.
describe.runIf(posix)('the person check walks from the socket peer, not the sent pid', () => {
  it("refuses an agent that names a person's plain shell", async () => {
    const person = await idleProcessUnder('bash', children)
    const response = await ownerOnly('claude', person)
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(
      new RegExp(`^Refused: .*named process ${person} while process \\d+ connected`)
    )
  })

  it("refuses an agent that names the host's own process", async () => {
    const response = await ownerOnly('claude', process.pid)
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(new RegExp(`named process ${process.pid} while process`))
  })

  it('asks the person when a forged pid comes with a window, and goes on their yes', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    const person = await idleProcessUnder('bash', children)
    const response = await ownerOnly('codex', person)
    expect(response).toMatchObject({ ok: true, result: { done: true } })
    expect(asks[0]!.askedBy).toMatch(new RegExp(`named process ${person} while process`))
  })

  it('reads a socket whose peer cannot be read as no person, even from a plain shell', async () => {
    setForkSocketPeerPidRead(async () => null)
    const response = await ownerOnly('bash')
    expect(refusal(response)).toMatch(/whose socket peer could not be read/)
  })

  it('walks from the peer the kernel names (a stubbed peer under an agent)', async () => {
    // The stand-in sends its own pid; the stubbed peer reader names a process under claude instead.
    const agent = await idleProcessUnder('claude', children)
    setForkSocketPeerPidRead(async () => agent)
    const response = await ownerOnly('bash', agent)
    expect(refusal(response)).toMatch(/an agent \(the orca CLI runs under claude/)
  })
})
