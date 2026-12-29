// BAD-1227: the install a phone or paired client asks for (updater.install) waits, without a
// dialog, for a chat mid-turn, tells the caller what it waits on, and lands in the trace. The real
// updater.install RPC method, the real updater class, the real restart guard wiring and a real
// chat host with a chat mid-turn; electron, the loaded updater service (the guard's menu reads it)
// and the native install itself are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showMessageBox: vi.fn()
}))
const trace = vi.hoisted(() => ({ record: vi.fn() }))
const relay = vi.hoisted(() => ({ attached: new Set<string>() }))

vi.mock('electron', () => ({
  app: {
    prependListener: vi.fn(),
    on: vi.fn(),
    whenReady: () => new Promise(() => undefined),
    focus: vi.fn(),
    quit: vi.fn(),
    getVersion: () => '1.0.0',
    isPackaged: true
  },
  dialog: { showMessageBox: electron.showMessageBox },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      electron.handlers.set(channel, handler),
    removeHandler: (channel: string) => electron.handlers.delete(channel)
  },
  powerMonitor: { on: vi.fn() }
}))
vi.mock('../../updater/updater-service-slot', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLoadedUpdateStatus: () => ({ state: 'downloaded', version: '2.0.0' }),
  isQuittingForUpdate: () => false,
  loadUpdaterService: async () => ({ quitAndInstall: vi.fn() })
}))
vi.mock('../../updater/linux-package/linux-update-package-type', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLinuxPackageType: () => 'appimage'
}))
vi.mock('../../menu/register-app-menu', () => ({ rebuildAppMenu: vi.fn() }))
vi.mock('../../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: trace.record
}))
// Upstream's provider relay keeps the chats named here at quit (none unless a test says so).
vi.mock('../../provider-relay/app-provider-relays', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasAttachedProviderRelay: (chatKey: string) => relay.attached.has(chatKey)
}))

import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { configureRemoteServerUpdater } from '../../runtime/hosts/management/remote-server-updater'
import { UPDATER_METHODS } from '../../runtime/rpc/methods/updater/updater'
import type { InstallRequests } from '../../updater/install/install-requests'
import { UpdaterSetup } from '../../updater/lifecycle/updater-setup'
import { FORK_UPDATE_INSTALL_WAIT_CHANNELS } from '../../../shared/fork/update-install-wait'
import type { RemoteServerUpdateInstallResult } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { RESTART_GUARD_DECISION_TRACE } from './restart-guard-decision-trace'
import { installForkRestartGuard, readBusyChats } from './restart-guard'
import type { RemoteServerUpdateEntry } from '../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import type { StateCreator, StoreApi } from 'zustand'

const CHAT = '5d2e8a1c-4b7f-4c39-8e61-a0b3c5d7e9f2'
const RUNTIME = 'runtime-under-test'

let rig: QueuedMessageTestRig
let installs: string[]

/** The real updater, as packaged with a downloaded update; only its native install is recorded. */
function downloadedUpdater(): UpdaterSetup {
  const updater = new UpdaterSetup()
  const state = updater as unknown as {
    isInitialized: boolean
    updater: {
      status: { status: { state: 'downloaded'; version: string } }
      installs: Pick<InstallRequests, 'request'>
    }
  }
  state.isInitialized = true
  state.updater.status.status = { state: 'downloaded', version: '2.0.0' }
  vi.spyOn(state.updater.installs, 'request').mockImplementation((trigger) => {
    installs.push(trigger)
    return { accepted: true }
  })
  return updater
}

/** The phone's Restart Orca: the updater.install method a paired client calls. */
async function remoteInstall(): Promise<RemoteServerUpdateInstallResult> {
  const method = UPDATER_METHODS.find((entry) => entry.name === 'updater.install')!
  const handler = method.handler as (
    params: unknown,
    ctx: { runtime: { parts: { host: { getRuntimeId: () => string } } } }
  ) => Promise<RemoteServerUpdateInstallResult>
  return handler(null, { runtime: { parts: { host: { getRuntimeId: () => RUNTIME } } } })
}

function decisions(): unknown[] {
  return trace.record.mock.calls
    .filter(([name]) => name === RESTART_GUARD_DECISION_TRACE)
    .map(([, data]) => data)
}

async function openChat(agent: 'claude' | 'codex'): Promise<void> {
  // The rig's chat is a Codex one unless it is told Claude.
  rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    ...(agent === 'claude' ? { agent } : {})
  })
  setStructuredAgentSessionHost(rig.host)
}

