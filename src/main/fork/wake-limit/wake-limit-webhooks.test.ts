// BAD-2210: a webhook that reuses one chat may start it 20 times in a row with nobody there. Signed
// HTTP POSTs through the real listener, webhook service, store, AutomationService, dispatch and state
// file; only the launcher, which would open a chat, is a fake that keeps the prompt.
import { createHmac } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import type { AutomationCreateInput } from '#shared/automations/automation-definition'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { storeWith } from '../../automations/automation-launch.test-fixture'
import { AutomationService } from '../../automations/automation-service'
import type { AutomationLauncher } from '../../automations/launch/automation-launch'
import type { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { bindForkAutomationLimitHold } from '../automation-limit-hold/automation-limit-hold-host'
import { runAsForkChatWaitCreate } from '../chat-waits/chat-wait-scope'
import { inboxSourceItems } from '../idle-recovery/idle-recovery-sources'
import { addForkWebhook, attachForkWebhooks, listForkWebhooks } from '../webhooks/webhook-service'
import { forkWakeLimits, setForkWakeLimits } from './wake-limit'
import { forkSetWakeLimit, installForkWakeLimit } from './wake-limit-live'
import { withFlatParts } from '../flat-runtime.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const CHAT = '11111111-1111-4111-8111-111111111111'
const services: AutomationService[] = []

beforeAll(async () => {
  await import('../../automations/dispatch/automation-dispatch-request')
})
beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-wake-limit-'))
})
afterEach(async () => {
  services.splice(0).forEach((service) => service.stop())
  setForkWakeLimits(null)
  // A new attach with the listener off stops this test's listener.
  attachForkWebhooks({
    userDataPath: testState.dir,
    runtime: withFlatParts({
      requireStore: () => ({ getSettings: () => ({}) }),
      runAutomationNow: async () => ({ id: 'none' }),
      automationOwnerPrecondition: () => null
    })
  })
  vi.useRealTimers()
  vi.restoreAllMocks()
  await closeTestStores()
  removeTreeSync(testState.dir)
})

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a listening TCP server has an address with a port.
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

const REUSED: Partial<AutomationCreateInput> = {
  launchSetupPatch: { surface: 'chat' },
  reuseSession: true
}

