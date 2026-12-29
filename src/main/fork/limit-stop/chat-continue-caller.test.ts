// BAD-1439 (FORK.md "An agent's orca agent send is not the person's"): `fork.chat.continue` and
// `fork.limits.resumeNow` through the real RPC dispatcher, a real chat host and journal with a chat
// stopped at its usage limit, the real Pause all switch in a temporary data folder and the real agent
// guard engine. Run by an agent, the Continue carries its sender, a loop-paused chat stays paused,
// Pause all and a paused bot refuse it, and --account and --model need a person; a person's call is
// unchanged.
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

import type { Bot } from '../../../shared/bot-types'
import { forkAgentSendCallerParams } from '../../../shared/fork/agent-send-caller'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_LOCATION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcResponse } from '../../runtime/rpc/core'
import { FORK_CHAT_CONTINUE_METHODS } from '../../runtime/rpc/methods/fork/fork-chat-continue'
import { FORK_LIMIT_RESUME_METHODS } from '../../runtime/rpc/methods/fork/fork-limit-resume'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import type { ForkChatContinueResult } from '../../../shared/fork/limit-stop'
import { loopPausedChat } from '../agent-send-caller/agent-guard-loop-pause.test-fixture'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import { fableLimitedTurn } from './limit-stop-rig.test-fixture'

const CHAT = '4b8e1d70-2c5a-4f93-9e16-7d0a3b5c8e21'
const ADDRESS = `orca_session_id:${CHAT}`
const AGENT_SHELL = { CLAUDECODE: '1', ORCA_TERMINAL_HANDLE: 'term_peer_agent' }
const PERSON_SHELL = { ORCA_TERMINAL_HANDLE: 'term_person' }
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

