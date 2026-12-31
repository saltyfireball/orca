// BAD-1858: the maker rule (BAD-1542) holds for an agent that clears its environment
// (`env -i orca automations edit`): with no chat named, the host asks the process walk the owner
// checks use (BAD-1731, BAD-1761, BAD-1821). Over the real RPC dispatcher, the real automation and
// fork webhook methods, store and runtime; only the process read is a table. A person's terminal is
// still a service, and an owner's cron job goes with the owner token.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { seedBot } from '../../automations/bot-automation.test-fixture'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { FORK_WEBHOOK_METHODS } from '../../runtime/rpc/methods/fork/fork-webhooks'
import { ownerTokenStore } from '../../runtime/rpc/methods/fork/fork-owner-token'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { setForkPairingPersonConfirm } from '../pairing-person/pairing-person-gate'
import { setForkCallerProcessRead, type CallerProcess } from '../pairing-person/caller-process-tree'
import { attachForkWebhooks } from '../webhooks/webhook-service'
import { automationMakerOf } from '../../../shared/fork/automation-maker'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

// The orca CLI is process 500, 600 or 700; what started it is the table below.
const AGENT_CLI = 500
const PERSON_CLI = 600
const CRON_CLI = 700
const PROCESSES = new Map<number, CallerProcess>([
  [AGENT_CLI, { ppid: 501, command: 'node orca automations edit', executable: 'node' }],
  [501, { ppid: 502, command: 'env -i orca automations edit', executable: 'env' }],
  [502, { ppid: 503, command: 'claude --print', executable: 'claude' }],
  [503, { ppid: 1, command: 'bash', executable: 'bash' }],
  [PERSON_CLI, { ppid: 601, command: 'node orca automations edit', executable: 'node' }],
  [601, { ppid: 602, command: '-bash', executable: 'bash', terminal: true }],
  [602, { ppid: 1, command: 'sshd-session: alex@pts/0', executable: 'sshd-session' }],
  [CRON_CLI, { ppid: 701, command: 'node orca automations run', executable: 'node' }],
  [701, { ppid: 702, command: '/bin/sh -c orca automations run', executable: 'dash' }],
  [702, { ppid: 703, command: '/usr/sbin/CRON -f', executable: 'cron' }],
  [703, { ppid: 1, command: '/usr/sbin/cron -f', executable: 'cron' }]
])

type From = 'hidden-agent' | 'person-shell' | 'cron' | 'window'
const PID: Record<Exclude<From, 'window'>, number> = {
  'hidden-agent': AGENT_CLI,
  'person-shell': PERSON_CLI,
  cron: CRON_CLI
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-automation-hidden-agent-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
  setForkCallerProcessRead(async (pid) => PROCESSES.get(pid) ?? null)
})
afterEach(async () => {
  setForkPairingPersonConfirm(null)
  setForkCallerProcessRead(null)
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  vi.restoreAllMocks()
})

async function host() {
  const store = await createStore()
  const bot = seedBot(store, { name: 'Pelican' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined as never
  )
  attachForkWebhooks({ userDataPath: testState.dir, runtime: runtime as never })
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...AUTOMATION_METHODS, ...FORK_WEBHOOK_METHODS]
  })
  /** One call as the orca CLI makes it with an empty environment: no chat, no marker. */
  const call = (method: string, params: Record<string, unknown>, from: From) =>
    dispatcher.dispatch(
      { id: method, authToken: 'tok', method, params },
      from === 'window'
        ? { caller: { kind: 'desktop' } }
        : {
            caller: { kind: 'local-cli' },
            forkSocketCallerPid: PID[from],
            forkSocketPeerPid: async () => PID[from]
          }
    )
  const botJob = (name: string) => ({
    name,
    prompt: 'Sort the inbox.',
    agentId: bot.agent,
    bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' },
    workspaceMode: 'existing',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: Date.now() - 3_600_000
  })
  const create = async (name: string): Promise<Automation> => {
    const reply = await call('automation.create', botJob(name), 'window')
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    return store.listAutomations().find((automation) => automation.name === name)!
  }
  const named = (id: string) => store.listAutomations().find((a) => a.id === id)
  return { store, call, create, named, botJob }
}

