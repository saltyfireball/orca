// BAD-1825: an agent that opens a plain Orca pane with a command, or submits a line into one, does
// not get the person's answer for what runs there. Through the real runtime socket, its admission,
// the dispatcher, forkRequireOwnerPerson and the process walk: the pane is a real shell this test
// registers as an Orca pane, the stand-in CLI runs under it, and the agent is a stand-in CLI under a
// process named claude (`exec -a`). terminal.send and terminal.create are stand-ins wrapped by the
// real forkWatchAgentTyping, as upstream's are in TERMINAL_METHODS.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { defineMethod } from '../../runtime/rpc/core'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { TERMINAL_METHODS } from '../../runtime/rpc/methods/terminal/terminal'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { pairingCallerReportParams } from '../../../shared/fork/pairing-caller-report-params'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { forkRequireOwnerPerson } from './pairing-person-rpc'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { FORK_AGENT_TYPING_WATCHED, forkWatchAgentTyping } from './terminal-agent-typed-methods'
import { forkAgentCreatesInFlight, forkNoteRendererPaneInput } from './terminal-agent-typed'
import { standInCliCall, standInPane, type StandInPane } from './socket-cli-stand-in.test-fixture'

const posix = process.platform === 'linux' || process.platform === 'darwin'

let releaseCreate: () => void = () => {}
let createHeld: Promise<void> = Promise.resolve()

const METHODS = forkWatchAgentTyping([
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
    name: 'terminal.send',
    permission: 'workspace',
    share: 'not-shared',
    params: z.object({
      terminal: z.string(),
      text: z.string().optional(),
      enter: z.boolean().optional()
    }),
    handler: async (params) => ({
      send: { handle: params.terminal, accepted: true, bytesWritten: params.text?.length ?? 0 }
    })
  }),
  defineMethod({
    name: 'terminal.create',
    permission: 'workspace',
    share: 'not-shared',
    params: z.object({ worktree: z.string().optional(), command: z.string().optional() }),
    handler: async () => {
      await createHeld
      return { terminal: { handle: 'term-new' } }
    }
  })
])

let userDataPath: string
let server: OrcaRuntimeRpcServer
const children: ChildProcess[] = []
const leaves = new Map<string, string>()
const panes: string[] = []

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-agent-typed-'))
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime, 'resolveLiveLeafForHandle').mockImplementation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads ptyId only.
    (handle: string) => (leaves.has(handle) ? { ptyId: leaves.get(handle) } : null) as never
  )
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: METHODS,
    userDataPath,
    enableWebSocket: false
  })
  await server.start()
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  releaseCreate()
  createHeld = Promise.resolve()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  leaves.clear()
  for (const ptyId of panes.splice(0)) {
    unregisterPty(ptyId)
  }
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

function socket(): { endpoint: string; authToken: string } {
  const { transports, authToken } = readRuntimeMetadata(userDataPath)!
  return { endpoint: transports[0]!.endpoint, authToken: authToken! }
}

/** A plain shell registered as Orca pane `ptyId` (terminal `handle`), where the owner command (or
 *  `request`) runs. */
function pane(
  ptyId: string,
  handle: string,
  request: { method: string; params: Record<string, unknown> } = {
    method: 'test.ownerOnly',
    params: {}
  }
): StandInPane {
  const { endpoint, authToken } = socket()
  const shell = standInPane(endpoint, { id: request.method, authToken, ...request }, children)
  registerPty({ ptyId, worktreeId: null, sessionId: null, paneKey: null, pid: shell.pid })
  panes.push(ptyId)
  leaves.set(handle, ptyId)
  return shell
}

/** A terminal call from a stand-in orca CLI under `argv0` (claude: an agent). */
function call(argv0: string, method: string, params: Record<string, unknown>) {
  const { endpoint, authToken } = socket()
  return standInCliCall(argv0, endpoint, { id: method, authToken, method, params })
}

const refusal = (response: Record<string, unknown>) =>
  (response.error as { message?: string } | undefined)?.message ?? ''

describe.runIf(posix)('an owner command in a pane an agent typed into waits for a person', () => {
  it("refuses with no window after an agent's terminal send, and not before", async () => {
    const shell = pane('pty-a', 'term-a')
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
    const sent = await call('claude', 'terminal.send', {
      terminal: 'term-a',
      text: 'orca resume-all',
      enter: true
    })
    // The agent's own send is unchanged.
    expect(sent).toMatchObject({ ok: true, result: { send: { accepted: true, bytesWritten: 15 } } })
    const response = await shell.run()
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(
      /^Refused: .*an Orca terminal where an agent .*claude.* typed/
    )
  })

  it('asks the person in the window, and goes on their yes', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    const shell = pane('pty-b', 'term-b')
    await call('claude', 'terminal.send', { terminal: 'term-b', text: 'orca resume-all\r' })
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
    expect(asks[0]!.askedBy).toMatch(/an Orca terminal where an agent/)
  })

  it('goes at once again once the person submits a line there; a launch write does not count', async () => {
    const shell = pane('pty-c', 'term-c')
    await call('claude', 'terminal.send', { terminal: 'term-c', text: 'x', enter: true })
    forkNoteRendererPaneInput('pty-c', 'launch', 'orca resume-all\r')
    forkNoteRendererPaneInput('pty-c', 'driving', 'orca resume')
    expect((await shell.run()).ok).toBe(false)
    forkNoteRendererPaneInput('pty-c', 'driving', '\r')
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
  })

  it("a person's own orca terminal send from their shell leaves the pane theirs", async () => {
    const shell = pane('pty-d', 'term-d')
    await call('claude', 'terminal.send', { terminal: 'term-d', text: 'x', enter: true })
    // BAD-1863: the person's shell is their own pane; a plain shell the host started is no person.
    const own = pane('pty-d-own', 'term-d-own', {
      method: 'terminal.send',
      params: { terminal: 'term-d', text: 'orca resume-all', enter: true }
    })
    expect(await own.run()).toMatchObject({ ok: true })
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
  })

  it("an agent's send that submits nothing, or a create with no command, marks nothing", async () => {
    const shell = pane('pty-e', 'term-e')
    await call('claude', 'terminal.send', { terminal: 'term-e', text: 'orca resume-all' })
    leaves.set('term-new', 'pty-e')
    expect(await call('claude', 'terminal.create', { worktree: 'id:w' })).toMatchObject({
      ok: true,
      result: { terminal: { handle: 'term-new' } }
    })
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
  })

  it("refuses in a pane an agent's orca terminal create started with a command, even before the create answered", async () => {
    createHeld = new Promise((resolve) => {
      releaseCreate = resolve
    })
    const shell = pane('pty-new', 'term-new')
    const created = call('claude', 'terminal.create', {
      worktree: 'id:w',
      command: 'orca resume-all'
    })
    // The create is in flight: the walk that ends at a pane waits for it to be marked.
    await vi.waitFor(() => expect(createInFlight()).toBe(true))
    const owner = shell.run()
    setTimeout(() => releaseCreate(), 300)
    expect((await created).ok).toBe(true)
    const response = await owner
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(/an Orca terminal where an agent/)
  })
})

function createInFlight(): boolean {
  return forkAgentCreatesInFlight() > 0
}

describe('upstream terminal methods are watched', () => {
  it('wraps terminal.send, terminal.create and terminal.split in TERMINAL_METHODS', () => {
    const watched = TERMINAL_METHODS.filter((method) => FORK_AGENT_TYPING_WATCHED in method).map(
      (method) => method.name
    )
    expect(watched.sort()).toEqual(['terminal.create', 'terminal.send', 'terminal.split'])
  })
})
