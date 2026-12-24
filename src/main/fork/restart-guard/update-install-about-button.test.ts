// BAD-1136: the install Settings > About and the update card call (updater:quitAndInstall) asks
// first while a chat chat survive would carry over is mid-turn. The real updater IPC handler, the
// real restart guard wiring and a real chat host with a Claude chat mid-turn; electron, the updater
// service and the chat-survive verdict are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showMessageBox: vi.fn()
}))
const updater = vi.hoisted(() => ({ quitAndInstall: vi.fn() }))
const trace = vi.hoisted(() => ({ record: vi.fn() }))

vi.mock('electron', () => ({
  app: {
    prependListener: vi.fn(),
    on: vi.fn(),
    whenReady: () => new Promise(() => undefined),
    focus: vi.fn(),
    quit: vi.fn(),
    getVersion: () => '0.0.0-test',
    isPackaged: false
  },
  dialog: { showMessageBox: electron.showMessageBox },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      electron.handlers.set(channel, handler),
    removeHandler: (channel: string) => electron.handlers.delete(channel)
  },
  powerMonitor: { on: vi.fn() }
}))
vi.mock('../../updater/updater-service-slot', () => ({
  loadUpdaterService: async () => updater,
  getLoadedUpdateStatus: () => ({ state: 'downloaded' }),
  isQuittingForUpdate: () => false
}))
vi.mock('../../updater/updater-service', () => ({
  getUpdateStatus: () => ({ state: 'downloaded' }),
  isQuittingForUpdate: () => false,
  quitAndInstall: updater.quitAndInstall
}))
vi.mock('../../updater/lifecycle/main-window-updater', () => ({
  ensureAutoUpdaterConfigured: async () => undefined
}))
vi.mock('../../menu/register-app-menu', () => ({ rebuildAppMenu: vi.fn() }))
// The chat's provider would be handed to its chat-survive broker at quit, as a bot chat's is.
vi.mock('../chat-survive/chat-survive-detach', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  chatSurviveWillSurvive: () => true
}))
vi.mock('../../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: trace.record
}))

import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { registerUpdaterHandlers } from '../../updater/lifecycle/updater-ipc-handlers'
import { RESTART_GUARD_DECISION_TRACE } from './restart-guard-decision-trace'
import { installForkRestartGuard } from './restart-guard'

const CHAT = '3f9b1c2e-7a64-4d58-9e10-b2c4d6e8f0a1'
const INSTALL_NOW = 1

let rig: QueuedMessageTestRig

function decisions(): unknown[] {
  return trace.record.mock.calls
    .filter(([name]) => name === RESTART_GUARD_DECISION_TRACE)
    .map(([, data]) => data)
}

describe('Settings > About install with a surviving chat mid-turn (BAD-1136)', () => {
  beforeEach(async () => {
    rig = await createQueuedMessageTestRig({ sessionId: CHAT, agent: 'claude' })
    setStructuredAgentSessionHost(rig.host)
  })
  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })

  it('shows the box naming the chat first and installs only once the user picks', async () => {
    installForkRestartGuard()
    registerUpdaterHandlers()
    await rig.workingSend()
    let answer: (value: { response: number }) => void = () => undefined
    electron.showMessageBox.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))

    const clicked = Promise.resolve(electron.handlers.get('updater:quitAndInstall')!({}))
    await vi.waitFor(() => expect(electron.showMessageBox).toHaveBeenCalledTimes(1))

    const [options] = electron.showMessageBox.mock.calls[0]
    expect(options.detail).toContain('work on this')
    expect(updater.quitAndInstall).not.toHaveBeenCalled()
    expect(decisions()).toEqual([
      {
        kind: 'update',
        outcome: 'shown',
        reason: 'busy',
        busy: 1,
        chats: 1,
        terminals: 0,
        questions: 0
      }
    ])

    answer({ response: INSTALL_NOW })
    await clicked
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1)
  })
})