function person(answer: boolean) {
  const asked: string[] = []
  setForkPairingPersonConfirm(async (ask) => {
    asked.push(`${ask.askedBy} | ${ask.detail}`)
    return answer
  })
  return asked
}

const ACTIONS = [
  ['edit', 'automation.update', (id: string) => ({ id, updates: { name: 'Renamed' } }), 'Edit'],
  ['remove', 'automation.delete', (id: string) => ({ id }), 'Remove'],
  ['run', 'automation.runNow', (id: string) => ({ id }), 'Run now of'],
  [
    'cancel',
    'automation.cancelRun',
    (id: string, runId?: string) => ({ automationId: id, runId }),
    'Cancel a run of'
  ],
  [
    'webhook add',
    'fork.webhooks.add',
    (id: string) => ({ name: 'deploy', automationId: id }),
    'Add a webhook that starts'
  ]
] as const

describe('the maker rule with no chat named (BAD-1858)', () => {
  for (const [action, method, params, verb] of ACTIONS) {
    it(`asks a person before an agent with a cleared environment can ${action} the owner's automation`, async () => {
      const h = await host()
      const owners = await h.create('Owner job')
      const run = h.store.parts.automations.createAutomationRun(owners, Date.now(), 'manual')
      const asked = person(false)
      const reply = await h.call(method, params(owners.id, run.id), 'hidden-agent')
      expect(reply.ok).toBe(false)
      expect(JSON.stringify(reply)).toContain('was made by the owner')
      expect(asked).toEqual([
        `an agent (the orca CLI runs under claude, process 502) | ${verb} automation "Owner job", made by the owner.`
      ])
      // Nothing changed.
      expect(h.named(owners.id)?.name).toBe('Owner job')
      expect(h.store.listAutomationRuns(owners.id).map((r) => [r.id, r.status])).toEqual([
        [run.id, run.status]
      ])
    })
  }

  it("lets a person's own terminal edit and remove at once, as a service", async () => {
    const h = await host()
    const owners = await h.create('Owner job')
    const asked = person(false)
    const edit = await h.call(
      'automation.update',
      { id: owners.id, updates: { name: 'Renamed' } },
      'person-shell'
    )
    expect(edit.ok, JSON.stringify(edit)).toBe(true)
    expect(h.named(owners.id)?.name).toBe('Renamed')
    const remove = await h.call('automation.delete', { id: owners.id }, 'person-shell')
    expect(remove.ok, JSON.stringify(remove)).toBe(true)
    expect(h.named(owners.id)).toBeUndefined()
    expect(asked).toEqual([])
  })

  it("asks for an owner's cron job without the owner token, and lets it through with it", async () => {
    const h = await host()
    const owners = await h.create('Owner job')
    const asked = person(false)
    const bare = await h.call(
      'automation.update',
      { id: owners.id, updates: { name: 'Renamed' } },
      'cron'
    )
    expect(bare.ok).toBe(false)
    expect(asked[0]).toMatch(/^the orca CLI on this host, run by process 703, which was detached/)

    const token = (await ownerTokenStore().mint()).token
    const edit = await h.call(
      'automation.update',
      { id: owners.id, updates: { name: 'Renamed' }, ownerToken: token },
      'cron'
    )
    expect(edit.ok, JSON.stringify(edit)).toBe(true)
    expect(h.named(owners.id)?.name).toBe('Renamed')
    const remove = await h.call('automation.delete', { id: owners.id, ownerToken: token }, 'cron')
    expect(remove.ok, JSON.stringify(remove)).toBe(true)
    expect(h.named(owners.id)).toBeUndefined()
    expect(asked).toHaveLength(1)
  })

  it('records an agent with a cleared environment as an agent of no known bot when it creates', async () => {
    const h = await host()
    const reply = await h.call('automation.create', h.botJob('Hidden job'), 'hidden-agent')
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    const made = h.store.listAutomations().find((a) => a.name === 'Hidden job')!
    expect(automationMakerOf(made)).toMatchObject({ kind: 'agent', machine: { kind: 'this' } })
    expect(automationMakerOf(made)).not.toHaveProperty('botId')
  })
})
