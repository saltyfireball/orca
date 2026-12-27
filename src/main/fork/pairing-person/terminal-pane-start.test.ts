// BAD-1862: every way an RPC call starts a pane, or types into one, marks it when an agent called,
// whatever the method is named. Through the real runtime socket, its admission, the dispatcher (which
// carries the caller down), the real spawn commit (publishCommittedPtySpawn registers the pane's shell
// as the real spawn does), the real runtime writer and the real desktop surface, then
// forkRequireOwnerPerson and the process walk. The route handlers are stand-ins named as upstream's
// are: each does what its real one does at the end, a spawn commit, a runtime write or a window tab.
import { AsyncLocalStorage } from 'node:async_hooks'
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
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../../runtime/construction/runtime-desktop-surface'
import { publishCommittedPtySpawn } from '../../ipc/pty/spawn/spawn-commit-publication'
import { writePtyFromRuntimeController } from '../../ipc/pty/runtime/runtime-pty-write'
import { pairingCallerReportParams } from '../../../shared/fork/pairing-caller-report-params'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { forkRequireOwnerPerson } from './pairing-person-rpc'
import { setForkPairingPersonConfirm } from './pairing-person-gate'
import { forkNoteRendererPaneInput } from './terminal-agent-typed'
import { standInCliCall, standInPane, type StandInPane } from './socket-cli-stand-in.test-fixture'

const posix = process.platform === 'linux' || process.platform === 'darwin'
const LEAF = '11111111-1111-4111-8111-111111111111'
// Runs code outside every call, as the window's own spawn (over its IPC) runs.
const outsideAnyCall = AsyncLocalStorage.snapshot()

// The shell each route's pane runs, by the pane id the route is asked to start.
const shells = new Map<string, StandInPane>()

/** What the real spawn publishes once a pane's process runs (both lanes: the window's and the runtime's). */
function commitSpawn(ptyId: string, tabId: string): void {
  const shell = shells.get(ptyId)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commit reads only these fields of a plain shell spawn with no runtime.
  publishCommittedPtySpawn({
    state: {
      deps: { sendPtySpawnedToRenderer: () => {} },
      args: { cols: 80, rows: 24 },
      result: { id: ptyId, pid: shell.pid }
    },
    nativeWindowsConptySpawn: false,
    seedPaneKey: null,
    registration: { store: undefined, worktreeId: null, freshSpawn: true },
    preAllocatedHandle: null,
    paneKey: `${tabId}:${LEAF}`,
    resumeArgvDropped: false,
    codexLaunchEnv: undefined,
    initiallyHidden: false,
    hiddenDelivery: 'runtime-owned',
    response: { id: ptyId }
  } as never)
}

const paneParams = z.object({ pane: z.string(), command: z.string().optional() })
const route = (name: string) =>
  defineMethod({
    name,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: paneParams,
    handler: async (params) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      commitSpawn(params.pane, `tab-${params.pane}`)
      return { pane: params.pane }
    }
  })

// The routes BAD-1862 names, the one BAD-1825 watched, and a method no list names.
const SPAWN_ROUTES = [
  'session.tabs.createTerminal',
  'worktree.create',
  'folderWorkspace.create',
  'terminal.create',
  'test.aMethodAddedLater'
]

const METHODS = [
  ...STATUS_METHODS,
  defineMethod({
    name: 'test.ownerOnly',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: z.object(pairingCallerReportParams()),
    handler: async (params, ctx) => {
      await forkRequireOwnerPerson(ctx, 'resume-all', params, 'Test.')
      return { done: true }
    }
  }),
  ...SPAWN_ROUTES.map(route),
  // The agent-teams tmux shim's send-keys: the runtime writes the keys into the pane.
  defineMethod({
    name: 'agentTeams.tmuxCompat',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: z.object({ pane: z.string(), keys: z.string() }),
    handler: async (params) => ({
      written: writePtyFromRuntimeController({}, params.pane, params.keys, 'driving')
    })
  }),
  // A tab the window is asked to open (no workspace, or a window-owned session tab): the window spawns.
  defineMethod({
    name: 'test.windowTab',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: paneParams,
    handler: async (params) =>
      getRuntimeDesktopSurface().requestRenderer(1, {
        channel: 'terminal:requestTabCreate',
        replyChannel: 'terminal:tabCreateReply',
        timeoutMs: 1000,
        timeoutMessage: 'timed out',
        payload: { pane: params.pane }
      })
  })
]

let userDataPath: string
let server: OrcaRuntimeRpcServer
const children: ChildProcess[] = []

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-pane-start-'))
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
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
  setRuntimeDesktopSurface(null)
  vi.unstubAllEnvs()
  for (const ptyId of shells.keys()) {
    unregisterPty(ptyId)
  }
  shells.clear()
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

