// Fork (BAD-1441): `orca agent export` of a chat and `orca sleepers wake` with --environment. Each
// command runs its real CLI handler; its client hands each call to the paired host's real RPC
// handler as a paired CLI caller carrying the capabilities the CLI's transport sends for that
// method (clientCapabilitiesFor), so the host's chat gate runs as it does over the socket. Only the
// host's chat store, journal and window are stubbed. Before BAD-1441 both commands got
// structured_agent_session_unsupported.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))

const SESSION = 'aaaaaaaa-1111-4111-8111-111111111111'
const ORCA_ID = `orca_session_id:${SESSION}`

const chatHost = vi.hoisted(() => ({
  published: [] as string[],
  host: null as unknown
}))

vi.mock('../../main/native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => chatHost.host
}))
vi.mock(
  '../../main/runtime/agent-session/lifecycle/structured-agent-session-close',
  async (load) => ({
    ...(await load<object>()),
    structuredSessionSurfaceIsCurrent: () => true
  })
)
vi.mock('../../main/runtime/agent-conversations/agent-conversation-address', () => ({
  resolveAgentConversation: async () => ({
    kind: 'chat',
    orcaSessionId: 'orca_session_id:aaaaaaaa-1111-4111-8111-111111111111',
    record: { provider: 'claude', sessionId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    store: {}
  })
}))
vi.mock(
  '../../main/runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  () => ({
    resolveLineageRunningSession: (_store: unknown, sessionId: string) => ({
      kind: 'here',
      sessionId
    })
  })
)
vi.mock('../../main/fork/chat-handoff/chat-handoff-host', () => ({
  requireChatHandoffHost: async () => ({
    deps: { store: { getRecord: () => ({ conversationName: 'Harbor notes' }) } }
  })
}))
vi.mock('../../main/fork/chat-handoff/chat-handoff-entries', () => ({
  chatHandoffEntryOf: (item: unknown) => item,
  readChatHandoffRows: async () => ({
    complete: true,
    items: [
      { seq: 1, role: 'user', text: 'Summarize the harbor log' },
      { seq: 2, role: 'assistant', text: 'Three boats came in.' }
    ]
  })
}))

import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { clientCapabilitiesFor } from '../runtime/connection/websocket-transport'
import { FORK_SESSION_EXPORT_HANDLERS } from './session-export-handlers'
import { FORK_SLEEPERS_HANDLERS } from './sleepers-handlers'
import { FORK_SESSION_EXPORT_METHODS } from '../../main/runtime/rpc/methods/fork/fork-session-export'
import { STRUCTURED_AGENT_SESSION_REVEAL_METHODS } from '../../main/runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-reveal'
import { withFlatParts } from '../../main/fork/flat-runtime.test-fixture'
import type { SleeperRow } from '../../shared/fork/sleepers'

const HOST_METHODS = new Map<string, { handler: unknown }>(
  [...FORK_SESSION_EXPORT_METHODS, ...STRUCTURED_AGENT_SESSION_REVEAL_METHODS].map((method) => [
    method.name,
    method
  ])
)

const sleeper: SleeperRow = {
  id: SESSION,
  kind: 'chat',
  paneKey: `chat:${SESSION}`,
  worktreeId: 'wt-harbor',
  workspace: 'harbor',
  title: 'Harbor notes',
  agent: 'claude',
  model: null,
  stateStartedAt: 0,
  updatedAt: 0,
  local: true,
  state: 'asleep',
  idleMs: 60_000,
  lastActivityAt: 0,
  pinned: false,
  onScreen: false,
  memoryBytes: null
}

const runtime = withFlatParts({
  requireStore: () => ({ getSettings: () => ({}) }),
  prepareStructuredAgentSessionRevealWorkspace: async () => ({
    current: () => true,
    check: () => {},
    release: () => {}
  }),
  publishStructuredAgentSessionTab: async (input: {
    sessionId: string
    workspaceAuthority: { committed: () => void }
  }) => {
    chatHost.published.push(input.sessionId)
    input.workspaceAuthority.committed()
  },
  markBotThreadSeen: () => {},
  ensureStructuredAgentSessionHost: async () => {},
  // Upstream's layout-writing methods answer once their writes commit; nothing is queued here.
  answerLayoutWrite: <T extends object>(request: () => Promise<T>) => request()
})

let dir: string
const lines: string[] = []

/** `--environment harbor-box`: each call is the paired host's handler, the CLI its paired caller. */
function environmentContext(flags: Record<string, string | true>): HandlerContext {
  const call = async (method: string, params?: unknown) => {
    if (method === 'settings.get') {
      return { id: 'r', ok: true, result: { settings: {} } }
    }
    if (method === 'fork.sleepers.list') {
      return { id: 'r', ok: true, result: { rows: [sleeper] } }
    }
    const host = HOST_METHODS.get(method)
    if (!host) {
      throw new RuntimeClientError('method_not_found', method)
    }
    const ctx = {
      runtime,
      clientKind: 'runtime',
      clientCapabilities: clientCapabilitiesFor(method),
      caller: { kind: 'paired-device', deviceId: 'device-harbor-cli' }
    }
    try {
      const result = await (host.handler as (p: unknown, c: unknown) => Promise<unknown>)(
        params,
        ctx
      )
      return { id: 'r', ok: true, result }
    } catch (error) {
      throw new RuntimeClientError('runtime_error', (error as Error).message)
    }
  }
  return {
    flags: new Map(Object.entries({ environment: 'harbor-box', ...flags })),
    client: { isRemote: true, call },
    cwd: dir,
    json: false
  } as unknown as HandlerContext
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'environment-chat-'))
  lines.length = 0
  chatHost.published.length = 0
  chatHost.host = {
    reads: {
      sessionAgent: () => 'claude',
      revealSession: async (sessionId: string) => ({
        sessionId,
        workspaceId: 'wt-harbor',
        agent: 'claude',
        readable: true
      })
    },
    deps: {
      store: {
        getConversation: () => ({ provider: 'claude', location: { workspaceId: 'wt-harbor' } })
      }
    }
  }
  vi.spyOn(console, 'log').mockImplementation((line: string) => lines.push(line))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

describe('chat commands over --environment', () => {
  it("orca agent export of a chat writes the paired host's export", async () => {
    await FORK_SESSION_EXPORT_HANDLERS['agent export'](
      environmentContext({ id: ORCA_ID, out: 'harbor.md' })
    )
    const written = await readFile(join(dir, 'harbor.md'), 'utf8')
    expect(written).toContain('Summarize the harbor log')
    expect(written).toContain('Three boats came in.')
    expect(lines.join('\n')).toContain('Wrote 2 entries')
  })

  it('orca sleepers wake opens the chat on the paired host', async () => {
    await FORK_SLEEPERS_HANDLERS['sleepers wake'](environmentContext({ id: SESSION.slice(0, 8) }))
    expect(chatHost.published).toEqual([SESSION])
    expect(lines.join('\n')).toContain('Harbor notes: opened')
  })

  it('orca sleepers wake fails when the host refuses to open the chat', async () => {
    chatHost.host = {
      ...(chatHost.host as object),
      reads: {
        sessionAgent: () => 'claude',
        revealSession: async () => {
          throw new Error('agent_session_conflict')
        }
      }
    }
    await expect(
      FORK_SLEEPERS_HANDLERS['sleepers wake'](environmentContext({ id: SESSION.slice(0, 8) }))
    ).rejects.toThrow('This chat is no longer on this host.')
    expect(chatHost.published).toEqual([])
    expect(lines.join('\n')).not.toContain('opened')
  })
})
