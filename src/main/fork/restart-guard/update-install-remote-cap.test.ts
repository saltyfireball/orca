// BAD-1335: an install a phone or paired client asks for (updater.install) that waits on busy
// agents goes ahead after forkServerUpdateInstallCapMinutes and leaves a trace row; a phone or
// paired client can end the wait (fork.updateInstallWait.resolve); and the phone follows the wait
// until the computer restarts or the wait is stopped. The real updater.install and resolve RPC
// methods, the real updater class, the real restart guard wiring, a real chat host with a chat
// mid-turn and the phone's real update store; electron, the loaded updater service (the guard's
// menu reads it) and the native install itself are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))
const trace = vi.hoisted(() => ({ record: vi.fn() }))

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
  dialog: { showMessageBox: vi.fn() },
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

import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { configureRemoteServerUpdater } from '../../runtime/hosts/management/remote-server-updater'
import { FORK_SERVER_UPDATE_METHODS } from '../../runtime/rpc/methods/fork/fork-server-update'
import { UPDATER_METHODS } from '../../runtime/rpc/methods/updater/updater'
import { mainProcessState } from '../../startup/main-process-state'
import type { InstallRequests } from '../../updater/install/install-requests'
import { UpdaterSetup } from '../../updater/lifecycle/updater-setup'
import { FORK_UPDATE_INSTALL_WAIT_CHANNELS } from '../../../shared/fork/update-install-wait'
import { RESTART_GUARD_DECISION_TRACE } from './restart-guard-decision-trace'
import { installForkRestartGuard } from './restart-guard'

const CHAT = '7c1f3e5a-9b2d-4e60-8a17-b4c6d8e0f2a3'
const HOST = 'phone-host'

let rig: QueuedMessageTestRig
let installs: string[]
let runtimeId: string

const METHODS = [...UPDATER_METHODS, ...FORK_SERVER_UPDATE_METHODS]

