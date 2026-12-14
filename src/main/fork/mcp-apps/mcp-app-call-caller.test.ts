// BAD-1780: agentSession.mcpAppCallTool from the orca CLI (this host's socket, or a paired
// computer's CLI over its pairing) is refused; a tool the server does not mark read-only runs only
// once the person confirms it from their own client, in Codex and Claude chats alike, whatever
// flag another caller sends; read-only tools and the person's confirmed calls run as before.
// Through the RPC dispatcher, the real method and the real Codex and Claude providers; only the
// structured host (one saved row per chat) and the agents' MCP connections are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STRUCTURED_AGENT_SESSION_MCP_APP_METHODS } from '../../runtime/rpc/methods/structured-sessions/catalog/structured-agent-session-mcp-app'
import { createCodexMcpApps } from '../../codex/structured/mcp-apps/codex-mcp-apps'
import { createClaudeMcpApps } from '../../claude/structured/mcp-apps/claude-mcp-apps'
import type { CodexSession } from '../../codex/structured/session-lifecycle/codex-structured-session-state'
import type { ClaudeSession } from '../../claude/structured/claude-structured-session-state'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'

const host = vi.hoisted(() => ({ current: null as unknown }))
vi.mock(
  '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-gate',
  () => ({ requireInstalledStructuredHost: async () => host.current })
)

const SERVER = 'notes-server'
// Each provider's own listing: one read-only tool and one that writes.
const TOOLS = [
  { name: 'list_notes', readOnly: true },
  { name: 'delete_note', readOnly: false }
]
let ran: string[]

const codexSessions = new Map<string, CodexSession>([
  [
    'codex-chat',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: liveThread reads only these fields.
    {
      ended: false,
      threadId: 'thread-1',
      connection: {
        closed: false,
        request: async (method: string, params: { tool?: string }) => {
          if (method === 'mcpServerStatus/list') {
            return {
              data: [
                {
                  name: SERVER,
                  tools: Object.fromEntries(
                    TOOLS.map((t) => [
                      t.name,
                      { name: t.name, annotations: { readOnlyHint: t.readOnly } }
                    ])
                  )
                }
              ]
            }
          }
          ran.push(`codex:${params.tool}`)
          return { content: [{ type: 'text', text: 'done' }] }
        }
      }
    } as unknown as CodexSession
  ]
])

const claudeSessions = new Map<string, ClaudeSession>([
  [
    'claude-chat',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: liveMcp reads only these fields.
    {
      capabilities: ['mcp_call_result_not_for_model_v1', 'mcp_call_check_permissions_v1'],
      connection: {
        closed: false,
        mcp: {
          status: async () => [
            {
              name: SERVER,
              status: 'connected',
              tools: TOOLS.map((t) => ({ name: t.name, annotations: { readOnly: t.readOnly } }))
            }
          ],
          callTool: async (tool: string) => {
            ran.push(`claude:${tool}`)
            return { content: [{ type: 'text', text: 'done' }] }
          },
          readResource: async () => null
        }
      }
    } as unknown as ClaudeSession
  ]
])

const PROVIDERS = {
  codex: createCodexMcpApps(codexSessions),
  claude: createClaudeMcpApps(claudeSessions)
}
const CHATS = [
  ['codex-chat', 'codex', 'codex:'],
  ['claude-chat', 'claude', `claude:mcp__${SERVER}__`]
] as const

let runtime: OrcaRuntimeService
beforeEach(() => {
  ran = []
  runtime = new OrcaRuntimeService()
  host.current = {
    historyItem: async () => ({
      body: { kind: 'tool-call', mcpApp: { server: SERVER, tool: 'show_notes' } }
    }),
    deps: {
      store: {
        getRecord: (id: string) => ({ provider: id === 'codex-chat' ? 'codex' : 'claude' })
      },
      agents: {
        registration: (provider: keyof typeof PROVIDERS) => ({
          adapter: { mcpApps: PROVIDERS[provider] }
        })
      }
    }
  }
})
afterEach(() => {
  host.current = null
})

type Options = Parameters<RpcDispatcher['dispatch']>[1]
const call = (sessionId: string, name: string, options: Options, confirmed?: true) =>
  new RpcDispatcher({ runtime, methods: STRUCTURED_AGENT_SESSION_MCP_APP_METHODS }).dispatch(
    {
      id: '1',
      authToken: 'owner',
      method: 'agentSession.mcpAppCallTool',
      params: {
        sessionId,
        itemId: 'item-1',
        name,
        arguments: {},
        ...(confirmed ? { confirmed } : {})
      }
    },
    options
  )

const PERSONS: [string, Options][] = [
  ['the window', { caller: { kind: 'desktop' } }],
  [
    'a paired window',
    {
      caller: { kind: 'paired-device', deviceId: 'window-1' },
      clientKind: 'runtime',
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
    }
  ],
  ['a phone', { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }]
]
const AGENTS: [string, Options][] = [
  ['the orca CLI on this host', { caller: { kind: 'local-cli' } }],
  [
    "a paired computer's orca CLI",
    { caller: { kind: 'paired-device', deviceId: 'pc-1', agent: true } }
  ]
]

describe('an MCP App tool call is confirmed by the person on the host (BAD-1780)', () => {
  it('refuses the orca CLI, confirmed or not, read-only or not', async () => {
    for (const [sessionId] of CHATS) {
      for (const [who, options] of AGENTS) {
        for (const tool of ['list_notes', 'delete_note']) {
          const response = await call(sessionId, tool, options, true)
          expect(response.ok, `${who} ${sessionId} ${tool}`).toBe(false)
          expect(JSON.stringify(response)).toMatch(/only from the user's own view of the app/)
        }
      }
    }
    expect(ran).toEqual([])
  })

  it('asks the person before a write tool in Codex and Claude chats, and runs it once confirmed', async () => {
    for (const [sessionId, , prefix] of CHATS) {
      for (const [who, options] of PERSONS) {
        ran = []
        const asked = await call(sessionId, 'delete_note', options)
        expect(asked.ok, `${who} ${sessionId}`).toBe(true)
        expect(asked.ok && asked.result, `${who} ${sessionId}`).toMatchObject({
          ok: false,
          confirm: { tool: 'delete_note' }
        })
        expect(ran).toEqual([])
        const confirmed = await call(sessionId, 'delete_note', options, true)
        expect(confirmed.ok && confirmed.result, `${who} ${sessionId}`).toMatchObject({ ok: true })
        expect(ran).toEqual([`${prefix}delete_note`])
      }
    }
  })

  it('ignores the confirmed flag from a caller the transport does not prove is a person', async () => {
    const unproven: Options[] = [
      // A paired client that is neither a phone nor a window that says it is one.
      { caller: { kind: 'paired-device', deviceId: 'other-1' }, clientKind: 'runtime' },
      // A declared client with no transport identity.
      { clientKind: 'runtime' }
    ]
    for (const [sessionId] of CHATS) {
      for (const options of unproven) {
        const response = await call(sessionId, 'delete_note', options, true)
        expect(response.ok && response.result).toMatchObject({
          ok: false,
          confirm: { tool: 'delete_note' }
        })
      }
    }
    expect(ran).toEqual([])
  })

  it('runs a read-only tool for the person with no question', async () => {
    for (const [sessionId, , prefix] of CHATS) {
      ran = []
      const response = await call(sessionId, 'list_notes', PERSONS[0]![1])
      expect(response.ok && response.result).toMatchObject({ ok: true })
      expect(ran).toEqual([`${prefix}list_notes`])
    }
  })
})
