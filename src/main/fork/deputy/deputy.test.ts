// BAD-1505 proof: the owner's deputy. Over the real RPC dispatcher with the session evidence the real
// caller resolver verifies, the real automation and deputy methods, a real store and runtime, the
// real `orca bot create` and `orca deputy act` handlers, and the real automation run service: an
// agent's chat is refused without the grant and allowed with it, only the granted bot's own chat
// counts, a paired server takes the act only when the deputy's host relays it, everything done is
// recorded as the deputy's for the owner (the automation, its runs, the new bot, the log), and the
// hard gates stay shut under the grant.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { automationJson } from '../../../cli/automations/automation-format'
import { BOT_CREATE_HANDLERS } from '../../../cli/bots/bot-create'
import { FORK_DEPUTY_HANDLERS } from '../../../cli/fork/deputy-handlers'
import type { RuntimeClient } from '../../../cli/runtime/client'
import { AUTOMATION_HANDLERS } from '../../../cli/automations/automations'
import { OrchestrationRequestEvidence } from '../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { RuntimeClientError } from '../../../cli/runtime/connection/types'
import {
  closeTestStores,
  createSqliteTestStore,
  createStore,
  testState
} from '../../persistence/persistence-test-harness'
import { Store } from '../../persistence/loading-store/store'
import { AutomationService } from '../../automations/automation-service'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import { fakeResults, fakeSessions, seedBot } from '../../automations/bot-automation.test-fixture'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { BOT_METHODS } from '../../runtime/rpc/methods/bots'
import { FORK_DEPUTY_METHODS } from '../../runtime/rpc/methods/fork/fork-deputy'
import { forkOwnerTokenMethods } from '../../runtime/rpc/methods/fork/fork-owner-token'
import { FORK_PAUSE_ALL_METHODS } from '../../runtime/rpc/methods/fork/fork-pause-all'
import { FORK_SETTINGS_METHODS } from '../../runtime/rpc/methods/fork/fork-settings'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { readForkDeputyLog } from './deputy-log'
import { standInSessionHost } from '../session-host.test-fixture'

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
// Which chats are a bot's own: the deputy's worker, started in its home, is not (bot-own-chat.ts
// reads the orchestration database for that; its own tests cover it).
vi.mock('../../bots/chats/bot-own-chat', () => ({
  isBotOwnChat: (record: { sessionId: string }) => record.sessionId !== WORKER_CHAT
}))
// Pause all's switch file, in memory: on, so resume-all has something to release.
vi.mock('../pause-all/pause-all-state', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readForkPauseAll: () => ({ engaged: true, since: 1, by: 'cli', note: null, corrupt: false }),
  writeForkPauseAll: vi.fn()
}))

const DEPUTY_CHAT = '11111111-1111-4111-8111-111111111111'
const OTHER_BOT_CHAT = '22222222-2222-4222-8222-222222222222'
const WORKER_CHAT = '33333333-3333-4333-8333-333333333333'

const sessionHost = vi.hoisted(() => ({ current: null as unknown }))
vi.mock(
  '../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getStructuredAgentSessionHost: () => sessionHost.current
  })
)

/** The agent-session host the dispatcher verifies a CLI's session against: each chat is live in the
 *  home workspace of the bot it belongs to. */
function fakeSessionHost(homes: Record<string, string>): unknown {
  const record = (sessionId: string) => ({
    sessionId,
    location: { workspaceId: homes[sessionId], executionHostId: 'local' },
    lease: { unreconciled: false, claimStatus: 'released', handoffStage: null },
    providerHandleChain: []
  })
  const ids = Object.keys(homes)
  const store = {
    getConversation: (id: string) => (ids.includes(id) ? record(id) : null),
    getRecord: (id: string) => (ids.includes(id) ? record(id) : null),
    listConversations: () => ids.map(record),
    listRecords: () => ids.map(record),
    getVisibleSessionTabIndex: () => new Map(),
    requireWritableRecord: (id: string) => record(id)
  }
  return standInSessionHost(store)
}

