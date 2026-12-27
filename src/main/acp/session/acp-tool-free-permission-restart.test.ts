// BAD-1316: a chat whose launched permission mode never matches the one the host reads for it
// (the 1.4.282 tool-free run: launched asking, read as its saved full access) restarted its agent
// every second until the provider handle chain was full, then was stopped as "never finished
// starting". A restart for a mode is now made once. Real host, adapter and scripted ACP agent; no
// part of the restart decision is faked.
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentSessionProviderHandleKey } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const disposals: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openMismatchedChat() {
  const spec = acpLaunchSpecFor('omp')!
  const agents: AcpScriptedAgent[] = []
  // Every launch asks (tool-free); the host reads the chat's saved full access: the old mismatch.
  const launch = async () => ({
    spec,
    command: spec.command,
    prefixArgs: [],
    args: [],
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: true,
    // The launch after the first resumes the conversation the first created.
    resume:
      agents.length === 0
        ? null
        : {
            sessionId: 'native-session',
            key: agentSessionProviderHandleKey({
              transport: 'acp',
              agent: 'omp',
              nativeId: 'native-session'
            }),
            mayBeUnsaved: async () => false,
            lossKeys: []
          },
    toolFree: { cwd: tmpdir() }
  })
  let host:
    | {
        mutations: { settleLateDispatch: (s: never) => void }
        handleAdapterEvent: (e: never) => void
      }
    | undefined
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: launch,
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 1,
    connect: (input, options) => {
      const agent = new AcpScriptedAgent()
      agent.on('initialize', (request) =>
        agent.reply(request, { protocolVersion: 1, agentCapabilities: { loadSession: true } })
      )
      agent.on('session/new', (request) => agent.reply(request, { sessionId: 'native-session' }))
      agent.on('session/load', (request) => agent.reply(request, {}))
      agent.on('session/prompt', (request) => agent.reply(request, { stopReason: 'end_turn' }))
      agents.push(agent)
      return new FakeAcpChild(input, options, agent)
    },
    onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement as never),
    onEvent: (event) => host?.handleAdapterEvent(event as never)
  })
  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'omp',
      agent: 'omp',
      providerHandle: undefined,
      accountHome: {
        variable: 'PI_CODING_AGENT_DIR',
        path: join(tmpdir(), 'agent-account')
      },
      options: { permissionMode: 'full-access' }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    for (const agent of agents) {
      agent.close()
    }
  })
  return { rig, agents }
}

describe('a chat whose launched permission mode never matches the one read for it', () => {
  it('stops restarting its agent for a mode a launch cannot change, and delivers the message', async () => {
    const { rig, agents } = await openMismatchedChat()
    const send = rig.send('Tidy up.')
    expect(await send.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await rig.submission(send.id)).toMatchObject({
        dispatchState: 'accepted'
      })
    })
    // One restart from the retirement check and one from the send's own; the old code made 257.
    expect(agents.length).toBeLessThanOrEqual(3)
  })
})
