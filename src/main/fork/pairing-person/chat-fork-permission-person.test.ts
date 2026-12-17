// BAD-1919: agentSession.create with forkFrom takes no options and the fork inherits the source
// chat's permission mode, so an agent on Ask that names a Full access chat would get a Full access
// chat with nobody asked. The fork now asks a person when the source mode is wider than the owner's
// default and the caller's own chat, like a new chat at that mode (BAD-1855). Through the RPC
// dispatcher and the real create method; the host is a stand-in holding the source record.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STRUCTURED_AGENT_SESSION_METHODS } from '../../runtime/rpc/methods/structured-sessions/structured-agent-session'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY as STRUCTURED } from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { forkChatForkPermissionPerson } from './chat-permission-person'

let root: string
let runtime: OrcaRuntimeService
const records: Record<string, { permissionMode?: string }> = {
  'source-full': { permissionMode: 'full-access' },
  'source-ask': { permissionMode: 'ask' },
  'source-unset': {}
}
let forked: string[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-fork-permission-'))
  testState.dir = root
  const store = createStore()
  store.updateSettings({ nativeChatPermissionMode: 'ask' })
  runtime = new OrcaRuntimeService(store)
  forked = []
  setStructuredAgentSessionHost({
    deps: { store: { getRecord: (id: string) => records[id] } },
    serializeCreateIntent: async (_key: string, envelope: { sessionId: string }) => {
      forked.push(envelope.sessionId)
      return { ok: true, value: { sessionId: envelope.sessionId } }
    }
  } as unknown as StructuredAgentSessionHost)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  await closeTestStores()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
})

type Options = Parameters<RpcDispatcher['dispatch']>[1]
let n = 0

function fork(options: Options, source: string) {
  const sessionId = `chat-fork-${++n}`
  const fields = {
    worktree: 'id:workspace-1',
    agent: 'claude',
    forkFrom: { sessionId: source, throughItemId: 'item-1' }
  }
  return new RpcDispatcher({ runtime, methods: STRUCTURED_AGENT_SESSION_METHODS }).dispatch(
    {
      id: '1',
      authToken: 'owner',
      method: 'agentSession.create',
      params: {
        envelope: {
          sessionId,
          clientOperationId: `op-${n}`,
          expectedRuntimeFence: null,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.create',
            sessionId,
            fields
          })
        },
        ...fields
      }
    },
    options
  )
}

const AGENTS: [string, Options][] = [
  ['the orca CLI on this host', { caller: { kind: 'local-cli' } }],
  [
    "a paired computer's orca CLI",
    {
      caller: { kind: 'paired-device', deviceId: 'pc-1', agent: true },
      clientKind: 'runtime',
      clientCapabilities: [STRUCTURED]
    }
  ],
  ['a client of no known kind', { clientKind: 'runtime', clientCapabilities: [STRUCTURED] }]
]
const PERSONS: [string, Options][] = [
  ['the window', { caller: { kind: 'desktop' } }],
  [
    'a paired window',
    {
      caller: { kind: 'paired-device', deviceId: 'window-1' },
      clientKind: 'runtime',
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY, STRUCTURED]
    }
  ],
  [
    'a phone',
    {
      caller: { kind: 'paired-device', deviceId: 'phone-1' },
      clientKind: 'mobile',
      clientCapabilities: [STRUCTURED]
    }
  ]
]

function recordAsks(answer = true): PairingPersonAsk[] {
  const asks: PairingPersonAsk[] = []
  setForkPairingPersonConfirm(async (ask) => {
    asks.push(ask)
    return answer
  })
  return asks
}

describe("an agent's fork of a chat at a wider permission mode waits for a person (BAD-1919)", () => {
  it('refuses a fork of a full access chat with no window while the default is ask', async () => {
    for (const [who, options] of AGENTS) {
      const response = await fork(options, 'source-full')
      expect(response.ok, who).toBe(false)
      expect(JSON.stringify(response), who).toMatch(/needs a person/)
    }
    expect(forked).toEqual([])
  })

  it('asks the person, naming the fork and both modes, and forks only after Allow', async () => {
    const refused = recordAsks(false)
    expect((await fork(AGENTS[0]![1], 'source-full')).ok).toBe(false)
    expect(refused).toHaveLength(1)
    expect(forked).toEqual([])
    const asks = recordAsks()
    expect((await fork(AGENTS[0]![1], 'source-full')).ok).toBe(true)
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      ['chat-permission', 'A fork of a chat at full-access; your default for claude is ask.']
    ])
    expect(forked).toHaveLength(1)
  })

  it('forks at once for a person, and for a source no wider than the default', async () => {
    const asks = recordAsks()
    for (const [who, options] of PERSONS) {
      expect((await fork(options, 'source-full')).ok, who).toBe(true)
    }
    for (const [who, options] of AGENTS) {
      expect((await fork(options, 'source-ask')).ok, who).toBe(true)
      expect((await fork(options, 'source-unset')).ok, who).toBe(true)
    }
    expect(asks).toEqual([])
    expect(forked).toHaveLength(PERSONS.length + 2 * AGENTS.length)
  })

  it("goes at once when the asking chat's own mode is as wide as the source's", async () => {
    const asks = recordAsks()
    const ctx = { caller: { kind: 'local-cli' as const }, runtime }
    const params = { agent: 'claude', envelope: { sessionId: 'chat-new' } }
    await forkChatForkPermissionPerson(
      ctx,
      { ...params, forkFrom: { sessionId: 'source-full' } },
      'full-access'
    )
    expect(asks).toEqual([])
    await forkChatForkPermissionPerson(
      ctx,
      { ...params, forkFrom: { sessionId: 'source-full' } },
      'ask'
    )
    expect(asks.map((ask) => ask.detail)).toEqual([
      'A fork of a chat at full-access; your default for claude is ask and the asking chat runs at ask.'
    ])
  })
})
