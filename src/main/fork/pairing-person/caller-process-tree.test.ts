// BAD-1731: an agent that clears its markers (`env -u CLAUDECODE ... orca`) is still an agent. The
// orca CLI sends its process id over the runtime socket and the host reads who started it. Through
// the real runtime socket, its admission, the dispatcher and forkRequireOwnerPerson; the agent is a
// real process named claude (`exec -a`), the person a plain shell.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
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
import { sendRequest } from '../../runtime/rpc/server/runtime-rpc-test-harness'
import { RuntimeClient } from '../../../cli/runtime/client'
import { pairingCallerReportParams } from '../../../shared/fork/pairing-caller-report-params'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { forkRequireOwnerPerson } from './pairing-person-rpc'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { forkCallerProcessAgent, setForkCallerProcessRead } from './caller-process-tree'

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
    handler: (_params, ctx) => ({ pid: ctx.forkSocketCallerPid ?? 'none' })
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
  vi.unstubAllEnvs()
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

/** A shell named `argv0` running `sleep`; returns the pid of the sleep (the stand-in orca CLI). */
async function cliUnder(argv0: string): Promise<number> {
  const child = spawn('bash', ['-c', `exec -a ${argv0} bash -c 'sleep 60; :'`], {
    stdio: 'ignore'
  })
  children.push(child)
  for (let i = 0; i < 200; i++) {
    try {
      const pid = Number(execFileSync('pgrep', ['-P', String(child.pid)], { encoding: 'utf8' }))
      if (pid > 1) {
        return pid
      }
    } catch {
      // Not started yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('the stand-in CLI did not start')
}

/** The call as the orca CLI makes it: no marker, no terminal, and the process id it sends. */
async function ownerOnly(callerProcessId?: number): Promise<Record<string, unknown>> {
  const { transports, authToken } = readRuntimeMetadata(userDataPath)!
  return sendRequest(transports[0]!.endpoint, {
    id: 'req-1',
    authToken,
    method: 'test.ownerOnly',
    params: {},
    // Undefined sends none, as the socket spoken by hand would.
    callerProcessId
  })
}

const refusal = (response: Record<string, unknown>) =>
  (response.error as { message?: string } | undefined)?.message ?? ''

describe.runIf(posix)('the person check reads the process tree of the orca CLI', () => {
  it('reads a CLI under an agent with its markers cleared as an agent', async () => {
    const response = await ownerOnly(await cliUnder('claude'))
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(/^Refused: .*an agent \(the orca CLI runs under claude/)
  })

  it('asks the person for it in the app, and goes on their yes', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    const response = await ownerOnly(await cliUnder('codex'))
    expect(response).toMatchObject({ ok: true, result: { done: true } })
    expect(asks).toHaveLength(1)
    expect(asks[0]!.askedBy).toMatch(/runs under codex/)
  })

  it("lets a person's plain shell through at once", async () => {
    const response = await ownerOnly(await cliUnder('bash'))
    expect(response).toMatchObject({ ok: true, result: { done: true } })
  })

  it('reads a call with no process id, or one of no running process, as no person', async () => {
    expect(refusal(await ownerOnly())).toMatch(/spoke the runtime socket without/)
    const gone = spawn('true')
    await new Promise((resolve) => gone.once('exit', resolve))
    expect(refusal(await ownerOnly(gone.pid))).toMatch(/no such process runs/)
  })

  it('reads a CLI detached from the shell that started it as no person', async () => {
    setForkCallerProcessRead(async (pid) =>
      pid === 5000 ? { ppid: 1, command: 'node orca devices deny x' } : null
    )
    expect(await forkCallerProcessAgent(5000)).toMatch(/detached/)
  })

  it('the orca CLI sends its process id, which the host reads from the socket', async () => {
    const client = new RuntimeClient(userDataPath, 10_000, null, null)
    const reply = await client.call<{ pid: number | string }>('test.socketCaller', {})
    expect(reply.result.pid).toBe(process.pid)
  })
})
