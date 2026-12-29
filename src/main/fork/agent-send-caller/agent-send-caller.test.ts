// BAD-1390 (FORK.md "An agent's orca agent send is not the person's"): `agent.send` through the
// real RPC dispatcher, the real send (sendToAgentConversation, sendAgentTurn), a real chat host and
// journal, the real Pause all switch in a temporary data folder and the real agent guard engine.
// An agent's send carries its sender and is refused while paused; a person's goes as upstream.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => paths.userData !== ''
}))

import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentSendResult } from '../../../shared/agent-conversations/agent-conversation-contracts'
import { forkAgentSendCallerParams } from '../../../shared/fork/agent-send-caller'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcResponse } from '../../runtime/rpc/core'
import { AGENT_CONVERSATION_METHODS } from '../../runtime/rpc/methods/agent-conversations/agent-conversation-methods'
import { readChatJournalTail } from '../chat-journal-tail'
import { newestUserMessageSource } from '../agent-guards/agent-guards-chat-calls'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import { loopPausedChat } from './agent-guard-loop-pause.test-fixture'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { HOST_TEST_LOCATION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

const CHAT = testOrcaSessionId('7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d')
const ADDRESS = `orca_session_id:${CHAT}`
const AGENT_SHELL = { CLAUDECODE: '1', ORCA_TERMINAL_HANDLE: 'term_peer_agent' }
const BOT_HOME = 'bot-home-harbor'
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  resetForkPauseAllCacheForTests()
  if (paths.userData) {
    rmSync(paths.userData, { recursive: true, force: true })
    paths.userData = ''
  }
  vi.restoreAllMocks()
})

/** A bot whose home is the folder workspace the chat runs in: the chat is its own chat. */
function homeBot(paused: boolean): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pause read uses only the bot's name, home and pause.
  return { id: 'bot-harbor', name: 'Harbor', folderWorkspaceId: BOT_HOME, paused } as Bot
}

