// BAD-2175: a chat handed to the other agent never gets a wider permission mode than it had. The
// real RPC method (the tab menu's and the CLI's) and the real start on a usage limit, over the real
// service, runtime and create path; faked: the chat host the create ends at and the parked chats.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { FORK_CHAT_HANDOFF_METHODS } from '../../runtime/rpc/methods/fork/fork-chat-handoff'
import { fakeHistoryHost, said } from './chat-handoff-test-fixtures'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked reader sets it before the test calls it.
const parked = vi.hoisted(() => ({ changed: null as ((entries: unknown[]) => void) | null }))
vi.mock('../limit-resume/limit-resume-service', () => ({
  onForkLimitResumeChanged: (listener: (entries: unknown[]) => void) => {
    parked.changed = listener
  }
}))

const CLAUDE = 'chat-claude-0001'
const CODEX = 'chat-codex-00001'

type Create = StructuredAgentSessionHost['create']
let runtime: OrcaRuntimeService
let create: ReturnType<typeof vi.fn<Create>>
let records: Map<string, ReturnType<typeof agentSessionRecordFixture>>
const sent: string[] = []

function record(sessionId: string, provider: string, permissionMode?: AgentChatPermissionChoice) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handoff reads only the fields the fixture and this record set.
  records.set(sessionId, {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId })),
    provider,
    permissionMode
  } as ReturnType<typeof agentSessionRecordFixture>)
}

function open(settings: Partial<GlobalSettings>): void {
  runtime = new OrcaRuntimeService()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only settings are read.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => ({ forkChatHandoffOnLimit: 'auto', ...settings })
  } as never)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime.parts.chats, 'chatTabPerson').mockReturnValue('owner')
  vi.spyOn(runtime.parts.chatHost, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope, agent }) => {
      const base = records.get(CLAUDE)!
      return {
        envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
        provider: agent,
        agent,
        runtimeKind: 'native',
        location: base.location,
        accountHome: base.accountHome,
        options: runtime.parts.chatHost.structuredAgentSessionLaunchSeedOptions(agent)
      }
    }
  )
}

beforeEach(() => {
  records = new Map()
  sent.length = 0
  create = vi.fn<Create>(async (_caller, params) => {
    const { sessionId } = params.envelope
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start under test writes only its own permission choices here.
    record(sessionId, params.provider, params.options?.permissionMode as AgentChatPermissionChoice)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hand-off reads only the new chat's id.
    return { ok: true, value: { sessionId } } as never
  })
  const history = fakeHistoryHost([said(1, 'user', 'water the ferns'), said(2, 'assistant', 'ok')])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the members the hand-off and the create read.
  setStructuredAgentSessionHost({
    create,
    history: history.history,
    readStatusSummary: () => undefined,
    captureAgentStartDestination: () => null,
    mutations: {
      setUserConversationName: async () => null,
      send: async () => ({ ok: true })
    },
    deps: {
      adapter: {},
      store: { getRecord: (id: string) => records.get(id) ?? null, getOperationRow: () => null },
      agents: {
        definition: (provider: string) =>
          structuredAgentRuntimeMetadata(provider)?.definition ?? null
      }
    }
  } as never)
})
afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function handOff(
  sessionId: string,
  to: 'claude' | 'codex',
  caller: 'desktop' | 'local-cli' = 'local-cli'
) {
  const reply = await new RpcDispatcher({ runtime, methods: FORK_CHAT_HANDOFF_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method: 'fork.chatHandoff.start', params: { sessionId, to } },
    { caller: { kind: caller } }
  )
  expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, result: { status: 'started' } })
  return reply.ok
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plan and start replies both carry these fields.
      (reply.result as { mode: string; freshReason?: string; sessionId: string })
    : null
}

const startedAt = () => create.mock.lastCall?.[1].options?.permissionMode
const firstText = () => JSON.stringify(create.mock.lastCall?.[2])

const CODEX_FULL = {
  agentPermissionDefault: 'ask',
  agentPermissionOverrides: { codex: 'full-access' }
} as const

it.each(['local-cli', 'desktop'] as const)(
  'keeps Ask when a chat is handed off by %s, and says so',
  async (caller) => {
    open(CODEX_FULL)
    record(CLAUDE, 'claude', 'ask')
    await handOff(CLAUDE, 'codex', caller)
    expect(startedAt()).toBe('ask')
    expect(firstText()).toContain('Permission mode of this chat: Ask for approval.')
  }
)

it('keeps Ask when a usage limit hands the chat off', async () => {
  open(CODEX_FULL)
  record(CLAUDE, 'claude', 'ask')
  const { startForkChatHandoffOnLimit } = await import('./chat-handoff-on-limit')
  // The start does nothing under a test runner unless told otherwise.
  vi.stubEnv('VITEST', '')
  startForkChatHandoffOnLimit(runtime)
  vi.unstubAllEnvs()
  parked.changed!([
    {
      id: `chat:${CLAUDE}`,
      kind: 'chat',
      paneKey: '',
      sessionId: CLAUDE,
      worktreeId: null,
      agent: 'claude',
      title: 'Plans',
      resetsAt: 1_000,
      resumeAt: 1_000,
      tries: 0,
      maxTries: 3,
      state: 'parked',
      line: 'usage limit'
    }
  ])
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  expect(startedAt()).toBe('ask')
})

it.each<[AgentChatPermissionChoice | undefined, AgentChatPermissionChoice, string]>([
  // The source's mode, the other agent's default, the new chat's mode.
  ['full-access', 'ask', 'ask'],
  ['full-access', 'full-access', 'full-access'],
  ['full-access', 'own', 'own'],
  ['own', 'full-access', 'full-access'],
  ['own', 'ask', 'ask'],
  ['auto', 'own', 'auto'],
  // Codex has no Accept edits.
  ['accept-edits', 'full-access', 'ask'],
  // A chat with no saved mode runs as Ask.
  [undefined, 'full-access', 'ask']
])('from %s with the default %s starts at %s', async (source, codex, expected) => {
  open({ agentPermissionDefault: 'ask', agentPermissionOverrides: { codex } })
  record(CLAUDE, 'claude', source)
  await handOff(CLAUDE, 'codex')
  expect(startedAt()).toBe(expected)
})

it('starts a fresh chat rather than hand back to one with a wider mode', async () => {
  open(CODEX_FULL)
  record(CLAUDE, 'claude', 'ask')
  record(CODEX, 'codex', 'full-access')
  const there = await handOff(CODEX, 'claude')
  expect(startedAt()).toBe('ask')
  const back = await handOff(there!.sessionId, 'codex')
  expect(back).toMatchObject({ mode: 'new', freshReason: 'permission' })
  expect(startedAt()).toBe('ask')
})