describe('an install a phone or paired client asks for (BAD-1227)', () => {
  beforeEach(() => {
    vi.stubEnv('APPIMAGE', '/tmp/blackfish.AppImage') // Linux updates itself only as an AppImage
    installs = []
    trace.record.mockClear()
    relay.attached.clear()
    installForkRestartGuard()
    const updater = downloadedUpdater()
    configureRemoteServerUpdater(
      {
        getSnapshot: (runtimeId) => updater.getRemoteServerUpdaterSnapshot(runtimeId),
        check: (runtimeId) => updater.getRemoteServerUpdaterSnapshot(runtimeId),
        download: (runtimeId) => updater.getRemoteServerUpdaterSnapshot(runtimeId),
        install: (runtimeId) => updater.installRemoteServerUpdate(runtimeId)
      },
      'interactive'
    )
  })
  afterEach(async () => {
    // Ends any wait a test left, so the next starts with none.
    await electron.handlers.get(FORK_UPDATE_INSTALL_WAIT_CHANNELS.stop)?.({ sender: undefined })
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
  })

  it('waits for a chat mid-turn, says what it waits on, and installs when the wait ends', async () => {
    await openChat('codex')
    await rig.workingSend()

    const result = await remoteInstall()

    expect(result).toMatchObject({
      accepted: true,
      targetVersion: '2.0.0',
      runtimeId: RUNTIME,
      waiting: { chats: 1, terminals: 0, names: ['work on this'] }
    })
    await Promise.resolve()
    expect(installs).toEqual([])
    expect(electron.showMessageBox).not.toHaveBeenCalled()
    expect(decisions()).toEqual([
      {
        kind: 'update',
        outcome: 'waiting',
        reason: 'when-idle',
        source: 'remote',
        busy: 1,
        chats: 1,
        terminals: 0,
        questions: 0
      }
    ])

    // A second tap joins the same wait; nothing installs twice.
    expect((await remoteInstall()).waiting).toEqual({
      chats: 1,
      terminals: 0,
      names: ['work on this']
    })
    expect(installs).toEqual([])
  })

  it('installs at once with nothing busy, and says nothing waits', async () => {
    await openChat('codex')

    const result = await remoteInstall()

    expect(result.waiting).toBeUndefined()
    await vi.waitFor(() => expect(installs).toEqual(['remote']))
    expect(decisions()).toEqual([
      {
        kind: 'update',
        outcome: 'skipped',
        reason: 'no-busy',
        source: 'remote',
        busy: 0,
        chats: 0,
        terminals: 0,
        questions: 0
      }
    ])
  })
})

describe('a chat upstream provider relay keeps across a restart (BAD-1227)', () => {
  afterEach(async () => {
    relay.attached.clear()
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
  })

  it('does not hold a quit, and holds an update install only for a Claude chat', async () => {
    await openChat('codex')
    await rig.workingSend()
    expect(readBusyChats('quit')).toHaveLength(1)

    relay.attached.add(CHAT)
    expect(readBusyChats('quit')).toEqual([])
    expect(readBusyChats('update')).toEqual([])
  })

  it('still holds an update install for a relay-kept Claude chat (its hook call, BAD-1057)', async () => {
    await openChat('claude')
    await rig.workingSend()
    relay.attached.add(CHAT)

    expect(readBusyChats('quit')).toEqual([])
    expect(readBusyChats('update')).toHaveLength(1)
  })
})

// BAD-1246: the desktop's paired-server row says what the server waits on, through the real
// wiring: the desktop's update store calls the real updater RPC methods (install and getStatus) of
// the real updater and guard, and the row reads the entry the store keeps.
// The desktop modules load at run time: the main typecheck has no renderer `@/` paths.
const DESKTOP_STORE =
  '../../../renderer/src/store/slices/runtime-host-updates/remote-server-updates'
const DESKTOP_ROW =
  '../../../renderer/src/components/settings/runtime-environments/server-rows/runtime-server-row-meta'

type DesktopUpdateState = {
  remoteServerUpdates: Map<string, RemoteServerUpdateEntry>
  // Read by upstream's start (v1.4.308): pairing refusals and each server's pairing revision.
  runtimeStatusByEnvironmentId: Map<string, unknown>
  runtimeEnvironments: { id: string; createdAt: number; pairingRevision?: number }[]
  startRemoteServerUpdates: (environmentIds?: readonly string[]) => Promise<void>
}
type DesktopUpdateStore = Pick<StoreApi<DesktopUpdateState>, 'getState' | 'setState'>
type ProblemLine = (input: Record<string, unknown>) => { text: string } | null