/** The app running on `store`, as it starts. */
async function start(store: Store) {
  const automation = store.listAutomations()[0]!
  const prompts: string[] = []
  const launch: AutomationLauncher = async ({ automation: { prompt } }) => {
    prompts.push(prompt)
    return {
      workspaceId: 'r1::wt1',
      sessionKind: 'chat',
      terminalSessionId: null,
      chatSessionId: CHAT
    }
  }
  const service = new AutomationService(store, {
    terminalLauncher: { launch, available: () => true },
    chatDispatcher: launch
  })
  services.push(service)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the limit reads only these.
  const runtime = withFlatParts({
    requireStore: () => store,
    bots: { list: () => [], get: () => null },
    getExistingOrchestrationDb: () => null,
    structuredSessionMail: { redrive: () => undefined }
  }) as unknown as OrcaRuntimeService
  bindForkAutomationLimitHold(service, store, runtime)
  await installForkWakeLimit(runtime, testState.dir)
  const port = await freePort()
  attachForkWebhooks({
    userDataPath: testState.dir,
    runtime: withFlatParts({
      requireStore: () => ({
        getSettings: () => ({ forkWebhooks: { enabled: true, bindHost: '127.0.0.1', port } }),
        listAutomations: () => store.listAutomations(),
        listAutomationRuns: () => store.listAutomationRuns(),
        getProfileStorageDirectory: () => store.getProfileStorageDirectory()
      }),
      runAutomationNow: (id: string) => service.runNow(id),
      automationOwnerPrecondition: () => null
    })
  })
  await vi.waitFor(async () =>
    expect((await listForkWebhooks()).listening).toBe(`127.0.0.1:${port}`)
  )
  const runs = () => store.listAutomationRuns(automation.id)
  const settle = async (runId: string) => {
    const read = () => runs().find((run) => run.id === runId)
    await vi.waitFor(() => expect(read()?.status).not.toMatch(/^(pending|dispatching)$/))
    if (read()!.status === 'dispatched') {
      store.parts.automations.updateAutomationRun({ runId, status: 'completed' })
    }
    return read()!
  }
  const deliver = async (from: number, to: number) => {
    const existing = (await listForkWebhooks()).hooks[0]
    const hook = existing
      ? null
      : await addForkWebhook({ name: 'builds', automationId: automation.id })
    secret = hook?.secret ?? secret
    const id = hook?.id ?? existing!.id
    const answers: { runId: string; skipped?: string }[] = []
    for (let n = from; n <= to; n += 1) {
      const body = JSON.stringify({ note: `delivery-${n}.` })
      const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
      const response = await fetch(`http://127.0.0.1:${port}/hooks/${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
        body
      })
      expect(response.status).toBe(202)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listener's own 202 answer.
      const answer = (await response.json()) as { runId: string; skipped?: string }
      answers.push(answer)
      await settle(answer.runId)
    }
    return answers
  }
  const numbers = () => prompts.map((prompt) => Number(/delivery-(\d+)\./.exec(prompt)?.[1]))
  return { automation, runtime, service, prompts, runs, settle, deliver, numbers }
}
let secret = ''

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index)
const heldFiles = () => {
  const folder = join(testState.dir, 'fork-held-wakes')
  return existsSync(folder) ? readdirSync(folder).map((name) => join(folder, name)) : []
}

it('25 deliveries give 20 turns and one inbox entry; the rest go in order after a restart and a Continue', async () => {
  const { store } = await storeWith(REUSED)
  const before = await start(store)
  const answers = await before.deliver(1, 25)
  expect(before.numbers()).toEqual(range(1, 20))
  expect(answers.map((answer) => answer.skipped !== undefined)).toEqual([
    ...range(1, 20).map(() => false),
    ...range(21, 25).map(() => true)
  ])
  expect(answers.at(-1)!.skipped).toContain('kept until a person writes')
  const last = before.runs().find((run) => run.id === answers.at(-1)!.runId)
  expect(last).toMatchObject({
    status: 'skipped_unavailable',
    error: expect.stringMatching(/^Held at the wake limit: .*20 times in a row/)
  })
  const rows = await inboxSourceItems()
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ source: 'wake-limit', chatId: `wake-limit:${CHAT}` })
  expect(rows[0]!.question).toContain('5 webhook deliveries')
  // A payload can hold a token: it is in its own user-only file, never in the state file or a run.
  expect(heldFiles()).toHaveLength(5)
  expect(JSON.stringify(before.runs())).not.toContain('delivery-25.')
  expect(readFileSync(join(testState.dir, 'fork-wake-limit.json'), 'utf8')).not.toContain(
    'delivery-'
  )
  if (process.platform !== 'win32') {
    expect(heldFiles().map((path) => statSync(path).mode & 0o777)).toEqual(
      range(1, 5).map(() => 0o600)
    )
  }

  before.service.stop()
  setForkWakeLimits(null)
  await closeTestStores()
  const after = await start(createStore())
  expect(await inboxSourceItems()).toHaveLength(1)
  expect(after.prompts).toEqual([])
  forkWakeLimits()!.release(CHAT)
  await vi.waitFor(() => expect(after.numbers()).toEqual(range(21, 25)), { timeout: 10_000 })
  await vi.waitFor(() => expect(heldFiles()).toEqual([]))
  expect(await inboxSourceItems()).toEqual([])
  // The five that went count towards the next 20.
  expect(forkWakeLimits()!.state.chats.get(CHAT)).toMatchObject({ count: 5, held: [] })
})

it('schedules and a person are never held; the owner can leave the automation out', async () => {
  const { store } = await storeWith(REUSED)
  const app = await start(store)
  await forkSetWakeLimit(app.runtime, 'default', 2)
  await app.deliver(1, 3)
  expect(app.numbers()).toEqual([1, 2])
  const byHand = await app.settle((await app.service.runNow(app.automation.id)).id)
  expect(byHand.status).toBe('completed')
  expect(app.prompts).toHaveLength(3)

  await forkSetWakeLimit(app.runtime, app.automation.id, 0)
  await vi.waitFor(() => expect(app.numbers().at(-1)).toBe(3), { timeout: 10_000 })
  await app.deliver(4, 6)
  expect(app.numbers().slice(-3)).toEqual([4, 5, 6])
})

it('an automation that starts a new chat each time is not limited', async () => {
  const { store } = await storeWith({ launchSetupPatch: { surface: 'chat' } })
  const app = await start(store)
  await forkSetWakeLimit(app.runtime, 'default', 2)
  await app.deliver(1, 4)
  expect(app.numbers()).toEqual([1, 2, 3, 4])
})

it("a bot automation's own webhook call is kept and started again, once", async () => {
  const { store } = await storeWith(REUSED)
  const app = await start(store)
  await forkSetWakeLimit(app.runtime, 'default', 1)
  await app.deliver(1, 1)
  const event = {
    triggerId: 'hook-1',
    source: 'webhook',
    event: 'call',
    key: 'call-1',
    occurredAt: Date.now(),
    text: 'a call'
  } as const
  vi.spyOn(store, 'listAutomations').mockReturnValue([
    { ...app.automation, on: [{ id: 'hook-1', source: 'webhook', event: 'call', rev: 0 }] }
  ])
  const run = await app.service.runForEvent(app.automation.id, event)
  expect((await app.settle(run!.id)).status).toBe('skipped_unavailable')
  expect(forkWakeLimits()!.state.chats.get(CHAT)!.held).toMatchObject([
    { event: { key: 'call-1' } }
  ])
  forkWakeLimits()!.release(CHAT)
  await vi.waitFor(() => expect(app.prompts).toHaveLength(2), { timeout: 10_000 })
  await vi.waitFor(() => expect(forkWakeLimits()!.state.chats.get(CHAT)!.held).toEqual([]))
})

it("a chat's own wait stays due at the limit and wakes the chat once a person has written", async () => {
  const { store, automation } = await runAsForkChatWaitCreate(CHAT, () =>
    storeWith({
      ...REUSED,
      ...EVENT_ONLY_SCHEDULE,
      once: { by: Date.now() + 60_000 }
    })
  )
  expect(automation.forkWakeChat).toBe(CHAT)
  vi.useFakeTimers({ now: Date.now() + 90_000, toFake: ['Date'] })
  const app = await start(store)
  await forkSetWakeLimit(app.runtime, 'default', 1)
  forkWakeLimits()!.note(CHAT)
  const statuses = () => app.runs().map((run) => run.status)
  await app.service['evaluateDueRuns']()
  await vi.waitFor(() => expect(statuses()).toEqual(['skipped_unavailable']))
  await app.service['evaluateDueRuns']()
  expect(app.prompts).toEqual([])
  expect(app.runs()).toHaveLength(1)
  expect(await inboxSourceItems()).toHaveLength(1)
  forkWakeLimits()!.release(CHAT)
  await app.service['evaluateDueRuns']()
  await vi.waitFor(() => expect(app.prompts).toHaveLength(1))
  expect(forkWakeLimits()!.state.chats.get(CHAT)?.count).toBe(1)
})