/** A paired client's call, straight to the real method handler as the RPC server runs it. */
async function call(method: string, params: unknown = null): Promise<unknown> {
  const entry = METHODS.find((candidate) => candidate.name === method)
  if (!entry) {
    throw new Error(`method_not_found: ${method}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read only their params and the runtime id from the context.
  const handler = entry.handler as (
    params: unknown,
    ctx: { runtime: { parts: { host: { getRuntimeId: () => string } } } }
  ) => unknown
  const parsed = entry.params ? entry.params.parse(params) : null
  return handler(parsed, { runtime: { parts: { host: { getRuntimeId: () => runtimeId } } } })
}

function decisions(): Record<string, unknown>[] {
  return trace.record.mock.calls
    .filter(([name]) => name === RESTART_GUARD_DECISION_TRACE)
    .map(([, data]): Record<string, unknown> => data)
}

function setCap(minutes: number | undefined): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only getSettings from the store.
  mainProcessState.store = (
    minutes === undefined
      ? null
      : { getSettings: () => ({ forkServerUpdateInstallCapMinutes: minutes }) }
  ) as typeof mainProcessState.store
}

beforeEach(async () => {
  vi.stubEnv('APPIMAGE', '/tmp/blackfish.AppImage') // Linux updates itself only as an AppImage
  installs = []
  runtimeId = 'runtime-before'
  trace.record.mockClear()
  installForkRestartGuard()
  const updater = new UpdaterSetup()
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
  // The native install is recorded; the computer then comes back as a new process.
  vi.spyOn(state.updater.installs, 'request').mockImplementation((trigger) => {
    installs.push(trigger)
    runtimeId = 'runtime-after'
    state.updater.status.status = { state: 'idle', version: '2.0.0' }
    return { accepted: true }
  })
  configureRemoteServerUpdater(
    {
      getSnapshot: (id) => ({
        ...updater.getRemoteServerUpdaterSnapshot(id),
        ...(installs.length ? { appVersion: '2.0.0' } : {})
      }),
      check: (id) => updater.getRemoteServerUpdaterSnapshot(id),
      download: (id) => {
        state.updater.status.status = { state: 'downloaded', version: '2.0.0' }
        return updater.getRemoteServerUpdaterSnapshot(id)
      },
      install: (id) => updater.installRemoteServerUpdate(id)
    },
    'interactive'
  )
  rig = await createQueuedMessageTestRig({ sessionId: CHAT })
  setStructuredAgentSessionHost(rig.host)
  await rig.workingSend()
})

afterEach(async () => {
  vi.useRealTimers()
  setCap(undefined)
  await electron.handlers.get(FORK_UPDATE_INSTALL_WAIT_CHANNELS.stop)?.({ sender: undefined })
  setStructuredAgentSessionHost(null)
  await rig.dispose()
})

describe('a remote-started install wait has a cap (BAD-1335)', () => {
  it('installs after the default 120 minutes with the chat still busy, and traces why', async () => {
    await call('updater.download')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    expect(await call('updater.install', {})).toMatchObject({ waiting: { chats: 1 } })

    await vi.advanceTimersByTimeAsync(119 * 60_000)
    expect(installs).toEqual([])

    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(installs).toEqual(['remote'])
    expect(decisions().at(-1)).toEqual({
      kind: 'update',
      outcome: 'ended',
      reason: 'capped',
      source: 'remote',
      busy: 1,
      chats: 1,
      terminals: 0,
      questions: 0,
      cap_minutes: 120
    })
  })

  it('holds for as long as the chat works when the cap is 0', async () => {
    setCap(0)
    await call('updater.download')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await call('updater.install', {})

    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(installs).toEqual([])
  })
})

describe('a phone or paired client ends the wait (BAD-1335)', () => {
  it('Stop Waiting drops the install, Restart Now runs it, each traced', async () => {
    await call('updater.download')
    await call('updater.install', {})

    expect(await call('fork.updateInstallWait.resolve', { choice: 'stop' })).toEqual({
      resolved: true
    })
    await Promise.resolve()
    expect(installs).toEqual([])
    expect(await call('updater.getStatus')).toMatchObject({ installWaiting: null })
    // Nothing waits now: a second call says so.
    expect(await call('fork.updateInstallWait.resolve', { choice: 'now' })).toEqual({
      resolved: false
    })

    await call('updater.install', {})
    expect(await call('fork.updateInstallWait.resolve', { choice: 'now' })).toEqual({
      resolved: true
    })
    await vi.waitFor(() => expect(installs).toEqual(['remote']))
    expect(
      decisions().map(({ outcome, reason }) => `${String(outcome)}:${String(reason)}`)
    ).toEqual(['waiting:when-idle', 'ended:remote-stop', 'waiting:when-idle', 'ended:remote-now'])
  })
})

// The phone's store loads at run time: the main typecheck does not include mobile/.
const PHONE_STORE = '../../../../mobile/src/host-screen/identity/updates/host-orca-update'
const PHONE_INSTALL_WAIT =
  '../../../../mobile/src/host-screen/identity/updates/host-orca-install-wait'

type PhoneStore = {
  readHostOrcaUpdate: (client: unknown, hostId: string) => Promise<boolean>
  downloadHostOrcaUpdate: (connections: unknown, hostId: string, name: string) => Promise<void>
  restartHostOrcaUpdate: (connections: unknown, hostId: string) => Promise<void>
  resolveHostOrcaInstallWait: (
    connections: unknown,
    hostId: string,
    choice: 'now' | 'stop'
  ) => Promise<void>
  readHostOrcaUpdateState: (hostId: string) => {
    entry: { phase: string; installWaiting?: unknown; currentVersion?: string } | null
  }
  forgetHostOrcaUpdate: (hostId: string) => void
}

async function phone(): Promise<{ store: PhoneStore; connections: unknown; client: unknown }> {
  const client = {
    sendRequest: async (method: string, params: unknown) => {
      try {
        return { id: method, ok: true, result: await call(method, params ?? null) }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { id: method, ok: false, error: { code: 'error', message } }
      }
    },
    getState: () => 'connected',
    notifyForeground: () => {}
  }
  const connections = {
    getAllClients: () => [{ hostId: HOST, client }],
    acquire: () => {},
    release: () => {}
  }
  const store: PhoneStore = {
    ...(await import(/* @vite-ignore */ PHONE_STORE)),
    ...(await import(/* @vite-ignore */ PHONE_INSTALL_WAIT))
  }
  return { store, connections, client }
}

describe('the phone follows the held restart (BAD-1335)', () => {
  afterEach(async () => {
    ;(await phone()).store.forgetHostOrcaUpdate(HOST)
  })

  // The phone's follower reads the host's status every 3 s, as in the app, so a test spans a few reads.
  it('clears its note when someone stops the wait, and offers the update again', async () => {
    const { store, connections, client } = await phone()
    await store.readHostOrcaUpdate(client, HOST)
    await store.downloadHostOrcaUpdate(connections, HOST, 'Build box')
    const restart = store.restartHostOrcaUpdate(connections, HOST)
    await vi.waitFor(() =>
      expect(store.readHostOrcaUpdateState(HOST).entry?.installWaiting).toEqual({
        chats: 1,
        terminals: 0,
        names: ['work on this']
      })
    )

    await store.resolveHostOrcaInstallWait(connections, HOST, 'stop')
    await restart
    expect(store.readHostOrcaUpdateState(HOST).entry).toMatchObject({ phase: 'available' })
    expect(store.readHostOrcaUpdateState(HOST).entry?.installWaiting).toBeUndefined()
    expect(installs).toEqual([])
  }, 20_000)

  // The phone's follower reads the host's status every 3 s, as in the app, so a test spans a few reads.
  it('Restart Now from the phone restarts the computer, and the sheet follows it there', async () => {
    const { store, connections, client } = await phone()
    await store.readHostOrcaUpdate(client, HOST)
    await store.downloadHostOrcaUpdate(connections, HOST, 'Build box')
    const restart = store.restartHostOrcaUpdate(connections, HOST)
    await vi.waitFor(() =>
      expect(store.readHostOrcaUpdateState(HOST).entry?.installWaiting).toBeDefined()
    )

    await store.resolveHostOrcaInstallWait(connections, HOST, 'now')
    await restart
    expect(installs).toEqual(['remote'])
    expect(store.readHostOrcaUpdateState(HOST).entry).toMatchObject({
      phase: 'updated',
      currentVersion: '2.0.0'
    })
  }, 20_000)
})
