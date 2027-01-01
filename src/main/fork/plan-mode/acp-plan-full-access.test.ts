// BAD-2366: an agent whose requests Orca answers under Full access (OpenCode, Kilo, MiMo, an older
// Copilot) still asks the person in Plan. Real host, adapter and protocol over a scripted agent that
// moves its own mode only as the chat's picks reach it.
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { FakeAcpChild } from '../../acp/process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../../acp/process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from '../../acp/session/acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../../acp/session/acp-structured-session-adapter'

const NATIVE = 'native-session'
const ALLOWED = { outcome: { outcome: 'selected', optionId: 'once' } }
const COPILOT_MODES = 'https://agentclientprotocol.com/protocol/session-modes'
let cleanup = async () => {}

afterEach(async () => {
  await cleanup()
  cleanup = async () => {}
})

async function openFullAccessChat(name: string, modes: string[], version: string) {
  const spec = acpLaunchSpecFor(name)!
  const agent = new AcpScriptedAgent()
  let host: StructuredAgentSessionHost | undefined
  let mode = modes[0]!
  const configOptions = () => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: mode,
      options: modes.map((value) => ({ value, name: value }))
    }
  ]
  agent.on('initialize', (request) =>
    agent.reply(request, {
      protocolVersion: 1,
      agentCapabilities: {},
      agentInfo: { name, version }
    })
  )
  agent.on('session/new', (request) =>
    agent.reply(request, { sessionId: NATIVE, configOptions: configOptions() })
  )
  agent.on('session/set_config_option', (request) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client's own frame.
    mode = (request.params as { value: string }).value
    agent.reply(request, { configOptions: configOptions() })
  })
  const launch = async () => ({
    spec,
    command: spec.command,
    prefixArgs: [],
    args: [],
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: true,
    resume: null
  })
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: launch,
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 1,
    connect: (input, options) => new FakeAcpChild(input, options, agent),
    onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: spec.agent,
      agent: spec.agent,
      providerHandle: undefined,
      accountHome:
        name === 'opencode'
          ? { kind: 'opencode', locator: { kind: 'unmanaged' } }
          : {
              variable: name === 'copilot' ? 'COPILOT_HOME' : 'XDG_DATA_HOME',
              path: join(tmpdir(), 'agent-account')
            },
      options: { permissionMode: 'full-access' }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  cleanup = async () => {
    await router.closeAll()
    await rig.dispose()
    agent.close()
  }
  const openCard = async () => {
    const page = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    return (page.ok ? page.page.items : []).find(
      ({ body }) => body.kind === 'approval' && body.resolution.state === 'pending'
    )
  }
  const decline = async (card: { itemId: string; revision: number }) => {
    const answer = { itemId: card.itemId, expectedRevision: card.revision, optionId: 'no' }
    return rig.host.mutations.respondToPrompt(QUEUED_RIG_CALLER, {
      ...answer,
      kind: 'approval',
      envelope: rig.envelope(answer, 'agentSession.respondTo:approval', hostTestOperationId())
    })
  }
  let turns = 0
  /** One turn in `interactionMode`, in which the agent asks to edit: who answered. */
  const editIn = async (interactionMode: 'default' | 'plan') => {
    const prompts = () => agent.frames.filter(({ method }) => method === 'session/prompt')
    const sent = rig.send('Go on.', undefined, { carried: { interactionMode } })
    expect(await sent.result).toMatchObject({ ok: true })
    turns += 1
    await vi.waitFor(() => expect(prompts()).toHaveLength(turns))
    let answer: unknown
    void agent
      .request(`ask-${turns}`, 'session/request_permission', {
        sessionId: NATIVE,
        toolCall: { toolCallId: `edit-${turns}`, title: 'Edit a.txt', kind: 'edit' },
        options: [
          { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'no', kind: 'reject_once', name: 'Reject' }
        ]
      })
      .then((reply) => (answer = reply.result))
    await eventually(async () =>
      expect(answer !== undefined || (await openCard()) !== undefined).toBe(true)
    )
    const card = await openCard()
    const allowedAlone = answer !== undefined
    if (card) {
      expect(await decline(card)).toMatchObject({ ok: true })
      await eventually(() =>
        expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } })
      )
    } else {
      expect(answer).toEqual(ALLOWED)
    }
    agent.reply(prompts().at(-1)!, { stopReason: 'end_turn' })
    await eventually(async () => {
      await rig.host.flushStreamedEvents(HOST_TEST_SESSION)
      expect((await rig.host.currentWork(HOST_TEST_SESSION))?.working()).toBe(false)
    })
    return { asked: card !== undefined, allowedAlone }
  }
  return { editIn, mode: () => mode }
}

it.each([
  ['opencode', ['build', 'plan'], '1.4.0'],
  ['kilo', ['code', 'plan'], '1.4.0'],
  ['mimo-code', ['build', 'plan'], '1.4.0'],
  ['copilot', [`${COPILOT_MODES}#agent`, `${COPILOT_MODES}#plan`], '1.0.110']
])('%s under Full access asks the person in Plan only', async (name, modes, version) => {
  const chat = await openFullAccessChat(name, modes, version)
  expect(await chat.editIn('default')).toEqual({ asked: false, allowedAlone: true })
  expect(await chat.editIn('plan')).toEqual({ asked: true, allowedAlone: false })
  expect(chat.mode()).toBe(modes[1])
  expect(await chat.editIn('default')).toEqual({ asked: false, allowedAlone: true })
})
