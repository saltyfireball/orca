// BAD-2363: a question asked while the desktop is in use reaches a phone that only wants alerts while it
// is away: once, when the desktop goes away or two minutes are over, unless it was seen or answered.
// Through the real runtime, dismissal store, device registry and push service; the gateway is a stand-in.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { getDefaultNotificationSettings } from '#shared/notifications/notification-settings-defaults'
import type { MobileNotificationDispatchEvent } from '#shared/notifications/mobile-notification-events'
import type { MobilePushFilter } from '#shared/notifications/mobile-push-contract'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { setRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { DesktopPushService } from '../../runtime/push/desktop-push-service'
import type { ExecutionHostPushCoverage } from '../../runtime/push/push-burst-slots'
import type {
  PushGatewayClient,
  PushSendNotification
} from '../../runtime/push/push-gateway-client'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const TOKEN = 'a'.repeat(64)
const SCOPE = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'repo-1::/work/app',
  workspaceKind: 'git-worktree'
} as const
const CHAT = 'chat-1'
const TERMINAL = 'tab-1:11111111-1111-4111-8111-111111111111'

let dir: string
let away: boolean
const stops: (() => unknown)[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(Date.UTC(2027, 0, 1))
  dir = mkdtempSync(join(tmpdir(), 'fork-held-alerts-'))
  away = false
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: () => false,
    hasLiveRenderer: () => false,
    sendToWindow: () => false,
    requestRenderer: () => Promise.reject(new Error('no window')),
    isAwayForMobileNotifications: () => away
  })
})

afterEach(async () => {
  for (const stop of stops.splice(0)) {
    await stop()
  }
  setRuntimeDesktopSurface(null)
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

/** One computer with its paired phones; the same `token` on two computers is the same phone. */
async function computer(
  name: string,
  filters: MobilePushFilter[] = [{ onlyWhenDesktopAway: true }],
  coverage?: ExecutionHostPushCoverage
) {
  const notifications = getDefaultNotificationSettings()
  let ui: Record<string, unknown> = {}
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getSettings: () => ({ notifications }),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the read marks are read.
      getUI: () => ui as never,
      updateUI: (next) => {
        ui = { ...ui, ...next }
      }
    })
  )
  const { mobileNotifications } = runtime.parts.events
  mobileNotifications.configureDismissalStore(join(dir, name))
  const registry = new DeviceRegistry(join(dir, name))
  const sent: { to: string; push: PushSendNotification }[] = []
  let registered = 0
  const client: Pick<PushGatewayClient, 'send' | 'registerDevice'> = {
    registerDevice: async () => ({ ok: true, registrationId: `${name}-phone-${++registered}` }),
    send: async ({ registrationIds, notification }) => {
      await Promise.resolve()
      for (const to of registrationIds) {
        if (notification.kind !== 'dismiss') {
          sent.push({ to, push: notification })
        }
      }
      return {
        ok: true,
        results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
      }
    }
  }
  const service = DesktopPushService.create({
    runtime,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only these from its server.
    runtimeRpc: {
      getE2EEKeypair: () => ({}),
      getDeviceRegistry: () => registry,
      getPushUnregisterOutbox: () => ({ isUnreadable: () => false, pending: () => [] }),
      setOnPushUnregisterQueued: () => {}
    } as unknown as OrcaRuntimeRpcServer,
    gatewayUrl: 'http://push.invalid',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service calls only these two here.
    client: client as PushGatewayClient,
    coverage
  })!
  service.start()
  stops.push(
    () => service.stop(),
    () => mobileNotifications.closeDismissals()
  )
  const phones = filters.map((filter, index) => {
    const { deviceId } = registry.addDevice(`phone ${index}`, 'mobile')
    const register = (next: MobilePushFilter) =>
      service.register({
        deviceId,
        platform: 'ios',
        token: `${TOKEN}${index}`,
        filter: next
      })
    return { register, first: register(filter) }
  })
  for (const { first } of phones) {
    expect(await first).toMatchObject({ registered: true })
  }
  return { runtime, mobileNotifications, notifications, service, phones, sent }
}

