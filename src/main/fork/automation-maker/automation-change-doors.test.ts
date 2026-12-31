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
import { removedWhileOff } from './automation-remake'
import { attachForkWebhooks } from '../webhooks/webhook-service'
import { runAsForkDeputy } from '../deputy/deputy-grant'
import { EVENT_ONLY_SCHEDULE } from '../../../shared/automation-event-triggers'
import { webhookRuleId } from '../../../shared/connector-webhook-contract'
import { standInSessionHost } from '../session-host.test-fixture'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
// The stand-in host keeps no turns: the owner opened each one.
vi.mock('../../bots/turns/bot-read-for', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  whomCallerWorksFor: async () => ({ kind: 'owner' })
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))
vi.mock('../../bots/chats/bot-session-tabs', async (importOriginal) => ({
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
  return standInSessionHost(store)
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
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined as never
  )
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...AUTOMATION_METHODS, ...WEBHOOK_METHODS, ...FORK_WEBHOOK_METHODS]
  })
  /** One call; an agent's names its chat, which the host verifies. */
  const call = async (
    method: string,
    params: Record<string, unknown>,
    from: 'agent' | 'window' | 'shell' = 'agent'
  ) => {
    // 'shell': the CLI's transport with no session evidence, an agent speaking the RPC by hand.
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
        from === 'window' ? DESKTOP : CLI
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
    vi.spyOn(h.runtime.parts.commands.automations, 'getWebhooks').mockReturnValue({
      automationOf: automation,
      lifecyclePending: async () => false
    } as never)
    const asked = person(false)
    const pause = await h.call('webhooks.pause', { hookId: 'wh_AbCdEfGhIjKlMnOp', paused: true })
    expect(pause.ok).toBe(false)
    expect(automation().enabled).toBe(true)
    const run = h.store.parts.automations.createAutomationRun(automation(), Date.now(), 'manual')
    const cancel = await h.call('automation.cancelRun', { automationId: owners.id, runId: run.id })
    expect(cancel.ok).toBe(false)
    const after = h.store.listAutomationRuns(owners.id).find((r) => r.id === run.id)
    expect(after?.status).toBe(run.status)
    expect(asked).toEqual([
      'Pause or resume the webhook of automation "Owner job", made by the owner.',
      'Cancel a run of automation "Owner job", made by the owner.'
    ])
  })

  // BAD-1630: upstream's key methods hand out or replace what starts the automation from outside.
  describe('the webhook key methods (BAD-1630)', () => {
    const OWNER_HOOK = 'wh_OwnerHookAbCdEfG'
    const OWN_HOOK = 'wh_PelicanHookAbCdE'
    const KEY_CALLS = [
      ['webhooks.reveal', 'reveal', {}, 'Read the key and URL of the webhook of'],
      [
        'webhooks.rotate',
        'rotate',
        { operationId: 'op-1', stopNow: false },
        'Rotate the secret of a webhook that starts'
      ],
      [
        'webhooks.secret',
        'setSecret',
        { operationId: 'op-1', adapter: 'standard', generate: true },
        'Set the signing secret of the webhook of'
      ],
      ['webhooks.sample', 'sample', { operationId: 'op-1' }, 'Send a sample call to the webhook of']
    ] as const

    async function keyHost() {
      const h = await host()
      const owners = await h.create('Owner job', 'window')
      const own = await h.create('Pelican job', 'agent')
      const service = {
        automationOf: (hookId: string) =>
          h.store
            .listAutomations()
            .find((a) => a.id === (hookId === OWN_HOOK ? own.id : owners.id))!,
        reveal: vi.fn(async () => ({ key: 'whk_secret', url: 'https://hooks.example/wh' })),
        rotate: vi.fn(async () => ({ cancelledCalls: 0 })),
        setSecret: vi.fn(async () => ({ secret: 'whsec_new' })),
        sample: vi.fn(async () => ({ callId: 'call-1' }))
      }
      vi.spyOn(h.runtime.parts.commands.automations, 'getWebhooks').mockReturnValue(
        service as never
      )
      return { ...h, service }
    }

    for (const [method, serviceMethod, params, verb] of KEY_CALLS) {
      it(`asks a person before an agent's ${method} on the owner's hook, and returns nothing when refused`, async () => {
        const h = await keyHost()
        const asked = person(false)
        const refused = await h.call(method, { hookId: OWNER_HOOK, ...params })
        expect(refused.ok).toBe(false)
        expect(JSON.stringify(refused)).toContain('was made by the owner')
        expect(JSON.stringify(refused)).not.toMatch(/whk_secret|whsec_new|hooks\.example/)
        expect(h.service[serviceMethod]).not.toHaveBeenCalled()
        expect(asked).toEqual([`${verb} automation "Owner job", made by the owner.`])

        person(true)
        const allowed = await h.call(method, { hookId: OWNER_HOOK, ...params })
        expect(allowed.ok, JSON.stringify(allowed)).toBe(true)
        expect(h.service[serviceMethod]).toHaveBeenCalledTimes(1)
      })
    }

    it('lets an agent reveal and rotate the hook of an automation it made, with no question', async () => {
      const h = await keyHost()
      const asked = person(false)
      const reveal = await h.call('webhooks.reveal', { hookId: OWN_HOOK })
      expect(reveal.ok, JSON.stringify(reveal)).toBe(true)
      expect(JSON.stringify(reveal)).toContain('whk_secret')
      const rotate = await h.call('webhooks.rotate', {
        hookId: OWN_HOOK,
        operationId: 'op-1',
        stopNow: false
      })
      expect(rotate.ok, JSON.stringify(rotate)).toBe(true)
      expect(asked).toEqual([])
    })

    it("answers the app's own calls as before, with no question", async () => {
      const h = await keyHost()
      const asked = person(false)
      for (const [method, serviceMethod, params] of KEY_CALLS) {
        const reply = await h.call(method, { hookId: OWNER_HOOK, ...params }, 'window')
        expect(reply.ok, JSON.stringify(reply)).toBe(true)
        expect(h.service[serviceMethod]).toHaveBeenCalledTimes(1)
      }
      expect(asked).toEqual([])
    })

    it("asks a person before the RPC spoken by hand from a shell reveals any hook's key", async () => {
      const h = await keyHost()
      const asked = person(false)
      const reply = await h.call('webhooks.reveal', { hookId: OWNER_HOOK }, 'shell')
      expect(reply.ok).toBe(false)
      expect(JSON.stringify(reply)).not.toContain('whk_secret')
      expect(h.service.reveal).not.toHaveBeenCalled()
      expect(asked).toEqual([
        'Read the key and URL of the webhook of automation "Owner job", made by the owner.'
      ])
    })
  })

  // BAD-1686: no orca CLI command calls upstream's pause or delete, so the CLI's transport with no
  // session evidence is an agent speaking the RPC by hand, as for the key methods.
  describe('upstream pause and delete spoken by hand from a shell (BAD-1686)', () => {
    async function shellHost() {
      const h = await host()
      const owners = await h.create('Owner job', 'window')
      await h.runtime.parts.commands.automations.update(owners.id, { enabled: false })
      const automation = () => h.store.listAutomations().find((a) => a.id === owners.id)
      vi.spyOn(h.runtime.parts.commands.automations, 'getWebhooks').mockReturnValue({
        automationOf: () => automation()!,
        lifecyclePending: async () => false
      } as never)
      return { ...h, automation }
    }

    it("asks a person before a shell's pause turns on the owner's switched-off automation", async () => {
      const h = await shellHost()
      const asked = person(false)
      const reply = await h.call(
        'webhooks.pause',
        { hookId: 'wh_AbCdEfGhIjKlMnOp', paused: false },
        'shell'
      )
      expect(reply.ok).toBe(false)
      expect(JSON.stringify(reply)).toContain('was made by the owner')
      expect(h.automation()!.enabled).toBe(false)
      expect(asked).toEqual([
        'Pause or resume the webhook of automation "Owner job", made by the owner.'
      ])
      person(true)
      const allowed = await h.call(
        'webhooks.pause',
        { hookId: 'wh_AbCdEfGhIjKlMnOp', paused: false },
        'shell'
      )
      expect(allowed.ok, JSON.stringify(allowed)).toBe(true)
      expect(h.automation()!.enabled).toBe(true)
    })

    it("asks a person before a shell's delete drops the owner's hook", async () => {
      const h = await shellHost()
      const asked = person(false)
      const reply = await h.call('webhooks.delete', { hookId: 'wh_AbCdEfGhIjKlMnOp' }, 'shell')
      expect(reply.ok).toBe(false)
      expect(h.automation()).toBeDefined()
      expect(asked).toEqual(['Remove the webhook of automation "Owner job", made by the owner.'])
    })

    it("answers the app's own pause and delete as before, with no question", async () => {
      const h = await shellHost()
      const asked = person(false)
      const pause = await h.call(
        'webhooks.pause',
        { hookId: 'wh_AbCdEfGhIjKlMnOp', paused: false },
        'window'
      )
      expect(pause.ok, JSON.stringify(pause)).toBe(true)
      expect(h.automation()!.enabled).toBe(true)
      const removed = await h.call('webhooks.delete', { hookId: 'wh_AbCdEfGhIjKlMnOp' }, 'window')
      expect(removed.ok, JSON.stringify(removed)).toBe(true)
      expect(asked).toEqual([])
    })
  })

  // BAD-2103: a person's off switch means off, though the automation stays the agent's (BAD-2072).
  describe("an agent's own automation a person switched off (BAD-2103)", () => {
    const HOOK = 'wh_PelicanHookAbCdE'
    const DAILY_NOON = 'FREQ=DAILY;BYHOUR=12;BYMINUTE=0'

    async function ownHost() {
      const h = await host()
      const { id } = await h.create('Pelican job', 'agent')
      const automation = () => h.store.listAutomations().find((a) => a.id === id)!
      vi.spyOn(h.runtime.parts.commands.automations, 'getWebhooks').mockReturnValue({
        automationOf: automation,
        lifecyclePending: async () => false
      } as never)
      const edit = (updates: object, from: 'agent' | 'window' | 'shell' = 'agent') =>
        h.call('automation.update', { id, updates }, from)
      const pause = (paused: boolean, from: 'agent' | 'window' = 'agent') =>
        h.call('webhooks.pause', { hookId: HOOK, paused }, from)
      return { ...h, id, automation, edit, pause }
    }

    it('waits for a person before its edit or webhook unpause switches it back on', async () => {
      const h = await ownHost()
      const maker = h.automation().forkMaker
      expect((await h.edit({ enabled: false }, 'window')).ok).toBe(true)
      expect(h.automation().forkMaker).toEqual(maker)

      const asked = person(false)
      const refused = await h.edit({ enabled: true })
      expect(refused.ok).toBe(false)
      expect(JSON.stringify(refused)).toContain('was switched off by the owner')
      expect((await h.edit({ enabled: true, rrule: DAILY_NOON })).ok).toBe(false)
      expect((await h.pause(false)).ok).toBe(false)
      expect(h.automation().enabled).toBe(false)
      const question =
        'Switch automation "Pelican job" back on, which was switched off by the owner.'
      expect(asked).toEqual([question, question, question])

      // Its other edits need no one, leave it off, and its own off does not replace the owner's.
      expect((await h.edit({ rrule: DAILY_NOON })).ok).toBe(true)
      expect((await h.edit({ enabled: false })).ok).toBe(true)
      expect(h.automation().enabled).toBe(false)
      expect((await h.edit({ enabled: true })).ok).toBe(false)

      person(true)
      const allowed = await h.edit({ enabled: true })
      expect(allowed.ok, JSON.stringify(allowed)).toBe(true)
      expect(h.automation().enabled).toBe(true)
      expect(h.automation().forkMaker).toEqual(maker)
      expect(h.automation()).not.toHaveProperty('forkSwitchedOffBy')
    })

    it("holds after the owner's webhook pause, and a plain terminal's off", async () => {
      const h = await ownHost()
      person(false)
      expect((await h.pause(true, 'window')).ok).toBe(true)
      expect((await h.pause(false)).ok).toBe(false)
      expect((await h.edit({ enabled: true }, 'window')).ok).toBe(true)
      expect((await h.edit({ enabled: false }, 'shell')).ok).toBe(true)
      expect(h.automation().forkSwitchedOffBy?.kind).toBe('service')
      const refused = await h.edit({ enabled: true })
      expect(JSON.stringify(refused)).toContain('was switched off by a person')
      expect(h.automation().enabled).toBe(false)
    })

    it('switches back on with no question what it, or Orca, or nobody recorded switched off', async () => {
      const h = await ownHost()
      const asked = person(false)
      expect((await h.edit({ enabled: false })).ok).toBe(true)
      expect((await h.edit({ enabled: true })).ok).toBe(true)
      expect((await h.pause(true)).ok).toBe(true)
      expect((await h.pause(false)).ok).toBe(true)
      // Orca's own upkeep writes outside any call.
      await h.runtime.parts.commands.automations.update(h.id, { enabled: false })
      expect(h.automation().forkSwitchedOffBy).toEqual({ kind: 'orca' })
      expect((await h.edit({ enabled: true })).ok).toBe(true)
      // A row switched off before the record existed names nobody.
      await h.runtime.parts.commands.automations.update(h.id, { enabled: false })
      delete h.automation().forkSwitchedOffBy
      expect((await h.edit({ enabled: true })).ok).toBe(true)
      expect(h.automation().enabled).toBe(true)
      expect(asked).toEqual([])
    })
  })

  // BAD-2114: neither Run now nor removing it and making it again gets round the person's off.
  describe('Run now, and remove then create, after a person switched it off (BAD-2114)', () => {
    const PROMPT = 'Read the new mail in the shared inbox and sort each message into its folder.'
    const NEAR = 'Read new mail in the shared inbox, and sort each message into its folder.'
    const DAILY_NINE = 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'
    const DAILY_NOON = 'FREQ=DAILY;BYHOUR=12;BYMINUTE=0'

    async function remakeHost() {
      const h = await host()
      const make = (
        fields: { name?: string; prompt?: string; rrule?: string },
        from: 'agent' | 'window' = 'agent'
      ) =>
        h.call(
          'automation.create',
          {
            name: 'Sort mail',
            prompt: PROMPT,
            agentId: h.bot.agent,
            bot: { botId: h.bot.id, runsIn: 'new', resultsTo: 'chat' },
            workspaceMode: 'existing',
            rrule: DAILY_NINE,
            dtstart: Date.now() - 3_600_000,
            ...fields
          },
          from
        )
      const ids = () => h.store.listAutomations().map(({ id }) => id)
      const made = async (...args: Parameters<typeof make>) => {
        const before = ids()
        const reply = await make(...args)
        expect(reply.ok, JSON.stringify(reply)).toBe(true)
        return ids().find((id) => !before.includes(id))!
      }
      const switchOff = async (id: string, from: 'agent' | 'window' = 'window') =>
        expect(
          (await h.call('automation.update', { id, updates: { enabled: false } }, from)).ok
        ).toBe(true)
      const remove = async (id: string, from: 'agent' | 'window' = 'agent') => {
        const reply = await h.call('automation.delete', { id }, from)
        expect(reply.ok, JSON.stringify(reply)).toBe(true)
        expect(ids()).not.toContain(id)
      }
      return { ...h, make, made, ids, switchOff, remove }
    }

    it('waits for a person before the agent makes a removed one again, over a restart', async () => {
      const h = await remakeHost()
      const id = await h.made({})
      await h.switchOff(id)
      const asked = person(false)
      await h.remove(id)
      expect(asked).toEqual([])

      removedWhileOff.reopenForTests()
      const again = await h.make({
        prompt: `  ${PROMPT.replaceAll(' ', '\n ')}`,
        rrule: DAILY_NOON
      })
      expect(again.ok).toBe(false)
      expect(JSON.stringify(again)).toContain('was switched off by the owner')
      expect((await h.make({ name: 'Mail helper', prompt: NEAR })).ok).toBe(false)
      expect(h.ids()).toEqual([])
      expect(asked).toEqual([
        'Make automation "Sort mail", which does what "Sort mail" did; that one was switched off by the owner.',
        'Make automation "Mail helper", which does what "Sort mail" did; that one was switched off by the owner.'
      ])

      // A different one needs no one: another task, or one like it on another trigger.
      await h.made({ prompt: 'Post the weekly build times.' })
      await h.made({ prompt: NEAR, rrule: DAILY_NOON })
      expect(asked).toHaveLength(2)

      // The person's yes makes it, and clears the record.
      person(true)
      const allowed = await h.made({})
      const later = person(false)
      await h.remove(allowed)
      await h.made({})
      expect(later).toEqual([])
    })

    it('compares with the prompt and trigger it had when switched off, whatever the agent edits since', async () => {
      const h = await remakeHost()
      const OTHER = 'Count the open windows on each floor.'
      const edit = async (id: string, updates: object) => {
        const reply = await h.call('automation.update', { id, updates })
        expect(reply.ok, JSON.stringify(reply)).toBe(true)
      }
      const id = await h.made({})
      await h.switchOff(id)
      const asked = person(false)
      await edit(id, { prompt: 'Water the plants in the lobby.' })
      await edit(id, { prompt: OTHER, rrule: DAILY_NOON })
      expect(asked).toEqual([])
      const on = await h.call('automation.update', { id, updates: { enabled: true } })
      expect(on.ok).toBe(false)
      // The original beside the edited one that is still off.
      expect((await h.make({})).ok).toBe(false)
      expect(asked).toHaveLength(2)

      await h.remove(id)
      removedWhileOff.reopenForTests()
      expect((await h.make({})).ok).toBe(false)
      expect((await h.make({ prompt: NEAR })).ok).toBe(false)
      expect((await h.make({ prompt: OTHER })).ok).toBe(false)
      expect(asked).toHaveLength(5)
      expect(h.ids()).toEqual([])
      await h.made({ prompt: 'Post the weekly build times.' })
      expect(asked).toHaveLength(5)
    })

    it('waits for a person before a copy beside the one still off, and after a webhook delete', async () => {
      const h = await remakeHost()
      const id = await h.made({})
      await h.switchOff(id)
      const asked = person(false)
      expect((await h.make({})).ok).toBe(false)
      expect(asked).toHaveLength(1)

      // The hook is all that starts it, so its delete removes the automation.
      const automation: Automation = {
        ...h.store.listAutomations()[0]!,
        ...EVENT_ONLY_SCHEDULE,
        on: [{ id: webhookRuleId('wh_PelicanHookAbCdE'), source: 'webhook', event: 'call', rev: 0 }]
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: webhooks.delete reads only these members.
      vi.spyOn(h.runtime.parts.commands.automations, 'getWebhooks').mockReturnValue({
        automationOf: () => automation,
        lifecyclePending: async () => false
      } as never)
      const dropped = await h.call('webhooks.delete', { hookId: 'wh_PelicanHookAbCdE' })
      expect(dropped.ok, JSON.stringify(dropped)).toBe(true)
      expect(h.ids()).toEqual([])
      expect((await h.make({})).ok).toBe(false)
      expect(asked).toHaveLength(2)
    })

    it('waits for a person before the agent edits another of its automations into that work (BAD-2134)', async () => {
      const h = await remakeHost()
      const OTHER = 'Post the weekly build times.'
      const off = await h.made({})
      const on = await h.made({ name: 'Build times', prompt: OTHER, rrule: DAILY_NOON })
      await h.switchOff(off)
      const row = () => h.store.listAutomations().find(({ id }) => id === on)!
      const edit = (updates: object, from: 'agent' | 'window' = 'agent') =>
        h.call('automation.update', { id: on, updates }, from)
      const asked = person(false)

      const refused = await edit({ prompt: PROMPT })
      expect(refused.ok).toBe(false)
      expect(JSON.stringify(refused)).toContain('was switched off by the owner')
      expect((await edit({ prompt: NEAR, rrule: DAILY_NINE })).ok).toBe(false)
      // In two steps: the near prompt on its own trigger is free, the trigger then is not.
      expect((await edit({ prompt: NEAR })).ok).toBe(true)
      expect((await edit({ rrule: DAILY_NINE })).ok).toBe(false)
      expect(row()).toMatchObject({ prompt: NEAR, rrule: DAILY_NOON, enabled: true })
      const question =
        'Edit automation "Build times" to do what "Sort mail" did; that one was switched off by the owner.'
      expect(asked).toEqual([question, question, question])

      // Removed, it still holds.
      await h.remove(off)
      expect((await edit({ prompt: PROMPT })).ok).toBe(false)
      expect(asked).toHaveLength(4)

      // Other work, and the owner's own edit, need no one.
      expect((await edit({ prompt: OTHER, rrule: DAILY_NINE })).ok).toBe(true)
      expect((await edit({ prompt: PROMPT }, 'window')).ok).toBe(true)
      expect(asked).toHaveLength(4)

      // A save that leaves the prompt and trigger as they are is never asked about.
      const own = await h.made({ name: 'Build times 2', prompt: OTHER })
      person(true)
      expect((await h.call('automation.update', { id: own, updates: { prompt: PROMPT } })).ok).toBe(
        true
      )
      const later = person(false)
      const same = { name: 'Renamed', prompt: PROMPT, rrule: DAILY_NINE, enabled: true }
      expect((await h.call('automation.update', { id: own, updates: same })).ok).toBe(true)
      expect(later).toEqual([])
    })

    it("asks nothing after the owner's own removal, for the owner, or past the age limit", async () => {
      const h = await remakeHost()
      const asked = person(false)
      const first = await h.made({})
      await h.switchOff(first)
      await h.remove(first)
      // The owner makes it, the owner removes it: only a removal of the agent's own clears the record.
      const owners = await h.made({}, 'window')
      await h.remove(owners, 'window')
      expect((await h.make({})).ok).toBe(false)
      expect(asked).toHaveLength(1)
      person(true)
      const second = await h.made({})
      const later = person(false)
      await h.switchOff(second)
      await h.remove(second, 'window')
      const third = await h.made({})
      await h.switchOff(third)
      await h.remove(third)
      vi.setSystemTime(Date.now() + 91 * 24 * 60 * 60 * 1000)
      await h.made({})
      expect(later).toEqual([])
    })

    it('waits for a person before Run now by its agent, and only for what a person switched off', async () => {
      const h = await remakeHost()
      const run = vi
        .spyOn(h.runtime.parts.commands.automations, 'runNow')
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only returns the run.
        .mockImplementation(async () => ({ id: 'run-1' }) as never)
      const id = await h.made({})
      const runNow = (from: 'agent' | 'window' = 'agent') =>
        h.call('automation.runNow', { id }, from)
      const asked = person(false)
      await h.switchOff(id, 'agent')
      expect((await runNow()).ok).toBe(true)
      // Orca's own off, written outside any call.
      await h.runtime.parts.commands.automations.update(id, { enabled: true })
      await h.runtime.parts.commands.automations.update(id, { enabled: false })
      expect((await runNow()).ok).toBe(true)
      expect(asked).toEqual([])
      expect(run).toHaveBeenCalledTimes(2)

      await h.switchOff(id)
      const refused = await runNow()
      expect(refused.ok).toBe(false)
      expect(JSON.stringify(refused)).toContain('was switched off by the owner')
      expect(run).toHaveBeenCalledTimes(2)
      expect(asked).toEqual([
        'Run automation "Sort mail" now, which was switched off by the owner.'
      ])
      expect((await runNow('window')).ok).toBe(true)
      person(true)
      expect((await runNow()).ok).toBe(true)
      expect(run).toHaveBeenCalledTimes(4)

      // What the agent switched off itself it may also remove and make again.
      const own = person(false)
      const other = await h.made({ prompt: 'Post the weekly build times.' })
      await h.switchOff(other, 'agent')
      await h.remove(other)
      await h.made({ prompt: 'Post the weekly build times.' })
      expect(own).toEqual([])
    })
  })
})