describe("the desktop's server row while the server holds the install (BAD-1246)", () => {
  const ENV = 'env-desktop'
  let runtimeId: string
  let updater: UpdaterSetup

  async function call(method: string): Promise<unknown> {
    const entry = UPDATER_METHODS.find((candidate) => candidate.name === method)!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the updater methods take no params and read only the runtime id from their context.
    const handler = entry.handler as (
      params: unknown,
      ctx: { runtime: { parts: { host: { getRuntimeId: () => string } } } }
    ) => unknown
    return handler(null, { runtime: { parts: { host: { getRuntimeId: () => runtimeId } } } })
  }

  const ok = (result: unknown) => ({ id: 'rpc', ok: true, result, _meta: { runtimeId } })

  async function desktopStore(): Promise<DesktopUpdateStore> {
    vi.stubGlobal('window', {
      // The store's waits (download polls, the wait follow) run at once.
      setTimeout: (run: () => void) => setTimeout(run, 0),
      api: {
        runtimeEnvironments: {
          call: async ({ method }: { method: string }) => ok(await call(method)),
          getStatus: async () => ok({ runtimeId, appVersion: installs.length ? '2.0.0' : '1.0.0' })
        }
      }
    })
    const { create } = await import('zustand')
    const {
      createRemoteServerUpdatesSlice
    }: { createRemoteServerUpdatesSlice: StateCreator<DesktopUpdateState> } = await import(
      /* @vite-ignore */ DESKTOP_STORE
    )
    const store: DesktopUpdateStore = create<DesktopUpdateState>()(createRemoteServerUpdatesSlice)
    getRuntimeServerProblemLine = (await import(/* @vite-ignore */ DESKTOP_ROW))
      .getRuntimeServerProblemLine
    store.setState({
      runtimeStatusByEnvironmentId: new Map(),
      runtimeEnvironments: [{ id: ENV, createdAt: 1 }],
      remoteServerUpdates: new Map([
        [
          ENV,
          {
            environmentId: ENV,
            name: 'Build box',
            phase: 'available',
            currentVersion: '1.0.0',
            targetVersion: '2.0.0',
            progress: null,
            runtimeId,
            liveTabCount: 0,
            liveLeafCount: 0,
            support: null,
            error: null
          }
        ]
      ])
    })
    return store
  }

  let getRuntimeServerProblemLine: ProblemLine

  function rowLine(store: DesktopUpdateStore): string | null {
    const entry = store.getState().remoteServerUpdates.get(ENV)
    return (
      getRuntimeServerProblemLine({
        environment: { lastUsedAt: null },
        row: {
          accessRevoked: false,
          serverReplaced: false,
          problem: null,
          probeFailed: false,
          compatibilityBlocked: false
        },
        remoteUpdate: entry,
        managedStatusError: null,
        managedSummary: null,
        address: null
      })?.text ?? null
    )
  }

  beforeEach(() => {
    installs = []
    runtimeId = RUNTIME
    installForkRestartGuard()
    updater = new UpdaterSetup()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real updater's own protected fields, set as a packaged build with an update offered has them.
    const state = updater as unknown as {
      isInitialized: boolean
      updater: {
        status: { status: { state: string; version: string } }
        installs: Pick<InstallRequests, 'request'>
      }
    }
    state.isInitialized = true
    state.updater.status.status = { state: 'available', version: '2.0.0' }
    // The native install is recorded; the server then comes back as a new process.
    vi.spyOn(state.updater.installs, 'request').mockImplementation((trigger) => {
      installs.push(trigger)
      runtimeId = 'runtime-after-update'
      return { accepted: true }
    })
    configureRemoteServerUpdater(
      {
        getSnapshot: (id) => updater.getRemoteServerUpdaterSnapshot(id),
        check: (id) => updater.getRemoteServerUpdaterSnapshot(id),
        download: (id) => {
          state.updater.status.status = { state: 'downloaded', version: '2.0.0' }
          return updater.getRemoteServerUpdaterSnapshot(id)
        },
        install: (id) => updater.installRemoteServerUpdate(id)
      },
      'interactive'
    )
  })
  afterEach(async () => {
    await electron.handlers.get(FORK_UPDATE_INSTALL_WAIT_CHANNELS.stop)?.({ sender: undefined })
    vi.unstubAllGlobals()
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
  })

  it('says what the server waits on, and clears when someone stops the wait there', async () => {
    await openChat('codex')
    await rig.workingSend()
    const store = await desktopStore()

    await store.getState().startRemoteServerUpdates([ENV])

    expect(store.getState().remoteServerUpdates.get(ENV)).toMatchObject({
      phase: 'downloaded',
      installWaiting: { chats: 1, terminals: 0, names: ['work on this'] }
    })
    expect(rowLine(store)).toBe(
      'Waiting for 1 chat (work on this) to finish. Orca restarts by itself once they do.'
    )

    // Stop Waiting on the server: nothing installs, and the row offers the update again.
    await electron.handlers.get(FORK_UPDATE_INSTALL_WAIT_CHANNELS.stop)?.({ sender: undefined })
    await vi.waitFor(() =>
      expect(store.getState().remoteServerUpdates.get(ENV)?.phase).toBe('available')
    )
    expect(store.getState().remoteServerUpdates.get(ENV)?.installWaiting).toBeUndefined()
    expect(rowLine(store)).toBeNull()
    expect(installs).toEqual([])
  })

  it('clears when the install goes ahead, and follows the server to its new version', async () => {
    await openChat('codex')
    await rig.workingSend()
    const store = await desktopStore()
    await store.getState().startRemoteServerUpdates([ENV])
    expect(rowLine(store)).not.toBeNull()

    // Restart Now on the server ends the wait and runs the install.
    await electron.handlers.get(FORK_UPDATE_INSTALL_WAIT_CHANNELS.now)?.({ sender: undefined })
    await vi.waitFor(() =>
      expect(store.getState().remoteServerUpdates.get(ENV)?.phase).toBe('updated')
    )
    expect(installs).toEqual(['remote'])
    expect(store.getState().remoteServerUpdates.get(ENV)).toMatchObject({
      currentVersion: '2.0.0',
      runtimeId: 'runtime-after-update'
    })
    expect(rowLine(store)).toBeNull()
  })
})