const ask = (promptId: string, sequence = 5): MobileNotificationDispatchEvent => {
  const key = `agent-attention:scope:${CHAT}:prompt:${promptId}`
  return {
    type: 'notification',
    source: 'agent-task-complete',
    agentState: 'blocked',
    title: 'app / fix-login',
    body: `Question ${promptId}`,
    worktreeId: SCOPE.workspaceId,
    paneKey: chatPaneKey(CHAT),
    notificationId: key,
    attentionKey: key,
    emittedAt: Date.now(),
    structuredOrigin: {
      scope: SCOPE,
      sessionId: CHAT,
      cause: { kind: 'prompt', promptId },
      journalCursor: { epoch: 'journal', sequence }
    }
  }
}

const askInTerminal = (): MobileNotificationDispatchEvent => ({
  type: 'notification',
  source: 'agent-task-complete',
  agentState: 'waiting',
  agentTurnId: 'turn-1',
  title: 'app / fix-login',
  body: 'Run the migration?',
  worktreeId: SCOPE.workspaceId,
  paneKey: TERMINAL,
  notificationId: `agent:${TERMINAL}:1`,
  emittedAt: Date.now()
})

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const bodies = ({ sent }: { sent: { push: PushSendNotification }[] }) =>
  sent.map(({ push }) => push.body)