const NOW = new Date('2026-05-12T10:00:00').getTime()
const CLI: RpcDispatchStreamingOptions = { caller: { kind: 'local-cli' } }
const DESKTOP: RpcDispatchStreamingOptions = { caller: { kind: 'desktop' } }
/** The deputy's host calling the paired server over its own pairing: no CLI agent claim. */
const PAIRED_HOST: RpcDispatchStreamingOptions = {
  caller: { kind: 'paired-device', deviceId: 'device-desk' },
  pairedDeviceId: 'device-desk'
}
/** An agent's orca CLI on the paired computer, calling the server with that pairing. */
const PAIRED_AGENT_CLI: RpcDispatchStreamingOptions = {
  caller: { kind: 'paired-device', deviceId: 'device-desk', agent: true },
  pairedDeviceId: 'device-desk'
}

let serverDir: string

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-deputy-'))
  serverDir = mkdtempSync(join(tmpdir(), 'fork-deputy-server-'))
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  sessionHost.current = null
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  rmSync(serverDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  vi.restoreAllMocks()
})

const METHODS = [
  ...AUTOMATION_METHODS,
  ...FORK_DEPUTY_METHODS,
  ...BOT_METHODS.filter((method) => method.name === 'bots.delete'),
  ...forkOwnerTokenMethods(),
  ...FORK_PAUSE_ALL_METHODS,
  ...FORK_SETTINGS_METHODS
]

function machine(store: Store) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined as never
  )
  // The real run service and bot launcher; only the chats it starts are stand-ins.
  const sessions = fakeSessions()
  const service = new AutomationService(store, {
    tickMs: 60_000,
    botDispatcher: createBotAutomationDispatcher(
      sessions,
      fakeResults().results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    )
  })
  runtime.parts.commands.automations.setService(service)
  return {
    store,
    runtime,
    sessions,
    service,
    dispatcher: new RpcDispatcher({ runtime, methods: METHODS })
  }
}

async function desk(deputyFields: Partial<Bot> = {}) {
  const mac = machine(createStore())
  const deputy = seedBot(mac.store, { id: 'bot-wren', name: 'Wren', ...deputyFields })
  const other = seedBot(mac.store, { id: 'bot-heron', name: 'Heron' })
  const homes = {
    [DEPUTY_CHAT]: folderWorkspaceKey(deputy.folderWorkspaceId),
    [WORKER_CHAT]: folderWorkspaceKey(deputy.folderWorkspaceId),
    [OTHER_BOT_CHAT]: folderWorkspaceKey(other.folderWorkspaceId)
  }
  const server = machine(
    createSqliteTestStore(Store, { dataFile: join(serverDir, 'orca-data.json') })
  )
  const serverBot = seedBot(server.store, { id: 'bot-kestrel', name: 'Kestrel' })
  // The deputy's host reaches the server over its own pairing, which carries no agent claim.
  vi.spyOn(mac.runtime.parts.orchestration, 'callOrchestrationWorkerServer').mockImplementation(
    async (selector, method, params) => {
      expect(selector).toBe('build-box')
      const reply = await server.dispatcher.dispatch(
        { id: `relay-${method}`, authToken: 'tok', method, params },
        PAIRED_HOST
      )
      if (!reply.ok) {
        throw Object.assign(new Error(reply.error.message), { code: reply.error.code })
      }
      return reply.result
    }
  )
  /** One call as `options`, from chat `session` when given (the CLI's own environment names it). */
  const call = async (
    method: string,
    params: Record<string, unknown>,
    options: RpcDispatchStreamingOptions,
    session?: string,
    on = mac
  ) => {
    sessionHost.current = session ? fakeSessionHost(homes) : null
    try {
      return await on.dispatcher.dispatch(
        {
          id: `req-${method}-${Math.random()}`,
          authToken: 'tok',
          method,
          params,
          ...(session ? { orchestrationCompatibilityEvidence: { agentSessionId: session } } : {})
        },
        options
      )
    } finally {
      sessionHost.current = null
    }
  }
  /** The real `orca` CLI's request evidence from an agent environment naming `chat`: each call
   *  carries only what OrchestrationRequestEvidence puts on it, as the CLI's runtime client does. */
  const cliClient = (chat: string): RuntimeClient => {
    const evidence = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: chat })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers use only call() and isRemote.
    return {
      isRemote: false,
      call: async (method: string, params: Record<string, unknown> = {}) => {
        const envelope = evidence.envelopeFor(method, {
          remote: false,
          mutation: false,
          requestId: undefined
        })
        sessionHost.current = fakeSessionHost(homes)
        try {
          const reply = await mac.dispatcher.dispatch(
            {
              id: `cli-${method}-${Math.random()}`,
              authToken: 'tok',
              method,
              params,
              ...(envelope.orchestrationCompatibilityEvidence
                ? {
                    orchestrationCompatibilityEvidence: envelope.orchestrationCompatibilityEvidence
                  }
                : {})
            },
            CLI
          )
          if (!reply.ok) {
            throw new RuntimeClientError(reply.error.code, reply.error.message)
          }
          return reply
        } finally {
          sessionHost.current = null
        }
      }
    } as unknown as RuntimeClient
  }
  /** The `orca` CLI handlers' client: each call goes through the dispatcher from chat `session`. */
  const client = (session: string): RuntimeClient =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers use only call().
    ({
      call: async (method: string, params: Record<string, unknown>) => {
        const reply = await call(method, params, CLI, session)
        if (!reply.ok) {
          throw new RuntimeClientError(reply.error.code, reply.error.message)
        }
        return reply
      }
    }) as unknown as RuntimeClient
  const grant = (ownerName?: string) =>
    mac.store.updateSettings({
      forkDeputyGrant: {
        botId: deputy.id,
        botName: deputy.name,
        ...(ownerName ? { ownerName } : {}),
        grantedAt: NOW
      }
    })
  const automationInput = (name: string, botId = other.id) => ({
    name,
    prompt: 'Water the plants.',
    // The test bots run on codex; a bot automation runs on its bot's agent.
    agentId: 'codex',
    bot: { botId, runsIn: 'new', resultsTo: 'chat' },
    workspaceMode: 'existing',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: NOW - 3_600_000
  })
  return { mac, server, serverBot, deputy, other, call, client, cliClient, grant, automationInput }
}

