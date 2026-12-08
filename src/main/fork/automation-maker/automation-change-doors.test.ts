// BAD-1592: the maker rule (BAD-1542) stands in front of its other doors. Over the real RPC
// dispatcher with verified session evidence, the real automation, upstream webhook and fork webhook
// methods, the real store, runtime and webhook service: an agent's add, rotate and remove of a
// webhook, its pause of upstream's webhook and its cancel of a run, on an automation it did not
// make, wait for a person and change nothing when refused; its own go, and the deputy goes.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { seedBot } from '../../automations/bot-automation.test-fixture'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { WEBHOOK_METHODS } from '../../runtime/rpc/methods/webhooks'
import { FORK_WEBHOOK_METHODS } from '../../runtime/rpc/methods/fork/fork-webhooks'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { setForkPairingPersonConfirm } from '../pairing-person/pairing-person-gate'
import { attachForkWebhooks } from '../webhooks/webhook-service'
import { runAsForkDeputy } from '../deputy/deputy-grant'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../bots/bot-session-tabs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botOfSession: (bots: { list: () => { id: string; name: string }[] }, sessionId: string) =>
    sessionId === CHAT ? (bots.list().find((bot) => bot.name === 'Pelican') ?? null) : null
}))

const CHAT = '11111111-1111-4111-8111-111111111111'
const sessionHost = vi.hoisted(() => ({ current: null as unknown }))
vi.mock(
  '../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getStructuredAgentSessionHost: () => sessionHost.current
  })
)

/** The chat is live here, so the dispatcher verifies the CLI's session evidence. */
function fakeSessionHost(): unknown {
  const record = (sessionId: string) => ({
    sessionId,
    location: { workspaceId: `ws-${sessionId}`, executionHostId: 'local' },
    lease: { unreconciled: false, claimStatus: 'released', handoffStage: null },
    providerHandleChain: []
  })
  const store = {
    getConversation: (id: string) => (id === CHAT ? record(id) : null),
    getRecord: (id: string) => (id === CHAT ? record(id) : null),
    listConversations: () => [record(CHAT)],
    listRecords: () => [record(CHAT)],
    getVisibleSessionTabIndex: () => new Map(),
    requireWritableRecord: (id: string) => record(id)
  }
  const nothing = () => () => undefined
  return new Proxy({ deps: { store } }, { get: (host, key) => Reflect.get(host, key) ?? nothing })
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-automation-change-doors-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
})
afterEach(async () => {
  setForkPairingPersonConfirm(null)
  sessionHost.current = null
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  vi.restoreAllMocks()
})

const DESKTOP: { caller: RpcCallerIdentity } = { caller: { kind: 'desktop' } }
const CLI: { caller: RpcCallerIdentity } = { caller: { kind: 'local-cli' } }

async function host() {
  const store = await createStore()
  const bot = seedBot(store, { name: 'Pelican' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined as never)
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...AUTOMATION_METHODS, ...WEBHOOK_METHODS, ...FORK_WEBHOOK_METHODS]
  })
  /** One call; an agent's names its chat, which the host verifies. */
  const call = async (
    method: string,
    params: Record<string, unknown>,
    from: 'agent' | 'window' = 'agent'
  ) => {
    sessionHost.current = from === 'agent' ? fakeSessionHost() : null
    try {
      return await dispatcher.dispatch(
        {
          id: method,
          authToken: 'tok',
          method,
          ...(from === 'agent'
            ? { orchestrationCompatibilityEvidence: { agentSessionId: CHAT } }
            : {}),
          params
        },
        from === 'agent' ? CLI : DESKTOP
      )
    } finally {
      sessionHost.current = null
    }
  }
  const create = async (name: string, from: 'agent' | 'window'): Promise<Automation> => {
    const reply = await call(
      'automation.create',
      {
        name,
        prompt: 'Sort the inbox.',
        agentId: bot.agent,
        bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' },
        workspaceMode: 'existing',
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        dtstart: Date.now() - 3_600_000
      },
      from
    )
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    return store.listAutomations().find((automation) => automation.name === name)!
  }
  return { store, bot, runtime, call, create }
}

/** Every question put to a person; `answer` is the person's reply. */
function person(answer: boolean) {
  const asked: string[] = []
  setForkPairingPersonConfirm(async (ask) => {
    asked.push(ask.detail)
    return answer
  })
  return asked
}

describe("the maker rule's other doors (BAD-1592)", () => {
  it("asks a person before an agent adds, rotates or removes a webhook on another maker's automation", async () => {
    const h = await host()
    attachForkWebhooks({ userDataPath: testState.dir, runtime: h.runtime as never })
    const owners = await h.create('Owner job', 'window')
    const own = await h.create('Pelican job', 'agent')

    let asked = person(false)
    const refused = await h.call('fork.webhooks.add', { name: 'deploy', automationId: owners.id })
    expect(refused.ok).toBe(false)
    expect(JSON.stringify(refused)).toContain('was made by the owner')
    expect(asked).toEqual(['Add a webhook that starts automation "Owner job", made by the owner.'])

    expect((await h.call('fork.webhooks.add', { name: 'mine', automationId: own.id })).ok).toBe(
      true
    )
    expect(asked).toHaveLength(1)

    person(true)
    const allowed = await h.call('fork.webhooks.add', { name: 'deploy', automationId: owners.id })
    expect(allowed.ok, JSON.stringify(allowed)).toBe(true)
    person(false)
    expect((await h.call('fork.webhooks.rotate', { target: 'deploy' })).ok).toBe(false)
    expect((await h.call('fork.webhooks.remove', { target: 'deploy' })).ok).toBe(false)
    // The owner's deputy acts as BAD-1542 lets it, with no question.
    asked = person(false)
    const deputy = await runAsForkDeputy({ bot: 'Pelican', botId: h.bot.id }, () =>
      h.call('fork.webhooks.remove', { target: 'deploy' })
    )
    expect(deputy.ok, JSON.stringify(deputy)).toBe(true)
    expect(asked).toEqual([])
  })

  it("asks a person before an agent pauses another maker's webhook or cancels its run", async () => {
    const h = await host()
    const owners = await h.create('Owner job', 'window')
    const automation = () => h.store.listAutomations().find((a) => a.id === owners.id)!
    vi.spyOn(h.runtime, 'getWebhooks').mockReturnValue({
      automationOf: automation,
      lifecyclePending: async () => false
    } as never)
    const asked = person(false)
    const pause = await h.call('webhooks.pause', { hookId: 'wh_AbCdEfGhIjKlMnOp', paused: true })
    expect(pause.ok).toBe(false)
    expect(automation().enabled).toBe(true)
    const run = h.store.createAutomationRun(automation(), Date.now(), 'manual')
    const cancel = await h.call('automation.cancelRun', { automationId: owners.id, runId: run.id })
    expect(cancel.ok).toBe(false)
    const after = h.store.listAutomationRuns(owners.id).find((r) => r.id === run.id)
    expect(after?.status).toBe(run.status)
    expect(asked).toEqual([
      'Pause or resume the webhook of automation "Owner job", made by the owner.',
      'Cancel a run of automation "Owner job", made by the owner.'
    ])
  })
})
