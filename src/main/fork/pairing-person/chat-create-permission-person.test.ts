// BAD-1855: agentSession.create with a permission mode wider than the owner's default for that
// agent waits for a person when the orca CLI (this host's socket, or a paired computer's CLI) or
// another caller the transport does not prove is a person calls it, and is refused with no window.
// A mode no wider than the default, a create with no mode, and the window, a paired window and a
// phone go at once. Through the RPC dispatcher, the real create method and a real settings store.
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
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { forkChatCreatePermissionPerson } from './chat-permission-person'

let root: string
let runtime: OrcaRuntimeService

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-create-permission-'))
  testState.dir = root
  const store = createStore()
  store.updateSettings({ nativeChatPermissionMode: 'ask' })
  runtime = new OrcaRuntimeService(store)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.restoreAllMocks()
  await closeTestStores()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
})

type Options = Parameters<RpcDispatcher['dispatch']>[1]
let n = 0

function create(options: Options, permissionMode?: string) {
  const sessionId = `chat-new-${++n}`
  const fields = {
    worktree: 'id:workspace-not-here',
    agent: 'claude',
    ...(permissionMode ? { options: { permissionMode } } : {})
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

function recordAsks(): PairingPersonAsk[] {
  const asks: PairingPersonAsk[] = []
  setForkPairingPersonConfirm(async (ask) => {
    asks.push(ask)
    return true
  })
  return asks
}

describe("an agent's new chat at a wider permission mode waits for a person (BAD-1855)", () => {
  it('refuses a new chat at full access with no window while the default is ask', async () => {
    expect(
      runtime.parts.chatHost.structuredAgentSessionLaunchSeedOptions('claude')?.permissionMode
    ).toBe('ask')
    for (const [who, options] of AGENTS) {
      const response = await create(options, 'full-access')
      expect(response.ok, who).toBe(false)
      expect(JSON.stringify(response), who).toMatch(/needs a person/)
    }
  })

  it('asks the person once, naming both modes, and goes on after Allow', async () => {
    const asks = recordAsks()
    const response = await create(AGENTS[0]![1], 'auto')
    expect(JSON.stringify(response)).not.toMatch(/needs a person/)
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      ['chat-permission', 'A new claude chat at auto; your default for claude is ask.']
    ])
  })

  it('goes at once for a mode no wider than the default, or none, and for a person', async () => {
    const asks = recordAsks()
    for (const [who, options] of AGENTS) {
      expect(JSON.stringify(await create(options, 'ask')), who).not.toMatch(/needs a person/)
      expect(JSON.stringify(await create(options)), who).not.toMatch(/needs a person/)
    }
    for (const [who, options] of PERSONS) {
      expect(JSON.stringify(await create(options, 'full-access')), who).not.toMatch(
        /needs a person/
      )
    }
    expect(asks).toEqual([])
  })

  it("goes at once when the owner's default for the agent is already full access", async () => {
    runtime = new OrcaRuntimeService(
      (() => {
        const store = createStore()
        store.updateSettings({ nativeChatPermissionMode: 'full-access' })
        return store
      })()
    )
    const asks = recordAsks()
    for (const [who, options] of AGENTS) {
      expect(JSON.stringify(await create(options, 'full-access')), who).not.toMatch(
        /needs a person/
      )
    }
    expect(asks).toEqual([])
  })

  it("compares with the asking chat's own mode as well as the default", async () => {
    const asks = recordAsks()
    const ctx = { caller: { kind: 'local-cli' as const }, runtime }
    const params = (mode: string) => ({
      agent: 'claude',
      envelope: { sessionId: 'chat-new' },
      options: { permissionMode: mode }
    })
    await forkChatCreatePermissionPerson(ctx, params('full-access'), 'full-access')
    await forkChatCreatePermissionPerson(ctx, params('auto'), 'full-access')
    expect(asks).toEqual([])
    await forkChatCreatePermissionPerson(ctx, params('full-access'), 'accept-edits')
    await forkChatCreatePermissionPerson(ctx, params('full-access'), 'own')
    expect(asks.map((ask) => ask.detail)).toEqual([
      'A new claude chat at full-access; your default for claude is ask and the asking chat runs at accept-edits.',
      'A new claude chat at full-access; your default for claude is ask and the asking chat runs at own.'
    ])
  })
})
