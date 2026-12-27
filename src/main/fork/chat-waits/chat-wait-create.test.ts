// BAD-1861: `orca automations create --once --by` with no --bot, through the real CLI handler, the
// real RPC dispatcher with verified session evidence, the real automation and chat wait methods and
// the real store. The wait is saved for the chat that ran it, kept after the store is opened again
// (an app restart), and belongs to that chat under the maker rule; flags that pick another target
// are refused.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { AUTOMATION_HANDLERS } from '../../../cli/automations/automations'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { FORK_CHAT_WAIT_METHODS } from '../../runtime/rpc/methods/fork/fork-chat-waits'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { setForkPairingPersonConfirm } from '../pairing-person/pairing-person-gate'
import { unknownField } from '../../../shared/fork/unknown-field'
import { onceDueAt } from '../../../shared/automation-once'
import { automationMakerOf } from '../../../shared/fork/automation-maker'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

const CHAT = '11111111-1111-4111-8111-111111111111'
const OTHER_CHAT = '33333333-3333-4333-8333-333333333333'
const WORKSPACE = 'r1::/repo/wt'
const record = (sessionId: string) => ({
  sessionId,
  provider: 'claude',
  location: { workspaceId: WORKSPACE, executionHostId: 'local' },
  lease: { unreconciled: false, claimStatus: 'released', handoffStage: null },
  providerHandleChain: []
})
const LIVE = new Set([CHAT, OTHER_CHAT])
vi.mock(
  '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readAgentSessionRecordStore: () => ({
      getRecord: (id: string) => (LIVE.has(id) ? record(id) : null),
      getConversation: (id: string) => (LIVE.has(id) ? record(id) : null),
      listRecords: () => [...LIVE].map(record),
      listConversations: () => [...LIVE].map(record)
    })
  })
)
vi.mock(
  '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createCanonicalOrcaSessionResolver: () => (id: string) => id
  })
)
const sessionHost = vi.hoisted(() => ({ current: null as unknown }))
vi.mock(
  '../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getStructuredAgentSessionHost: () => sessionHost.current
  })
)

/** The chats are live here, so the dispatcher verifies the CLI's session evidence. */
function fakeSessionHost(): unknown {
  const store = {
    getConversation: (id: string) => (LIVE.has(id) ? record(id) : null),
    getRecord: (id: string) => (LIVE.has(id) ? record(id) : null),
    listConversations: () => [...LIVE].map(record),
    listRecords: () => [...LIVE].map(record),
    getVisibleSessionTabIndex: () => new Map(),
    requireWritableRecord: (id: string) => record(id)
  }
  const nothing = () => () => undefined
  return new Proxy({ deps: { store } }, { get: (host, key) => unknownField(host, key) ?? nothing })
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-chat-wait-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})
afterEach(async () => {
  setForkPairingPersonConfirm(null)
  sessionHost.current = null
  vi.unstubAllEnvs()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  vi.restoreAllMocks()
})

async function host() {
  const store = await createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'demo', badgeColor: '#fff', addedAt: 1 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined as never
  )
  vi.spyOn(runtime.parts.catalog, 'showManagedWorktree').mockResolvedValue({
    id: WORKSPACE,
    repoId: 'r1',
    path: '/repo/wt'
  } as never)
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...AUTOMATION_METHODS, ...FORK_CHAT_WAIT_METHODS]
  })
  /** The CLI's client: the chat it runs in rides as session evidence the host verifies. */
  const client = (chat: string) => ({
    isRemote: false,
    call: async (method: string, params?: unknown) => {
      sessionHost.current = fakeSessionHost()
      const reply = await dispatcher.dispatch(
        {
          id: 'req',
          authToken: 'tok',
          method,
          params,
          ...(chat ? { orchestrationCompatibilityEvidence: { agentSessionId: chat } } : {})
        },
        { caller: { kind: 'local-cli' } }
      )
      if (!reply.ok) {
        throw new Error(reply.error.message)
      }
      return { id: 'req', ok: true, result: reply.result }
    }
  })
  const cli = (chat: string, entries: [string, string | boolean][]) => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', chat)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler context fields create reads.
    const context = {
      flags: new Map<string, string | boolean>(entries),
      client: client(chat),
      cwd: '/repo',
      json: true
    } as unknown as HandlerContext
    return AUTOMATION_HANDLERS['automations create']!(context)
  }
  return { store, client, cli }
}

const BY = '2026-02-01T09:00:00Z'
const WAIT: [string, string | boolean][] = [
  ['name', 'CI check'],
  ['once', true],
  ['by', BY],
  ['prompt', 'Read the CI run and report']
]

describe("a chat's saved wait (BAD-1861)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('saves a wait that wakes the chat that ran it, kept when the store opens again', async () => {
    const h = await host()
    await h.cli(CHAT, WAIT)
    const [saved] = h.store.listAutomations()
    expect(saved).toMatchObject({
      name: 'CI check',
      agentId: 'claude',
      surface: 'chat',
      workspaceMode: 'existing',
      workspaceId: WORKSPACE,
      reuseSession: true,
      forkWakeChat: CHAT,
      once: { by: Date.parse(BY) }
    })
    expect(saved!.bot).toBeUndefined()
    expect(automationMakerOf(saved!)).toMatchObject({ kind: 'agent', session: CHAT })

    await closeTestStores()
    const reopened = (await createStore()).listAutomations()
    expect(reopened.map((a) => [a.id, a.forkWakeChat, onceDueAt(a)])).toEqual([
      [saved!.id, CHAT, Date.parse(BY)]
    ])
  })

  it('lets the chat stop its own wait, and asks a person before another chat stops it', async () => {
    const h = await host()
    await h.cli(CHAT, WAIT)
    const id = h.store.listAutomations()[0]!.id
    const asked: string[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asked.push(ask.detail)
      return false
    })
    await expect(h.client(OTHER_CHAT).call('automation.delete', { id })).rejects.toThrow(
      /needs a person/
    )
    expect(h.store.listAutomations()).toHaveLength(1)
    await h.client(CHAT).call('automation.delete', { id })
    expect(h.store.listAutomations()).toEqual([])
    expect(asked).toHaveLength(1)
  })

  it('refuses --once with no --by, and flags that pick another target or agent', async () => {
    const h = await host()
    await expect(
      h.cli(CHAT, [
        ['name', 'x'],
        ['once', true],
        ['prompt', 'p']
      ])
    ).rejects.toThrow()
    await expect(h.cli(CHAT, [...WAIT, ['provider', 'codex']])).rejects.toThrow(
      /--provider does not apply to a chat's wait/
    )
    expect(h.store.listAutomations()).toEqual([])
  })

  it('refuses a call with no verified chat', async () => {
    const h = await host()
    await expect(
      h.client('').call('fork.chatWaits.create', {
        name: 'x',
        prompt: 'p',
        by: Date.parse(BY)
      })
    ).rejects.toThrow(/wakes the chat that made it/)
    expect(h.store.listAutomations()).toEqual([])
  })
})