async function start(options: { pausedBot?: true } = {}) {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-chat-continue-caller-'))
  resetForkPauseAllCacheForTests()
  const current = await createQueuedMessageTestRig({
    sessionId: CHAT,
    restartable: true,
    ...(options.pausedBot
      ? { location: { ...HOST_TEST_LOCATION, workspaceId: folderWorkspaceKey(BOT_HOME) } }
      : {})
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(CHAT, true)
  await fableLimitedTurn(current, CHAT)
  const state = h.setup(false, null, join(paths.userData, 'orchestration.sqlite'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pause read uses only the bot's name, home and pause.
  const bot = { id: 'bot-harbor', name: 'Harbor', folderWorkspaceId: BOT_HOME, paused: true } as Bot
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue(options.pausedBot ? [bot] : [])
  vi.spyOn(state.runtime.parts.host, 'openAgentSessionRecordStore').mockResolvedValue(
    current.store as never
  )
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: [...FORK_CHAT_CONTINUE_METHODS, ...FORK_LIMIT_RESUME_METHODS]
  })
  let rpc = 0
  const call = (method: string, params: Record<string, unknown>): Promise<RpcResponse> =>
    dispatcher.dispatch({ id: `rpc-${++rpc}`, authToken: 'test-token', method, params })
  /** `orca chat continue` from a shell with this environment, as the CLI handler builds its params. */
  const continueFrom = async (
    env: Record<string, string>,
    extra: { accountId?: string | null; model?: string } = {}
  ): Promise<ForkChatContinueResult> => {
    const response = await call('fork.chat.continue', {
      id: ADDRESS,
      ...extra,
      ...forkAgentSendCallerParams(env, false)
    })
    if (!response.ok) {
      throw new Error(`${response.error.code}: ${response.error.message}`)
    }
    return response.result as ForkChatContinueResult
  }
  const resumeNowFrom = (env: Record<string, string>): Promise<RpcResponse> =>
    call('fork.limits.resumeNow', { id: CHAT, ...forkAgentSendCallerParams(env, false) })
  const hostSend = vi.spyOn(current.host, 'send')
  return { rig: current, continueFrom, resumeNowFrom, hostSend }
}

function sent(hostSend: ReturnType<typeof vi.spyOn>) {
  const params = hostSend.mock.calls.at(-1)?.[1] as {
    body: { blocks: { text: string }[]; from?: unknown }
    userSend?: unknown
    usageLimitContinuationOfTurnItemId?: unknown
  }
  return {
    text: params.body.blocks[0]!.text,
    from: params.body.from,
    userSend: params.userSend,
    continuation: params.usageLimitContinuationOfTurnItemId
  }
}

it("continues for an agent with its sender, not as the person's", async () => {
  const { continueFrom, hostSend } = await start()
  expect(await continueFrom(AGENT_SHELL)).toMatchObject({ continued: true, sessionId: CHAT })

  const continued = sent(hostSend)
  expect(continued.userSend).toBeUndefined()
  expect(continued.continuation).toEqual(expect.any(String))
  expect(continued.from).toMatchObject({
    kind: 'agent',
    senders: [{ party: { address: 'term_peer_agent' } }]
  })
  expect(continued.text).toBe(
    `[Sent by another agent (term_peer_agent) with orca chat continue. Your user did not write this message.]\n\n${NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE}`
  )
})

it("keeps a person's continue as the Continue button's: the person's, as typed", async () => {
  const { continueFrom, hostSend } = await start()
  expect(await continueFrom(PERSON_SHELL)).toMatchObject({ continued: true })
  expect(sent(hostSend)).toMatchObject({
    text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
    from: undefined,
    userSend: true
  })
})

it("leaves a chat the loop guard paused paused, and stops the turn, for an agent's continue", async () => {
  const { continueFrom, rig: current } = await start()
  const { engine, ports, turnStarts } = await loopPausedChat(current, CHAT)

  expect(await continueFrom(AGENT_SHELL)).toMatchObject({ continued: true })
  await turnStarts('agent')

  expect(engine.isPaused(CHAT)).toBe(true)
  expect(ports.stopChat).toHaveBeenCalledWith(CHAT)
})

it("lifts the loop guard's pause for a person's continue, as before", async () => {
  const { continueFrom, rig: current } = await start()
  const { engine, turnStarts } = await loopPausedChat(current, CHAT)

  expect(await continueFrom(PERSON_SHELL)).toMatchObject({ continued: true })
  await turnStarts('person')

  expect(engine.isPaused(CHAT)).toBe(false)
})

it("refuses an agent's continue while Pause all is on and sends nothing; a person's still goes", async () => {
  const { continueFrom, hostSend } = await start()
  await writeForkPauseAll(true, { by: 'test' })

  const refused = await continueFrom(AGENT_SHELL)
  expect(refused).toMatchObject({ continued: false, reason: 'paused' })
  expect(refused.continued ? '' : refused.detail).toContain('Pause all is on')
  expect(refused.continued ? '' : refused.detail).toContain('orca chat continue')
  expect(hostSend).not.toHaveBeenCalled()

  expect(await continueFrom(PERSON_SHELL)).toMatchObject({ continued: true })
})

it("refuses an agent's --account and --model before anything moves; a person's goes on to them", async () => {
  const { continueFrom, hostSend } = await start()

  for (const extra of [{ accountId: 'acct-2' }, { accountId: null }, { model: 'opus' }]) {
    const refused = await continueFrom(AGENT_SHELL, extra)
    expect(refused).toMatchObject({ continued: false, reason: 'needs-person' })
    expect(refused.continued ? '' : refused.detail).toContain('takes a person')
  }
  expect(hostSend).not.toHaveBeenCalled()

  // A person's --model reaches the model switch (this rig's chat refuses the unknown model there).
  const person = await continueFrom(PERSON_SHELL, { model: 'no-such-model' })
  expect(person).not.toMatchObject({ reason: 'needs-person' })
})

it("refuses an agent's continue of a paused bot's own chat, naming the pause; a person's goes", async () => {
  const { continueFrom, hostSend } = await start({ pausedBot: true })

  const refused = await continueFrom(AGENT_SHELL)
  expect(refused).toMatchObject({ continued: false, sessionId: CHAT, reason: 'paused' })
  expect(refused.continued ? '' : refused.detail).toContain('Bot Harbor is paused')
  expect(hostSend).not.toHaveBeenCalled()

  expect(await continueFrom(PERSON_SHELL)).toMatchObject({ continued: true })
})

it("refuses an agent's limits resume-now while Pause all is on", async () => {
  const { resumeNowFrom } = await start()
  await writeForkPauseAll(true, { by: 'test' })

  const refused = await resumeNowFrom(AGENT_SHELL)
  expect(refused.ok).toBe(false)
  expect(refused.ok ? '' : refused.error.message).toContain(
    'Pause all is on, and an agent (its shell has CLAUDECODE set) ran `orca limits resume-now`'
  )
})