async function start(options: { bot?: Bot } = {}) {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-agent-send-caller-'))
  resetForkPauseAllCacheForTests()
  const current = await createQueuedMessageTestRig({
    sessionId: CHAT,
    ...(options.bot
      ? { location: { ...HOST_TEST_LOCATION, workspaceId: folderWorkspaceKey(BOT_HOME) } }
      : {})
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(paths.userData, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue(
    options.bot ? [options.bot] : []
  )
  vi.spyOn(state.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined
  )
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  let rpc = 0
  /** `orca agent send` from a shell with this environment, as the CLI handler builds its params. */
  const send = (env: Record<string, string>, text: string): Promise<RpcResponse> =>
    dispatcher.dispatch({
      id: `rpc-${++rpc}`,
      authToken: 'test-token',
      method: 'agent.send',
      params: { id: ADDRESS, text, ...forkAgentSendCallerParams(env, false) },
      orchestrationRequestId: crypto.randomUUID()
    })
  const hostSend = vi.spyOn(current.host, 'send')
  const tail = async () => (await readChatJournalTail(current.host, CHAT)).items
  return { ...state, rig: current, send, hostSend, tail }
}

function accepted(response: RpcResponse): void {
  if (!response.ok) {
    throw new Error(`${response.error.code}: ${response.error.message}`)
  }
  expect((response.result as AgentSendResult).status).toBe('accepted')
}

function sentText(hostSend: ReturnType<typeof vi.spyOn>): {
  text: string
  from: unknown
  personsMessage: unknown
} {
  const params = hostSend.mock.calls.at(-1)?.[1] as {
    body: { blocks: { text: string }[]; from?: unknown }
    personsMessage?: unknown
  }
  const body = params.body
  return { text: body.blocks[0]!.text, from: body.from, personsMessage: params.personsMessage }
}

it("sends an agent's message with its sender, not as the person's", async () => {
  const { send, hostSend, tail } = await start()
  accepted(await send(AGENT_SHELL, 'please look at the build'))

  const sent = sentText(hostSend)
  expect(sent.personsMessage).toBeUndefined()
  expect(sent.from).toMatchObject({
    kind: 'agent',
    senders: [{ party: { address: 'term_peer_agent', terminalHandle: 'term_peer_agent' } }],
    orchestration: null
  })
  // The receiving agent reads who wrote it; the provider never sees `from`.
  expect(sent.text).toBe(
    '[Sent by another agent (term_peer_agent) with orca agent send. Your user did not write this message.]\n\nplease look at the build'
  )
  await vi.waitFor(async () => expect(newestUserMessageSource(await tail())).toBe('agent'))
})

it("keeps a person's send from a plain terminal as upstream: the person's, as typed", async () => {
  const { send, hostSend, tail } = await start()
  accepted(await send({ ORCA_TERMINAL_HANDLE: 'term_person' }, 'carry on'))

  expect(sentText(hostSend)).toEqual({ text: 'carry on', from: undefined, personsMessage: true })
  await vi.waitFor(async () => expect(newestUserMessageSource(await tail())).toBe('person'))
})

it('reads a send from a terminal that hosts an agent as the agent, with no marker', async () => {
  const { send, hostSend, runtime } = await start()
  vi.spyOn(runtime.parts.agents, 'getTerminalAgentStatus').mockResolvedValue({
    isRunningAgent: true
  } as Awaited<ReturnType<typeof runtime.parts.agents.getTerminalAgentStatus>>)
  accepted(await send({ ORCA_TERMINAL_HANDLE: 'term_agent_pane' }, 'hello'))

  expect(sentText(hostSend)).toMatchObject({ personsMessage: undefined, from: { kind: 'agent' } })
})

it("refuses an agent's send while Pause all is on and sends nothing; a person's still goes", async () => {
  const { send, hostSend } = await start()
  await writeForkPauseAll(true, { by: 'test' })

  const refused = await send(AGENT_SHELL, 'start working')
  expect(refused).toMatchObject({ ok: false, error: { code: 'agent_unavailable' } })
  expect(refused.ok ? '' : refused.error.message).toContain('Pause all is on')
  expect(hostSend).not.toHaveBeenCalled()

  accepted(await send({}, 'from the owner'))
  expect(sentText(hostSend)).toMatchObject({ personsMessage: true, from: undefined })

  await writeForkPauseAll(false, { by: 'test' })
  accepted(await send(AGENT_SHELL, 'start working'))
})

it("leaves a chat the loop guard paused paused, and stops the turn, for an agent's send", async () => {
  const { send, rig: current } = await start()
  const { engine, ports, turnStarts } = await loopPausedChat(current, CHAT)

  accepted(await send(AGENT_SHELL, 'keep going'))
  await turnStarts('agent')

  expect(engine.isPaused(CHAT)).toBe(true)
  expect(ports.stopChat).toHaveBeenCalledWith(CHAT)
})

it("lifts the loop guard's pause for a person's send, as before", async () => {
  const { send, rig: current } = await start()
  const { engine, ports, turnStarts } = await loopPausedChat(current, CHAT)

  accepted(await send({}, 'go on'))
  await turnStarts('person')

  expect(engine.isPaused(CHAT)).toBe(false)
  expect(ports.stopChat).not.toHaveBeenCalled()
})

// BAD-1439: one bot's own pause, beside Pause all. The chat is the bot's own chat (its home's).
it("refuses an agent's send into a paused bot's own chat, naming the pause; a person's still goes", async () => {
  const { send, hostSend } = await start({ bot: homeBot(true) })

  const refused = await send(AGENT_SHELL, 'pick up the next item')
  expect(refused).toMatchObject({ ok: false, error: { code: 'agent_unavailable' } })
  const message = refused.ok ? '' : refused.error.message
  expect(message).toContain('Bot Harbor is paused')
  // BAD-1479: a step the person takes, not a command the agent could run.
  expect(message).toContain('Resume bot on its row in Orca')
  expect(message).not.toContain('orca bot set')
  expect(hostSend).not.toHaveBeenCalled()

  // The person paused the bot; their own send is their act, as with Pause all.
  accepted(await send({}, 'one thing before you rest'))
  expect(sentText(hostSend)).toMatchObject({ personsMessage: true, from: undefined })
})

it("lets an agent's send into a running bot's own chat through, as the agent's", async () => {
  const { send, hostSend } = await start({ bot: homeBot(false) })
  accepted(await send(AGENT_SHELL, 'pick up the next item'))
  expect(sentText(hostSend)).toMatchObject({ personsMessage: undefined, from: { kind: 'agent' } })
})