/** The shell pane `ptyId` will run, where the owner command is run. */
function shellFor(ptyId: string): StandInPane {
  const { endpoint, authToken } = socket()
  const shell = standInPane(
    endpoint,
    { id: 'owner', authToken, method: 'test.ownerOnly', params: {} },
    children
  )
  shells.set(ptyId, shell)
  return shell
}

/** A call from a stand-in orca CLI under `argv0` (claude: an agent). */
function call(argv0: string, method: string, params: Record<string, unknown>) {
  const { endpoint, authToken } = socket()
  return standInCliCall(argv0, endpoint, { id: method, authToken, method, params })
}

/** BAD-1863: a call from the person's own shell, an Orca pane of theirs (the test's own child shell
 *  is a program the host started, no person). */
async function personCall(method: string, params: Record<string, unknown>) {
  const { endpoint, authToken } = socket()
  const shell = standInPane(endpoint, { id: method, authToken, method, params }, children)
  registerPty({
    ptyId: 'pty-person-own',
    worktreeId: null,
    sessionId: null,
    paneKey: null,
    pid: shell.pid
  })
  try {
    return await shell.run()
  } finally {
    unregisterPty('pty-person-own')
  }
}

const refusal = (response: Record<string, unknown>) =>
  (response.error as { message?: string } | undefined)?.message ?? ''

describe.runIf(posix)('every route that starts a pane marks it when an agent called', () => {
  it.each(SPAWN_ROUTES)(
    "an owner command in a pane an agent's %s started waits for a person, with a command or none",
    async (method) => {
      const withCommand = shellFor('pty-cmd')
      const plain = shellFor('pty-plain')
      expect(
        await call('claude', method, { pane: 'pty-cmd', command: 'orca resume-all' })
      ).toMatchObject({ ok: true })
      expect(await call('claude', method, { pane: 'pty-plain' })).toMatchObject({ ok: true })
      for (const shell of [withCommand, plain]) {
        const response = await shell.run()
        expect(response.ok).toBe(false)
        expect(refusal(response)).toMatch(/an Orca terminal where an agent .*claude/)
      }
    }
  )

  it.each(SPAWN_ROUTES)("a person's own %s leaves the pane theirs", async (method) => {
    const shell = shellFor('pty-own')
    await personCall(method, { pane: 'pty-own', command: 'orca resume-all' })
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
  })

  it("a pane the window spawns outside any call is the person's", async () => {
    const shell = shellFor('pty-window')
    commitSpawn('pty-window', 'tab-window')
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
  })

  it("the tmux shim's send-keys from an agent marks the pane, and the person's line clears it", async () => {
    const shell = shellFor('pty-team')
    commitSpawn('pty-team', 'tab-team')
    expect(
      await call('claude', 'agentTeams.tmuxCompat', { pane: 'pty-team', keys: 'x\r' })
    ).toMatchObject({ ok: true })
    expect((await shell.run()).ok).toBe(false)
    forkNoteRendererPaneInput('pty-team', 'driving', '\r')
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
    await call('claude', 'agentTeams.tmuxCompat', { pane: 'pty-team', keys: 'orca resume' })
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
  })

  it("a tab an agent asks the window to open is the agent's, whichever comes first, spawn or reply", async () => {
    let order: 'reply-first' | 'spawn-first' = 'reply-first'
    setRuntimeDesktopSurface({
      showNotification: () => false,
      hasWindow: () => true,
      hasLiveRenderer: () => true,
      sendToWindow: () => true,
      requestRenderer: async <T>(_windowId: number, request: { payload: object }) => {
        const pane = (request.payload as { pane: string }).pane
        const spawn = () => outsideAnyCall(() => commitSpawn(pane, `tab-${pane}`))
        if (order === 'spawn-first') {
          spawn()
        } else {
          setTimeout(spawn, 50)
        }
        return { requestId: 'r', tabId: `tab-${pane}` } as T
      }
    })
    const late = shellFor('pty-late')
    await call('claude', 'test.windowTab', { pane: 'pty-late' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect((await late.run()).ok).toBe(false)
    order = 'spawn-first'
    const early = shellFor('pty-early')
    await call('claude', 'test.windowTab', { pane: 'pty-early' })
    expect((await early.run()).ok).toBe(false)
    const own = shellFor('pty-person-tab')
    await personCall('test.windowTab', { pane: 'pty-person-tab' })
    expect(await own.run()).toMatchObject({ ok: true, result: { done: true } })
  })
})
