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
vi.mock('../../updater/updater-service', () => ({
  getUpdateStatus: () => ({ state: 'downloaded', version: '2.0.0' }),
  isQuittingForUpdate: () => false,
  quitAndInstall: vi.fn()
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
import { UpdaterSetup } from '../../updater/lifecycle/updater-setup'
import { FORK_UPDATE_INSTALL_WAIT_CHANNELS } from '../../../shared/fork/update-install-wait'
import type { RemoteServerUpdateInstallResult } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { RESTART_GUARD_DECISION_TRACE } from './restart-guard-decision-trace'
import { installForkRestartGuard, readBusyChats } from './restart-guard'

const CHAT = '5d2e8a1c-4b7f-4c39-8e61-a0b3c5d7e9f2'
const RUNTIME = 'runtime-under-test'

let rig: QueuedMessageTestRig
let installs: string[]

/** The real updater, as packaged with a downloaded update; only its native install is recorded. */
function downloadedUpdater(): UpdaterSetup {
  const updater = new UpdaterSetup()
  const state = updater as unknown as {
    autoUpdaterInitialized: boolean
    currentStatus: { state: 'downloaded'; version: string }
  }
  state.autoUpdaterInitialized = true
  state.currentStatus = { state: 'downloaded', version: '2.0.0' }
  vi.spyOn(updater, 'quitAndInstall').mockImplementation((trigger) => {
    installs.push(trigger)
  })
  return updater
}

/** The phone's Restart Orca: the updater.install method a paired client calls. */
async function remoteInstall(): Promise<RemoteServerUpdateInstallResult> {
  const method = UPDATER_METHODS.find((entry) => entry.name === 'updater.install')!
  const handler = method.handler as (
    params: unknown,
    ctx: { runtime: { getRuntimeId: () => string } }
  ) => Promise<RemoteServerUpdateInstallResult>
  return handler(null, { runtime: { getRuntimeId: () => RUNTIME } })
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
    installs = []
    trace.record.mockClear()
    relay.attached.clear()
    installForkRestartGuard()
    const updater = downloadedUpdater()
    configureRemoteServerUpdater({
      getSnapshot: (runtimeId) => updater.getRemoteServerUpdaterSnapshot(runtimeId),
      check: (runtimeId) => updater.getRemoteServerUpdaterSnapshot(runtimeId),
      download: (runtimeId) => updater.getRemoteServerUpdaterSnapshot(runtimeId),
      install: (runtimeId) => updater.installRemoteServerUpdate(runtimeId)
    })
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
