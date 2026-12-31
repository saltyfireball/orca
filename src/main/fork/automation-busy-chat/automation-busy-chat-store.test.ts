// BAD-1826: `orca automations create|edit --busy-chat` through the CLI handlers, the real RPC
// dispatcher with the real automation methods, and the real store.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { AUTOMATION_HANDLERS } from '../../../cli/automations/automations'
import { formatAutomationShow } from '../../../cli/automations/automation-format'
import { AUTOMATION_RUNTIME_CAPABILITIES } from '../../../shared/automations/automation-runtime-capabilities'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-busy-chat-'))
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function host() {
  const store = createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'demo', badgeColor: '#fff', addedAt: 1 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never)
  const dispatcher = new RpcDispatcher({ runtime, methods: [...AUTOMATION_METHODS] })
  const client = {
    call: async (method: string, params?: unknown) => {
      if (method === 'status.get') {
        return { id: 'r', ok: true, result: { capabilities: [...AUTOMATION_RUNTIME_CAPABILITIES] } }
      }
      if (method === 'repo.show') {
        return { id: 'r', ok: true, result: { repo: { id: 'r1', path: '/repo' } } }
      }
      const reply = await dispatcher.dispatch({ id: 'req', authToken: 'tok', method, params })
      if (!reply.ok) {
        throw new Error(reply.error.message)
      }
      return { result: reply.result }
    }
  }
  return { store, client }
}

function cli(client: ReturnType<typeof host>['client'], entries: [string, string | boolean][]) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler context fields the create and edit handlers read.
  return {
    flags: new Map<string, string | boolean>(entries),
    client,
    cwd: '/repo',
    json: true
  } as unknown as HandlerContext
}

function reusedChatAutomation(store: ReturnType<typeof host>['store']) {
  return store.createAutomation({
    name: 'Check-in',
    prompt: 'Say where the work stands',
    agentId: 'claude',
    launchSetupPatch: { surface: 'chat' },
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    reuseSession: true,
    timezone: 'UTC',
    rrule: 'FREQ=HOURLY;BYMINUTE=0',
    dtstart: Date.now()
  })
}

it('an edit sets steer on a reused chat automation, show says so, and --fresh-session drops it', async () => {
  const { store, client } = host()
  const { id } = reusedChatAutomation(store)
  expect(store.listAutomations()[0]).not.toHaveProperty('forkBusyChat')

  await AUTOMATION_HANDLERS['automations edit']!(
    cli(client, [
      ['id', id],
      ['busy-chat', 'steer']
    ])
  )
  const saved = store.listAutomations()[0]!
  expect(saved.forkBusyChat).toBe('steer')
  expect(formatAutomationShow({ automation: saved })).toContain('busy chat: steer')

  await AUTOMATION_HANDLERS['automations edit']!(
    cli(client, [
      ['id', id],
      ['fresh-session', true]
    ])
  )
  expect(store.listAutomations()[0]).not.toHaveProperty('forkBusyChat')
})

it('--busy-chat wait clears a saved steer', async () => {
  const { store, client } = host()
  const { id } = reusedChatAutomation(store)
  for (const choice of ['steer', 'wait']) {
    await AUTOMATION_HANDLERS['automations edit']!(
      cli(client, [
        ['id', id],
        ['busy-chat', choice]
      ])
    )
  }
  expect(store.listAutomations()[0]).not.toHaveProperty('forkBusyChat')
})

it('a create that cannot reuse a chat refuses steer and saves nothing', async () => {
  const { store, client } = host()
  await expect(
    AUTOMATION_HANDLERS['automations create']!(
      cli(client, [
        ['name', 'Nightly'],
        ['prompt', 'Lint the repo.'],
        ['provider', 'claude'],
        ['trigger', 'daily'],
        ['repo', 'id:r1'],
        ['workspace-mode', 'new_per_run'],
        ['busy-chat', 'steer']
      ])
    )
  ).rejects.toThrow(/--busy-chat steer needs/)
  expect(store.listAutomations()).toEqual([])
})

it('refuses a choice other than wait or steer before calling the host', async () => {
  const { client } = host()
  const call = vi.spyOn(client, 'call')
  await expect(
    AUTOMATION_HANDLERS['automations edit']!(
      cli(client, [
        ['id', 'any'],
        ['busy-chat', 'now']
      ])
    )
  ).rejects.toThrow(/takes wait or steer/)
  expect(call).not.toHaveBeenCalled()
})
