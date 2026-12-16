// BAD-1822: agentSession.setOption that widens a chat's permission mode waits for a person when the
// orca CLI (this host's socket, or a paired computer's CLI over its pairing) or another caller the
// transport does not prove is a person calls it, on the agent's own chat and on another chat; a
// narrower mode and a model pick go at once. Through the RPC dispatcher, the real method and a real
// structured host with two attached Claude chats.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS } from '../../runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-prompt-response'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY as STRUCTURED } from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { forkPermissionModeWidens } from './chat-permission-person'

const OWN = 'chat-own'
const OTHER = 'chat-other'

let rig: QueuedMessageTestRig
let runtime: OrcaRuntimeService

beforeEach(async () => {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    sessionId: OWN,
    attach: { options: { permissionMode: 'accept-edits' } }
  })
  const other = hostTestAttachParams(null, {
    envelope: {
      sessionId: OTHER,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    provider: 'claude',
    agent: 'claude',
    providerHandle: {
      kind: 'claude',
      sessionId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f61',
      leafUuid: null
    },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' },
    options: { permissionMode: 'accept-edits' }
  })
  expect(await rig.host.attach(QUEUED_RIG_CALLER, other)).toMatchObject({ ok: true })
  setStructuredAgentSessionHost(rig.host)
  runtime = new OrcaRuntimeService()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  await rig.dispose()
})

type Options = Parameters<RpcDispatcher['dispatch']>[1]
const mode = (sessionId: string) => rig.store.getRecord(sessionId)?.permissionMode

function setOption(sessionId: string, key: string, value: string, options: Options) {
  const fields = { key, value }
  return new RpcDispatcher({
    runtime,
    methods: STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS
  }).dispatch(
    {
      id: '1',
      authToken: 'owner',
      method: 'agentSession.setOption',
      params: {
        envelope: {
          sessionId,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: rig.store.getRecord(sessionId)?.lease.runtimeFence ?? null,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.setOption',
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
  // A declared client with no transport identity proves no person either.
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

describe("an agent widening a chat's permission mode waits for a person (BAD-1822)", () => {
  it('refuses accept edits to full access on its own chat and another chat with no window', async () => {
    for (const sessionId of [OWN, OTHER]) {
      for (const [who, options] of AGENTS) {
        const response = await setOption(sessionId, 'permissionMode', 'full-access', options)
        expect(response.ok, `${who} ${sessionId}`).toBe(false)
        expect(JSON.stringify(response), who).toMatch(/needs a person/)
        expect(mode(sessionId), `${who} ${sessionId}`).toBe('accept-edits')
      }
    }
  })

  it('widens once the person allows it, naming the chat and the modes', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    const response = await setOption(OTHER, 'permissionMode', 'full-access', AGENTS[0]![1])
    expect(response.ok).toBe(true)
    expect(mode(OTHER)).toBe('full-access')
    expect(mode(OWN)).toBe('accept-edits')
    expect(asks.map((ask) => [ask.action, ask.detail, ask.target?.id])).toEqual([
      ['chat-permission', 'Permission mode from accept-edits to full-access.', OTHER]
    ])
  })

  it('narrows and picks a model at once, back from full access to accept edits', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await setOption(OWN, 'permissionMode', 'full-access', PERSONS[0]![1])
    expect(asks).toEqual([])
    setForkPairingPersonConfirm(null)
    for (const [who, options] of AGENTS.slice(0, 2)) {
      expect((await setOption(OWN, 'permissionMode', 'accept-edits', options)).ok, who).toBe(true)
      expect(mode(OWN)).toBe('accept-edits')
      expect((await setOption(OWN, 'permissionMode', 'ask', options)).ok, who).toBe(true)
      expect(mode(OWN)).toBe('ask')
      const model = await setOption(OWN, 'model', 'claude-sonnet-5', options)
      expect(JSON.stringify(model), who).not.toMatch(/needs a person/)
      await setOption(OWN, 'permissionMode', 'full-access', PERSONS[0]![1])
    }
  })

  it('refuses own to full access or auto with no window (BAD-1855)', async () => {
    await setOption(OWN, 'permissionMode', 'own', PERSONS[0]![1])
    expect(mode(OWN)).toBe('own')
    for (const next of ['full-access', 'auto']) {
      for (const [who, options] of AGENTS) {
        const response = await setOption(OWN, 'permissionMode', next, options)
        expect(JSON.stringify(response), `${who} ${next}`).toMatch(/needs a person/)
        expect(mode(OWN), `${who} ${next}`).toBe('own')
      }
    }
    expect((await setOption(OWN, 'permissionMode', 'accept-edits', AGENTS[0]![1])).ok).toBe(true)
    expect(mode(OWN)).toBe('accept-edits')
  })

  it('lets the window, a paired window and a phone widen it as before', async () => {
    for (const [who, options] of PERSONS) {
      await setOption(OWN, 'permissionMode', 'ask', PERSONS[0]![1])
      const response = await setOption(OWN, 'permissionMode', 'full-access', options)
      expect(response.ok, who).toBe(true)
      expect(mode(OWN), who).toBe('full-access')
    }
  })
})

describe('which mode is wider (BAD-1822)', () => {
  it("orders each agent's own modes, puts the agent's own settings last and an unknown mode wider", () => {
    expect(forkPermissionModeWidens('claude', 'accept-edits', 'full-access')).toBe(true)
    expect(forkPermissionModeWidens('claude', 'full-access', 'accept-edits')).toBe(false)
    expect(forkPermissionModeWidens('claude', 'auto', 'auto')).toBe(false)
    expect(forkPermissionModeWidens('codex', 'ask', 'auto')).toBe(true)
    expect(forkPermissionModeWidens('claude', 'full-access', 'own')).toBe(true)
    // BAD-1855: own may ask for every tool, yet leaving it for auto or full access widens.
    expect(forkPermissionModeWidens('claude', 'own', 'full-access')).toBe(true)
    expect(forkPermissionModeWidens('claude', 'own', 'auto')).toBe(true)
    expect(forkPermissionModeWidens('codex', 'own', 'auto')).toBe(true)
    expect(forkPermissionModeWidens('claude', 'own', 'accept-edits')).toBe(false)
    expect(forkPermissionModeWidens('claude', 'own', 'ask')).toBe(false)
    expect(forkPermissionModeWidens('claude', 'own', 'own')).toBe(false)
    // An unset mode on an agent that asks runs as Ask.
    expect(forkPermissionModeWidens('claude', undefined, 'accept-edits')).toBe(true)
    expect(forkPermissionModeWidens('claude', undefined, 'ask')).toBe(false)
    expect(forkPermissionModeWidens('claude', 'full-access', 'bypass-everything')).toBe(true)
    expect(forkPermissionModeWidens('codex', 'full-access', 'accept-edits')).toBe(true)
  })
})