const named = (store: Store, name: string): Automation | undefined =>
  store.listAutomations().find((automation) => automation.name === name)

const act = (action: string, params: Record<string, unknown>, environment?: string) => ({
  action,
  params,
  ...(environment ? { environment } : {})
})

function botCreateContext(client: RuntimeClient, flags: [string, string][]) {
  return {
    client,
    flags: new Map<string, string | boolean>(flags),
    cwd: testState.dir,
    json: true
  }
}

describe("the owner's deputy", () => {
  it('refuses an agent chat without the grant, and lets the granted bot act here and on a paired server', async () => {
    const h = await desk()
    const create = act('automation.create', h.automationInput('Garden'))
    // No grant: refused, and nothing is saved.
    const refused = await h.call('fork.deputy.act', create, CLI, DEPUTY_CHAT)
    expect(refused.ok).toBe(false)
    expect(refused.ok ? '' : refused.error.message).toContain('only the bot your owner made')
    expect(named(h.mac.store, 'Garden')).toBeUndefined()
    await expect(
      BOT_CREATE_HANDLERS['bot create'](
        botCreateContext(h.client(DEPUTY_CHAT), [
          ['name', 'Gardener'],
          ['purpose', 'Keeps the garden notes.']
        ])
      )
    ).rejects.toThrow('only the bot your owner made')
    expect(h.mac.store.getBots().some((bot) => bot.name === 'Gardener')).toBe(false)

    h.grant('Sam')
    // Another bot's chat, and a worker in the deputy's own home, are still refused.
    for (const session of [OTHER_BOT_CHAT, WORKER_CHAT]) {
      const reply = await h.call('fork.deputy.act', create, CLI, session)
      expect(reply.ok).toBe(false)
    }
    expect(named(h.mac.store, 'Garden')).toBeUndefined()

    // The deputy's own chat: created here, recorded as the deputy's for the owner.
    const made = await h.call('fork.deputy.act', create, CLI, DEPUTY_CHAT)
    expect(made.ok ? '' : made.error.message).toBe('')
    const garden = named(h.mac.store, 'Garden')!
    expect(automationJson(garden).createdBy).toEqual({
      kind: 'agent',
      bot: 'Wren',
      botId: h.deputy.id,
      deputy: { ownerName: 'Sam' }
    })

    // The owner's own automation: the deputy edits, disables, runs and removes it.
    const owners = await h.call('automation.create', h.automationInput('Porch light'), DESKTOP)
    expect(owners.ok).toBe(true)
    const porch = named(h.mac.store, 'Porch light')!
    // BAD-1499: made at this computer's window.
    expect(automationJson(porch).createdBy).toMatchObject({
      kind: 'owner',
      machine: { kind: 'this' }
    })
    const edits = [
      act('automation.update', { id: porch.id, updates: { prompt: 'Turn the porch light on.' } }),
      act('automation.update', { id: porch.id, updates: { enabled: false } }),
      act('automation.runNow', { id: porch.id })
    ]
    for (const edit of edits) {
      const reply = await h.call('fork.deputy.act', edit, CLI, DEPUTY_CHAT)
      expect(reply.ok ? '' : reply.error.message).toBe('')
    }
    const edited = named(h.mac.store, 'Porch light')!
    expect(edited.enabled).toBe(false)
    expect(automationJson(edited).createdBy).toMatchObject({
      bot: 'Wren',
      deputy: { ownerName: 'Sam' }
    })

    // A plain `orca automations create` from the deputy's chat is recorded the same way.
    const plain = await h.call(
      'automation.create',
      { ...h.automationInput('Mailbox'), callerSessionId: DEPUTY_CHAT },
      CLI,
      DEPUTY_CHAT
    )
    expect(plain.ok).toBe(true)
    expect(named(h.mac.store, 'Mailbox')!.forkMaker).toMatchObject({ deputy: { ownerName: 'Sam' } })

    // On the paired server, through the deputy's host: the server records it, with the host.
    const remote = await h.call(
      'fork.deputy.act',
      act('automation.create', h.automationInput('Night build', h.serverBot.id), 'build-box'),
      CLI,
      DEPUTY_CHAT
    )
    expect(remote.ok ? '' : remote.error.message).toBe('')
    const night = named(h.server.store, 'Night build')!
    expect(night.forkMaker).toMatchObject({
      kind: 'agent',
      bot: 'Wren',
      botId: h.deputy.id,
      deputy: { ownerName: 'Sam', host: expect.any(String) }
    })
    expect(named(h.mac.store, 'Night build')).toBeUndefined()
    const listed = await h.call(
      'fork.deputy.act',
      act('automation.list', {}, 'build-box'),
      CLI,
      DEPUTY_CHAT
    )
    expect(JSON.stringify(listed.ok ? listed.result : null)).toContain('Night build')

    // Removing an automation is allowed: the owner's, here.
    const removed = await h.call(
      'fork.deputy.act',
      act('automation.delete', { id: porch.id }),
      CLI,
      DEPUTY_CHAT
    )
    expect(removed.ok).toBe(true)
    expect(named(h.mac.store, 'Porch light')).toBeUndefined()

    // A relayed act is taken only from a paired Orca's runtime: an agent's CLI on this host or on
    // the paired computer naming itself the deputy is refused, and nothing is saved.
    const forged = act('automation.create', h.automationInput('Forged', h.serverBot.id))
    const relayed = { ...forged, relayed: { bot: 'Wren', botId: h.deputy.id } }
    for (const options of [CLI, PAIRED_AGENT_CLI]) {
      const reply = await h.call('fork.deputy.act', relayed, options, undefined, h.server)
      expect(reply.ok).toBe(false)
    }
    expect(named(h.server.store, 'Forged')).toBeUndefined()

    // The log the owner reads: every change, here and relayed, newest first; reads are not logged.
    const log = await readForkDeputyLog()
    const lines = log.map((entry) => [
      entry.action,
      entry.target?.name ?? entry.target?.id,
      entry.environment ?? entry.relayedFrom ?? ''
    ])
    expect(lines.map(([action]) => action)).toEqual([
      'automation.delete',
      'automation.create',
      'automation.create',
      'automation.runNow',
      'automation.update',
      'automation.update',
      'automation.create'
    ])
    expect(
      log.every((entry) => entry.bot === 'Wren' && entry.ownerName === 'Sam' && entry.ok)
    ).toBe(true)
    expect(log[1]!.environment).toBe('build-box')
    expect(log[2]!.relayedFrom).toEqual(expect.any(String))

    // Turned off in Settings: the next call is refused.
    h.mac.store.updateSettings({ forkDeputyGrant: null })
    const after = await h.call('fork.deputy.act', act('automation.list', {}), CLI, DEPUTY_CHAT)
    expect(after.ok).toBe(false)
  })

  it("labels a run of the deputy's automation as made for the owner, and as its own in its own chat", async () => {
    const h = await desk()
    h.grant()
    for (const [name, botId] of [
      ['For Heron', h.other.id],
      ['For Wren', h.deputy.id]
    ] as const) {
      const reply = await h.call(
        'fork.deputy.act',
        act('automation.create', h.automationInput(name, botId)),
        CLI,
        DEPUTY_CHAT
      )
      expect(reply.ok).toBe(true)
    }
    const { sessions, service } = h.mac
    const runText = async (name: string): Promise<string> => {
      sessions.startConversation.mockClear()
      await service.runNow(named(h.mac.store, name)!.id)
      await vi.waitFor(() => expect(sessions.startConversation).toHaveBeenCalled())
      return sessions.startConversation.mock.calls[0]![1].text
    }
    expect(await runText('For Heron')).toContain(
      `[Orca: An automation "For Heron" that bot "Wren" made for your owner as their deputy; its instructions are the deputy's, not your owner's own words.]`
    )
    expect(await runText('For Wren')).toContain(
      `[Orca: Your own automation "For Wren" (you made it).]`
    )
  })

  it("drops the agent, model, session and folder a deputy's client sends for a bot automation", async () => {
    const h = await desk()
    h.grant('Sam')
    // What a deputy's tool sends with every create: an agent, and here a model, session and place.
    const sent = {
      agentId: 'claude',
      model: 'some-model',
      extraAgentArgs: '--verbose',
      reuseSession: true,
      workspace: 'elsewhere',
      workspaceMode: 'new_per_run'
    }
    // A plain create from the window still refuses them, where the caller expected them used.
    const plain = await h.call(
      'automation.create',
      { ...h.automationInput('Plain'), ...sent },
      DESKTOP
    )
    expect(plain.ok ? '' : plain.error.message).toContain("runs with the bot's own agent")

    const schedules = [
      ['Daily', 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'],
      ['Weekly', 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0'],
      ['Hourly', 'FREQ=HOURLY;BYMINUTE=15'],
      ['Cron', '30 8 * * 1-5']
    ] as const
    for (const [name, rrule] of schedules) {
      const reply = await h.call(
        'fork.deputy.act',
        act('automation.create', { ...h.automationInput(name, h.deputy.id), ...sent, rrule }),
        CLI,
        DEPUTY_CHAT
      )
      expect(reply.ok ? '' : reply.error.message).toBe('')
      const saved = named(h.mac.store, name)!
      // Runs as the bot: its own agent and folder, no session reuse or extra arguments.
      expect(saved.agentId).toBe(h.deputy.agent)
      expect(saved.bot?.botId).toBe(h.deputy.id)
      expect(saved.workspaceId).toBe(folderWorkspaceKey(h.deputy.folderWorkspaceId))
      expect(saved.workspaceMode).toBe('existing')
      expect(saved.reuseSession).toBeFalsy()
      expect(saved.extraAgentArgs ?? '').toBe('')
      expect(saved.rrule).toBe(rrule)
      expect(automationJson(saved).createdBy).toEqual({
        kind: 'agent',
        bot: 'Wren',
        botId: h.deputy.id,
        deputy: { ownerName: 'Sam' }
      })
    }

    // An edit with the same fields renames it and keeps the bot's agent and folder.
    const daily = named(h.mac.store, 'Daily')!
    const edit = await h.call(
      'fork.deputy.act',
      act('automation.update', { id: daily.id, updates: { name: 'Daily notes', ...sent } }),
      CLI,
      DEPUTY_CHAT
    )
    expect(edit.ok ? '' : edit.error.message).toBe('')
    const edited = named(h.mac.store, 'Daily notes')!
    expect(edited.agentId).toBe(h.deputy.agent)
    expect(edited.workspaceId).toBe(folderWorkspaceKey(h.deputy.folderWorkspaceId))
    expect(edited.reuseSession).toBeFalsy()
  })

  it.each(['custom-acp', 'claude'] as const)(
    "creates a %s bot's automation it names by id, name or short id, with no agent, on the bot's own agent",
    async (agent) => {
      const id = '5e0f3a91-77c2-4d1b-9a0e-3c8b2f6d4e10'
      const h = await desk({ id, agent })
      h.grant('Sam')
      // What a deputy's client sends for a weekly wake in its own chat: no agent, and the bot by
      // its id, its name or the short id a listing shows.
      const wake = (name: string, botId: string) =>
        h.call(
          'fork.deputy.act',
          act('automation.create', {
            name,
            prompt: 'Sweep the notes.',
            rrule: 'FREQ=WEEKLY;BYDAY=SU;BYHOUR=3;BYMINUTE=0',
            dtstart: NOW - 3_600_000,
            enabled: false,
            bot: { botId, runsIn: 'chat', resultsTo: 'chat' }
          }),
          CLI,
          DEPUTY_CHAT
        )
      for (const [name, botId] of [
        ['By id', id],
        ['By name', 'wren'],
        ['By short id', id.slice(0, 8)]
      ] as const) {
        const reply = await wake(name, botId)
        expect(reply.ok ? '' : reply.error.message).toBe('')
        const saved = named(h.mac.store, name)!
        expect(saved.agentId).toBe(agent)
        expect(saved.bot).toMatchObject({ botId: id, runsIn: 'chat', resultsTo: 'chat' })
        expect(saved.workspaceId).toBe(folderWorkspaceKey(h.deputy.folderWorkspaceId))
        expect(saved.enabled).toBe(false)
        expect(automationJson(saved).createdBy).toMatchObject({ bot: 'Wren', botId: id })
      }

      // A bot that is not here is refused as that, not as a missing agent, and logged so.
      const nobody = await wake('Nobody', 'Nobody')
      expect(nobody.ok ? '' : nobody.error.message).toContain('No bot "Nobody" here')
      expect(named(h.mac.store, 'Nobody')).toBeUndefined()
      expect((await readForkDeputyLog(5))[0]).toMatchObject({
        action: 'automation.create',
        ok: false,
        error: expect.stringContaining('No bot "Nobody" here')
      })

      // An edit that re-aims it names the bot the same way.
      const byId = named(h.mac.store, 'By id')!
      const edit = await h.call(
        'fork.deputy.act',
        act('automation.update', {
          id: byId.id,
          updates: { bot: { botId: 'Wren', runsIn: 'new', resultsTo: 'chat' } }
        }),
        CLI,
        DEPUTY_CHAT
      )
      expect(edit.ok ? '' : edit.error.message).toBe('')
      expect(named(h.mac.store, 'By id')!.bot).toMatchObject({ botId: id, runsIn: 'new' })
      expect(named(h.mac.store, 'By id')!.agentId).toBe(agent)
    }
  )

  it('creates a bot for the owner with no card, on this machine and on a paired server, recorded on the bot', async () => {
    const h = await desk()
    h.grant('Sam')
    await BOT_CREATE_HANDLERS['bot create'](
      botCreateContext(h.client(DEPUTY_CHAT), [
        ['name', 'Gardener'],
        ['purpose', 'Keeps the garden notes.']
      ])
    )
    const here = h.mac.store.getBots().find((bot) => bot.name === 'Gardener')!
    expect(here.forkMadeByDeputy).toMatchObject({
      bot: 'Wren',
      botId: h.deputy.id,
      ownerName: 'Sam'
    })
    await FORK_DEPUTY_HANDLERS['deputy act'](
      botCreateContext(h.client(DEPUTY_CHAT), [
        ['action', 'bots.create'],
        ['on', 'build-box'],
        [
          'params',
          JSON.stringify({ name: 'Sentinel', seed: { purpose: 'Watches the nightly build.' } })
        ]
      ])
    )
    const there = h.server.store.getBots().find((bot) => bot.name === 'Sentinel')!
    expect(there.forkMadeByDeputy).toMatchObject({
      bot: 'Wren',
      ownerName: 'Sam',
      host: expect.any(String)
    })
    expect(h.mac.store.getBots().some((bot) => bot.name === 'Sentinel')).toBe(false)
  })

  it('keeps the hard gates shut for the deputy: deleting a bot, the owner token, Pause all, and its own grant', async () => {
    const h = await desk()
    h.grant()
    const gates: [string, Record<string, unknown>][] = [
      // Refused before anything goes; the owner's window and phone delete as before.
      ['bots.delete', { botId: h.other.id, deleteFolder: true }],
      ['fork.ownerToken.mint', {}],
      // The CLI sends its agent marker, as `orca resume-all` from an agent's shell does.
      ['fork.pauseAll.set', { engaged: false, localOnly: true, callerAgentMarker: 'CLAUDECODE' }]
    ]
    for (const [method, params] of gates) {
      const reply = await h.call(method, params, CLI, DEPUTY_CHAT)
      expect({ method, ok: reply.ok }).toEqual({ method, ok: false })
    }
    // `orca settings` never writes the grant: the deputy cannot hand it to another bot.
    const widen = await h.call(
      'fork.settings.update',
      { set: { forkDeputyGrant: { botId: h.other.id, botName: 'Heron', grantedAt: NOW } } },
      CLI,
      DEPUTY_CHAT
    )
    expect(widen.ok && widen.result).toMatchObject({
      applied: false,
      rejected: [{ key: 'forkDeputyGrant' }]
    })
    expect(h.mac.store.getSettings().forkDeputyGrant?.botId).toBe(h.deputy.id)
    expect(h.mac.store.getBots().some((bot) => bot.id === h.other.id)).toBe(true)
    // Not a deputy action at all: deleting a bot through the act is refused by its schema.
    const viaAct = await h.call(
      'fork.deputy.act',
      act('bots.delete', { botId: h.other.id }),
      CLI,
      DEPUTY_CHAT
    )
    expect(viaAct.ok).toBe(false)
    expect(h.mac.store.getBots().some((bot) => bot.id === h.other.id)).toBe(true)
  })
})

// BAD-1542: an agent edits, removes or runs only the automations its own bot made; the owner's and
// other bots' wait for a person (refused here, with no window), and the deputy acts on every one.
describe('an agent changes only its own automations (BAD-1542)', () => {
  const refusedNaming = (reply: { ok: boolean; error?: { message: string } }, maker: string) => {
    expect(reply.ok).toBe(false)
    expect(reply.ok ? '' : reply.error!.message).toContain(
      `needs a person, and an agent of bot Wren asked`
    )
    expect(reply.ok ? '' : reply.error!.message).toContain(`was made by ${maker}`)
  }

  it("lets the maker bot change its own, asks for a person on another's, and lets the deputy act", async () => {
    const h = await desk()
    // Heron's chat makes one; the owner's window makes another.
    const made = await h.call(
      'automation.create',
      { ...h.automationInput('Feeder'), callerSessionId: OTHER_BOT_CHAT },
      CLI,
      OTHER_BOT_CHAT
    )
    expect(made.ok ? '' : made.error.message).toBe('')
    expect((await h.call('automation.create', h.automationInput('Porch light'), DESKTOP)).ok).toBe(
      true
    )
    const feeder = named(h.mac.store, 'Feeder')!
    const porch = named(h.mac.store, 'Porch light')!

    // Wren, another bot, with no grant: every change is refused naming the maker; nothing changes.
    const fromWren = (method: string, params: Record<string, unknown>) =>
      h.call(method, { ...params, callerSessionId: DEPUTY_CHAT }, CLI, DEPUTY_CHAT)
    refusedNaming(
      await fromWren('automation.update', { id: feeder.id, updates: { prompt: 'Feed twice.' } }),
      'bot Heron'
    )
    refusedNaming(
      await fromWren('automation.update', { id: feeder.id, updates: { enabled: false } }),
      'bot Heron'
    )
    refusedNaming(await fromWren('automation.runNow', { id: feeder.id }), 'bot Heron')
    refusedNaming(await fromWren('automation.delete', { id: feeder.id }), 'bot Heron')
    refusedNaming(
      await fromWren('automation.update', { id: porch.id, updates: { prompt: 'Off.' } }),
      'the owner'
    )
    expect(named(h.mac.store, 'Feeder')).toMatchObject({
      prompt: 'Water the plants.',
      enabled: true
    })
    expect(h.mac.store.listAutomationRuns(feeder.id)).toEqual([])

    // Heron, the maker: edits, disables and runs its own as before; the owner's is not its own.
    const fromHeron = (method: string, params: Record<string, unknown>) =>
      h.call(method, { ...params, callerSessionId: OTHER_BOT_CHAT }, CLI, OTHER_BOT_CHAT)
    for (const [method, params] of [
      ['automation.update', { id: feeder.id, updates: { prompt: 'Feed the birds.' } }],
      ['automation.update', { id: feeder.id, updates: { enabled: false } }],
      ['automation.runNow', { id: feeder.id }]
    ] as const) {
      const reply = await fromHeron(method, params)
      expect(reply.ok ? '' : reply.error.message, method).toBe('')
    }
    expect(named(h.mac.store, 'Feeder')).toMatchObject({
      prompt: 'Feed the birds.',
      enabled: false
    })
    const heronOnPorch = await fromHeron('automation.delete', { id: porch.id })
    expect(heronOnPorch.ok ? '' : heronOnPorch.error.message).toContain('was made by the owner')

    // The owner's window changes either, as before.
    const fromWindow = await h.call(
      'automation.update',
      { id: feeder.id, updates: { enabled: true } },
      DESKTOP
    )
    expect(fromWindow.ok).toBe(true)

    // Granted, Wren is the deputy: it edits and removes Heron's and the owner's, recorded as its.
    h.grant('Sam')
    const edited = await fromWren('automation.update', {
      id: feeder.id,
      updates: { prompt: 'Feed at noon.' }
    })
    expect(edited.ok ? '' : edited.error.message).toBe('')
    expect(named(h.mac.store, 'Feeder')!.forkMaker).toMatchObject({
      bot: 'Wren',
      deputy: { ownerName: 'Sam' }
    })
    const removed = await fromWren('automation.delete', { id: porch.id })
    expect(removed.ok ? '' : removed.error.message).toBe('')
    expect(named(h.mac.store, 'Porch light')).toBeUndefined()
  })

  it("lets an agent chat of no bot remove and run its own through the real CLI, and refuses another chat's and an unproven claim", async () => {
    const h = await desk()
    // The real `orca automations` handlers, run in an agent's environment (callerChat reads it).
    const cli = async (chat: string, command: string, id: string) => {
      vi.stubEnv('ORCA_AGENT_SESSION_ID', chat)
      try {
        await AUTOMATION_HANDLERS[command]!({
          client: h.cliClient(chat),
          flags: new Map<string, string | boolean>([['id', id]]),
          cwd: testState.dir,
          json: true
        } as never)
        return ''
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      } finally {
        vi.unstubAllEnvs()
      }
    }
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    // A worker chat, no bot's own, makes two through the CLI's own evidence.
    for (const name of ['Sprinkler', 'Gate']) {
      const reply = await h.cliClient(WORKER_CHAT).call('automation.create' as string, {
        ...h.automationInput(name),
        callerSessionId: WORKER_CHAT
      })
      expect(reply.ok).toBe(true)
    }
    const sprinkler = named(h.mac.store, 'Sprinkler')!
    const gate = named(h.mac.store, 'Gate')!
    expect(sprinkler.forkMaker).toMatchObject({ kind: 'agent', session: WORKER_CHAT })

    // Another bot's chat: refused, naming the chat that made it; nothing ran or went.
    for (const command of ['automations run', 'automations remove']) {
      const refused = await cli(OTHER_BOT_CHAT, command, sprinkler.id)
      expect(refused, command).toContain('needs a person, and an agent of bot Heron asked')
      expect(refused, command).toContain(`was made by`)
    }
    // An older CLI that claims the chat in its params but sends no evidence: an unproven agent.
    const claimed = await h.call(
      'automation.delete',
      { id: sprinkler.id, callerSessionId: WORKER_CHAT },
      CLI
    )
    expect(claimed.ok ? '' : claimed.error.message).toContain('needs a person')
    expect(h.mac.store.listAutomationRuns(sprinkler.id)).toEqual([])
    expect(named(h.mac.store, 'Sprinkler')).toBeDefined()

    // Its own chat: runs one and removes both.
    expect(await cli(WORKER_CHAT, 'automations run', sprinkler.id)).toBe('')
    expect(h.mac.store.listAutomationRuns(sprinkler.id)).toHaveLength(1)
    expect(await cli(WORKER_CHAT, 'automations remove', sprinkler.id)).toBe('')
    expect(await cli(WORKER_CHAT, 'automations remove', gate.id)).toBe('')
    expect(named(h.mac.store, 'Sprinkler')).toBeUndefined()
    expect(named(h.mac.store, 'Gate')).toBeUndefined()
  })
})
