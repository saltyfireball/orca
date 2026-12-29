// BAD-1864: an MCP server's form becomes a question card only a person answers. Claude, Codex and
// ACP mark the card personOnly where they build it (an agent's own question stays unmarked), the
// mark survives the journal, and agentSession.respondToQuestion refuses the orca CLI (this host's or
// a paired computer's) on a marked card while the window and a phone go on. Through a real host, an
// ACP lane raising both kinds of elicitation/create, the RPC dispatcher and the real method.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ElicitationRequest } from '@anthropic-ai/claude-agent-sdk'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp/acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../../acp/journal/acp-structured-lane'
import { AcpStructuredPrompts } from '../../acp/requests/acp-structured-prompts'
import { claudeElicitationForm } from '../../claude/structured/permissions/claude-mcp-elicitation'
import { zcodeInteractionPresentation } from '../../zcode/structured/prompts/zcode-structured-interactions'
import { codexMcpFormPresentation } from '../../codex/structured/prompts/codex-mcp-form-elicitation'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS } from '../../runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-prompt-response'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY as STRUCTURED } from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'

const PROVIDER_SESSION = 'native-session'
const SCHEMA = {
  type: 'object',
  properties: {
    confirm: { type: 'boolean', title: 'Deploy the release to the staging site?' }
  },
  required: ['confirm']
}

let rig: QueuedMessageTestRig
let lane: AcpStructuredLane

beforeEach(async () => {
  rig = await createQueuedMessageTestRig()
  lane = new AcpStructuredLane({
    sink: providerTimelineSink(rig.providerEvents())!,
    sessionId: HOST_TEST_SESSION,
    agent: 'antigravity',
    agentName: 'Antigravity',
    generation: 'gen-1',
    providerSessionId: PROVIDER_SESSION,
    dialect: ANTIGRAVITY_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: () => {},
    onFailed: () => {}
  })
  setStructuredAgentSessionHost(rig.host)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  lane.dispose()
  vi.restoreAllMocks()
  await rig.dispose()
})

/** Raises an MCP server's form and the agent's own question; their journal rows, read back. */
async function raiseBoth() {
  const prompts = new AcpStructuredPrompts(
    () => lane,
    () => true
  )
  lane.apply([{ type: 'turn.open', turn: 'turn-1', at: 1000 }])
  const raise = (message: string, id: string) =>
    void prompts
      .handle(
        'elicitation/create',
        { sessionId: PROVIDER_SESSION, mode: 'form', message, requestedSchema: SCHEMA },
        { id, signal: new AbortController().signal }
      )
      .catch(() => {})
  raise('A deploy server asks before it ships.', '1')
  raise('The agent has a question.', '2')
  await rig.host.flushStreamedEvents(HOST_TEST_SESSION)
  const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
  const questions = history.ok
    ? history.page.items.filter((item) => item.body.kind === 'question')
    : []
  expect(questions).toHaveLength(2)
  const form = questions.find((item) => 'personOnly' in item.body)
  const own = questions.find((item) => !('personOnly' in item.body))
  return { form: form!, own: own! }
}

type Options = Parameters<RpcDispatcher['dispatch']>[1]

function answer(itemId: string, options: Options) {
  return new RpcDispatcher({
    runtime: new OrcaRuntimeService(),
    methods: STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS
  }).dispatch(
    {
      id: '1',
      authToken: 'owner',
      method: 'agentSession.respondToQuestion',
      params: {
        envelope: {
          sessionId: HOST_TEST_SESSION,
          clientOperationId: 'operation-1',
          expectedRuntimeFence: 1,
          payloadFingerprint: 'a'.repeat(64)
        },
        itemId,
        expectedRevision: 1,
        answers: [{ questionId: 'q1', optionIds: ['o1'] }]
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
  ]
]
const PERSONS: [string, Options][] = [
  ['the window', { caller: { kind: 'desktop' } }],
  [
    'a phone',
    {
      caller: { kind: 'paired-device', deviceId: 'phone-1' },
      clientKind: 'mobile',
      clientCapabilities: [STRUCTURED]
    }
  ]
]

describe("an MCP server's form is answered by a person (BAD-1864)", () => {
  it("marks an ACP chat's server form for a person only, and keeps the mark in the journal", async () => {
    const { form, own } = await raiseBoth()
    expect(form.body).toMatchObject({ kind: 'question', personOnly: true })
    expect(own.body.kind).toBe('question')
  })

  it("refuses the orca CLI's answer to the form as a server's form, and to the agent's own question as upstream does", async () => {
    const { form, own } = await raiseBoth()
    for (const [who, options] of AGENTS) {
      const refused = await answer(form.itemId, options)
      expect(refused.ok, who).toBe(false)
      expect(JSON.stringify(refused), who).toMatch(/MCP server's form needs a person/)
      expect(JSON.stringify(await answer(own.itemId, options)), who).toMatch(
        /Only a person using Orca desktop or mobile/
      )
    }
  })

  it('lets the window and a phone answer the form', async () => {
    const { form } = await raiseBoth()
    for (const [who, options] of PERSONS) {
      expect(JSON.stringify(await answer(form.itemId, options)), who).not.toMatch(/needs a person/)
    }
  })

  it("marks Claude's and Codex's server forms where they build the card", () => {
    const request: ElicitationRequest = {
      serverName: 'deploys',
      message: 'A deploy server asks before it ships.',
      mode: 'form',
      requestedSchema: SCHEMA
    }
    expect(claudeElicitationForm(request)?.body).toMatchObject({
      kind: 'question',
      personOnly: true
    })
    expect(
      codexMcpFormPresentation({
        threadId: 'thread-1',
        turnId: 'turn-1',
        serverName: 'deploys',
        mode: 'form',
        message: request.message,
        requestedSchema: SCHEMA
      })?.body
    ).toMatchObject({ kind: 'question', personOnly: true })
  })

  it("marks a ZCode chat's server form, and not its agent's own question", () => {
    const card = (interaction?: string) =>
      zcodeInteractionPresentation(
        'interaction/requestUserInput',
        {
          requestId: 'r1',
          schema: { interaction, serverName: 'deploys' },
          questions: [{ question: 'Deploy the release to the staging site?' }]
        },
        'sess-1'
      )?.body
    expect(card('mcp_elicitation')).toMatchObject({ kind: 'question', personOnly: true })
    expect(card()).toMatchObject({ kind: 'question' })
    expect(card()).not.toHaveProperty('personOnly')
  })
})