describe('a question asked while the desktop is in use', () => {
  it('reaches the phone once when the person walks away', async () => {
    const host = await computer('a')
    host.mobileNotifications.dispatch(ask('one'))
    await pass(20 * SECOND)
    expect(bodies(host)).toEqual([])
    away = true
    await pass(5 * SECOND)
    expect(bodies(host)).toEqual(['Question one'])
    // Announced again later, by a window that reloaded: still one alert for one question.
    await pass(MINUTE)
    host.mobileNotifications.dispatch(ask('one'))
    await pass(10 * MINUTE)
    expect(bodies(host)).toEqual(['Question one'])
  })

  it('reaches the phone once when the desktop stays in use for two minutes', async () => {
    const host = await computer('a')
    host.mobileNotifications.dispatch(ask('one'))
    await pass(2 * MINUTE - SECOND)
    expect(bodies(host)).toEqual([])
    await pass(SECOND)
    expect(bodies(host)).toEqual(['Question one'])
    host.mobileNotifications.dispatch(ask('one'))
    await pass(10 * MINUTE)
    expect(bodies(host)).toEqual(['Question one'])
  })

  it('sends nothing once the question was answered or its chat was opened', async () => {
    const host = await computer('a')
    host.mobileNotifications.dispatch(ask('one'))
    await pass(MINUTE)
    host.runtime.parts.events.promptSettlements.settle({
      scope: SCOPE,
      sessionId: CHAT,
      pendingPromptIds: []
    })
    await pass(MINUTE)
    host.mobileNotifications.dispatch(ask('two', 9))
    await pass(MINUTE)
    host.runtime.parts.events.acknowledgeOwnerAttention(
      {
        reads: [
          { scope: SCOPE, sessionId: CHAT, observedCursor: { epoch: 'journal', sequence: 9 } }
        ]
      },
      undefined
    )
    away = true
    await pass(10 * MINUTE)
    expect(bodies(host)).toEqual([])
  })

  it("follows a terminal agent's own state and read mark", async () => {
    const host = await computer('a')
    let row = { state: 'waiting', stateStartedAt: Date.now() }
    vi.spyOn(host.runtime.parts.agents.agentTransitions, 'latestRow').mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these two fields are read.
      () => row as AgentStatusIpcPayload
    )
    host.mobileNotifications.dispatch(askInTerminal())
    row = { state: 'working', stateStartedAt: Date.now() + MINUTE }
    await pass(3 * MINUTE)
    expect(bodies(host)).toEqual([])

    row = { state: 'waiting', stateStartedAt: Date.now() }
    const second = { ...askInTerminal(), agentTurnId: 'turn-2', notificationId: 'agent:2' }
    host.mobileNotifications.dispatch(second)
    host.runtime.parts.host.store!.updateUI!({
      acknowledgedAgentsByPaneKey: { [TERMINAL]: Date.now() + SECOND }
    })
    await pass(3 * MINUTE)
    expect(bodies(host)).toEqual([])

    row = { state: 'waiting', stateStartedAt: Date.now() }
    const third = { ...askInTerminal(), agentTurnId: 'turn-3', notificationId: 'agent:3' }
    host.mobileNotifications.dispatch(third)
    await pass(3 * MINUTE)
    expect(bodies(host)).toEqual(['Run the migration?'])
  })

  it('goes out at once to a phone with the setting off, and holds only for the other', async () => {
    const host = await computer('a', [
      { onlyWhenDesktopAway: false },
      { onlyWhenDesktopAway: true }
    ])
    host.mobileNotifications.dispatch(ask('one'))
    await pass(0)
    expect(host.sent.map(({ to }) => to)).toEqual(['a-phone-1'])
    await pass(10 * MINUTE)
    expect(host.sent.map(({ to }) => to)).toEqual(['a-phone-1', 'a-phone-2'])
  })

  it('keeps one alert per chat, the newest', async () => {
    const host = await computer('a')
    host.mobileNotifications.dispatch(ask('one'))
    await pass(MINUTE)
    host.mobileNotifications.dispatch(ask('two', 9))
    await pass(10 * MINUTE)
    expect(bodies(host)).toEqual(['Question two'])
  })

  it('follows what the phone and the computer are set to when it goes out', async () => {
    const host = await computer('a')
    host.mobileNotifications.dispatch(ask('one'))
    await pass(MINUTE)
    await host.phones[0]!.register({ onlyWhenDesktopAway: true, hidePreviews: true })
    await pass(2 * MINUTE)
    expect(bodies(host)).toEqual(['An agent needs your attention. Open Orca to view.'])
    expect(JSON.stringify(host.sent)).not.toContain('fix-login')

    host.mobileNotifications.dispatch(ask('two', 9))
    host.notifications.enabled = false
    await pass(10 * MINUTE)
    expect(host.sent).toHaveLength(1)
  })

  it('leaves at a quit, which waits for the gateway to take it', async () => {
    const host = await computer('a')
    host.mobileNotifications.dispatch(ask('one'))
    await pass(MINUTE)
    await host.service.stop()
    expect(bodies(host)).toEqual(['Question one'])
    await pass(10 * MINUTE)
    expect(bodies(host)).toEqual(['Question one'])
  })

  it('comes once when a desktop mirrors the chat of a server that holds it too', async () => {
    const server = await computer('server')
    const desktop = await computer('desktop', undefined, {
      ask: async (_host, request) => {
        const answer = await server.mobileNotifications.coveredPushTokenDigests(request)
        return {
          digests: new Set(answer.coveredTokenDigests),
          receipts: new Map(),
          desktopAway: answer.desktopAway
        }
      }
    })
    // The desktop hears first, so its time is over first.
    desktop.mobileNotifications.dispatch({ ...ask('one'), executionHost: 'runtime:server' })
    await pass(SECOND)
    server.mobileNotifications.dispatch(ask('one'))
    await pass(10 * MINUTE)
    expect([bodies(server), bodies(desktop)]).toEqual([['Question one'], []])

    // A server of the last release drops it, so the desktop is the one that tells.
    await server.service.stop()
    desktop.mobileNotifications.dispatch({ ...ask('two', 9), executionHost: 'runtime:server' })
    await pass(10 * MINUTE)
    expect(bodies(desktop)).toEqual(['Question two'])
  })
})

it('a finished turn is not held: with the desktop in use the phone hears nothing, as before', async () => {
  const host = await computer('a')
  host.mobileNotifications.dispatch({ ...askInTerminal(), agentState: 'done' })
  away = true
  await pass(10 * MINUTE)
  expect(bodies(host)).toEqual([])
})
