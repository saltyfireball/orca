// BAD-1132, BAD-2107, BAD-2115, BAD-2116: two bots' chats live on one real agent-session host, and what
// the orca CLI in one of them sends, for the tests of who a caller is.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { OrchestrationRequestEvidence } from '../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { forkCallerSpawnTokenOf } from '../../../shared/fork/caller-spawn-token'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { seedBot } from '../../automations/bot-automation.test-fixture'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { sealStructuredSessionChild } from '../../runtime/agent-session/environment/structured-session-child-env'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { BOT_RPC_METHODS } from '../../runtime/rpc/methods/bot-rpc-methods'
import { CONNECTOR_METHODS } from '../../runtime/rpc/methods/connectors/connector'
import { FORK_DEPUTY_METHODS } from '../../runtime/rpc/methods/fork/fork-deputy'
import { FORK_AGENT_RESTART_METHODS } from '../../runtime/rpc/methods/fork/fork-agent-restart'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS } from '../../runtime/rpc/methods/structured-sessions/identity/structured-agent-session-tool-caller'
import { setForkCallerProcessRead } from '../pairing-person/caller-process-tree'
import { setForkPaneProcessTable } from '../pairing-person/pane-process-snapshot'
import { setForkPairingPersonConfirm } from '../pairing-person/pairing-person-gate'
import { forkDropPaneMarksInMemory } from '../pairing-person/terminal-agent-typed'
import { resetForkPauseAllCacheForTests } from '../pause-all/pause-all-state'
import { forkRestartGivenSpawnTokens } from './given-spawn-tokens'
import { OPEN_PANE, TYPE_LINE } from './session-caller-panes.test-fixture'
import { FINCH, post, WREN } from './session-caller-writes.test-fixture'

export const METHODS = [
  OPEN_PANE,
  ...TYPE_LINE,
  ...BOT_RPC_METHODS.filter(({ name }) => name.startsWith('bots.')),
  ...FORK_AGENT_RESTART_METHODS,
  ...CONNECTOR_METHODS,
  ...AUTOMATION_METHODS,
  ...FORK_DEPUTY_METHODS,
  ...STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS
]
export const CLI = 900_001
export const SHELL = 900_002
export const AGENT: Record<string, number> = { [WREN]: 900_010, [FINCH]: 900_020 }
export const TOKEN: Record<string, string> = { [WREN]: 'spawn-wren', [FINCH]: 'spawn-finch' }
export const OTHER_CHAT = 'session_caller_other_chat'

const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
/** What the host logged in this test. */
export const lines: string[] = []

/** Registers the set-up and tear-down of a test file whose electron mock reads `paths`. */
export function registerCallerRig(paths: { userData: string }): void {
  beforeEach(() => {
    paths.userData = mkdtempSync(join(tmpdir(), 'orca-session-caller-'))
    testState.dir = paths.userData
    resetForkPauseAllCacheForTests()
    lines.length = 0
    const note = (...words: unknown[]) => void lines.push(words.join(' '))
    vi.spyOn(console, 'log').mockImplementation(note)
    vi.spyOn(console, 'warn').mockImplementation(note)
  })

  afterEach(async () => {
    setForkCallerProcessRead(null)
    setForkPaneProcessTable(null)
    setForkPairingPersonConfirm(null)
    for (const pane of ['pane-1', 'pane-2']) {
      unregisterPty(pane)
    }
    forkDropPaneMarksInMemory()
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    rig = undefined
    h.cleanup()
    await closeTestStores()
    resetForkPauseAllCacheForTests()
    await forkRestartGivenSpawnTokens()
    rmSync(paths.userData, { recursive: true, force: true })
    paths.userData = ''
    vi.restoreAllMocks()
  })
}

type Owner = { pid: number; processStartTimeMs: number | null }

/** One host with Wren's and Finch's own chats live, each agent running as its own process. */
export async function twoBots(
  owners: Partial<Record<string, Owner>> = {},
  options: { oneHome?: boolean } = {}
) {
  const store = createStore()
  const wren = seedBot(store, { id: 'bot-wren', name: 'Wren' })
  const finch = seedBot(store, { id: 'bot-finch', name: 'Finch' })
  store.updateSettings({
    botsEnabled: true,
    forkDeputyGrant: { botId: finch.id, botName: finch.name, grantedAt: 1 }
  })
  let starting: string = WREN
  const owner = (id: string): Owner => owners[id] ?? { pid: AGENT[id]!, processStartTimeMs: null }
  const home = {
    [WREN]: folderWorkspaceKey((options.oneHome ? finch : wren).folderWorkspaceId),
    [FINCH]: folderWorkspaceKey(finch.folderWorkspaceId)
  }
  rig = await createQueuedMessageTestRig({
    sessionId: WREN,
    location: { ...HOST_TEST_LOCATION, workspaceId: home[WREN], workspaceKind: 'folder' },
    acquiredProcess: {
      get pid() {
        return owner(starting).pid
      },
      get processStartTimeMs() {
        return owner(starting).processStartTimeMs
      }
    },
    restartable: true,
    hostDeps: { mintSpawnToken: () => TOKEN[starting]! }
  })
  starting = FINCH
  const attached = await rig.host.attach(
    QUEUED_RIG_CALLER,
    hostTestAttachParams(null, {
      location: { ...HOST_TEST_LOCATION, workspaceId: home[FINCH], workspaceKind: 'folder' },
      providerHandle: { kind: 'codex', threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f61' },
      envelope: {
        sessionId: FINCH,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      }
    })
  )
  expect(attached).toMatchObject({ ok: true })
  for (const id of [WREN, FINCH]) {
    expect(rig.store.getRecord(id)?.lease).toMatchObject({
      claimStatus: 'live',
      ownerProcess: { pid: owner(id).pid, spawnToken: TOKEN[id]! }
    })
  }
  setStructuredAgentSessionHost(rig.host)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const { runtime } = h.setup(false, store as never, join(testState.dir, 'orchestration.sqlite'))
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  /** Everything that left this host or was saved, by what did it. */
  const effects: string[] = []
  const cloud = {
    cloudFeatures: () => new Set(['actions', 'actions.source', 'files.direct', 'reply.files']),
    status: () => 'ok',
    isIdle: () => false,
    repliesFilled: () => {},
    call: async (_path: string, body: { botId: string; verb: string }) => {
      effects.push(`${body.verb} as ${body.botId}`)
      return { ok: true, value: { ok: true, result: {} } }
    },
    reply: async (body: { text: string }) => {
      effects.push(`reply: ${body.text}`)
      return { ok: true, value: { status: 'posted' } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the connector methods read only these members.
  vi.spyOn(runtime.parts.bots, 'getConnectorCloud').mockReturnValue(cloud as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  vi.spyOn(runtime.parts.bots, 'getExternalConversationSeam').mockReturnValue({
    linkForSession: () => undefined,
    replyTarget: () => ({
      key: { source: 'slack', externalId: 'T1:C1:1712.1:UBOT' },
      turnId: 2,
      place: 'the thread',
      worktreeId: home[FINCH],
      bot: { kind: 'bot', botId: finch.id }
    })
  } as never)
  Object.assign(runtime.parts.bots, {
    telegramHost: {
      ownerPlace: async (botId: string) => {
        effects.push(`owner post as ${botId}`)
        return { source: 'telegram', externalId: 'telegram:42:1:dm', label: 'DM', lastUsedAt: 1 }
      },
      repliesFilled: () => {}
    }
  })
  const dispatcher = new RpcDispatcher({ runtime, methods: METHODS })
  return { runtime, store, effects, dispatcher, rig }
}

export type Two = Awaited<ReturnType<typeof twoBots>>

/** What the CLI in `chat`'s shell sends when its environment then names `named`. */
export function requestFrom(
  chat: string,
  named: string,
  method: string,
  params: Record<string, unknown>,
  extraEnv: Record<string, string | undefined> = {}
) {
  const env = {
    ...sealStructuredSessionChild({
      sessionId: chat,
      spawnToken: TOKEN[chat]!,
      env: { PATH: '/usr/bin' },
      inheritedEnvToDelete: []
    }).env,
    ORCA_AGENT_SESSION_ID: named,
    ...extraEnv
  }
  return {
    id: 'rpc-1',
    authToken: 'test-token',
    method,
    params,
    ...new OrchestrationRequestEvidence(env).envelopeFor(method, {
      remote: false,
      mutation: true,
      requestId: undefined
    }),
    callerSpawnToken: forkCallerSpawnTokenOf(env)
  }
}

/** The process table: each entry is a process and its parent. */
export function processes(
  parents: Record<number, number>,
  commands: Record<number, string> = {}
): void {
  setForkCallerProcessRead(async (pid) =>
    parents[pid] === undefined
      ? null
      : { ppid: parents[pid], command: commands[pid] ?? `program-${pid}` }
  )
}

export const under = (agent: number) =>
  processes({ [CLI]: SHELL, [SHELL]: agent, [agent]: process.pid })

export async function send(
  two: Two,
  request: ReturnType<typeof requestFrom>,
  peer: (() => Promise<number | null>) | undefined = async () => CLI
) {
  const reply = await two.dispatcher.dispatch(request, {
    caller: { kind: 'local-cli' },
    forkSocketCallerPid: CLI,
    forkCallerSpawnToken: request.callerSpawnToken ?? null,
    ...(peer ? { forkSocketPeerPid: peer } : {})
  })
  return reply.ok ? { ok: true } : { ok: false, code: reply.error.code, why: reply.error.message }
}

export const effectsOf = (two: Two) => [
  ...two.effects,
  ...two.store.listAutomations().map(({ name }) => `automation ${name}`)
]

/** The environment of a process in a terminal: it has no spawn token, and here it names a chat. */
export const IN_TERMINAL = { ORCA_AGENT_SESSION_SPAWN_TOKEN: undefined }
export const PANE = 900_040
export const TERMINAL_AGENT = 900_041
export const SECOND_PANE = 900_042
/** The CLI in the shell of pane-1. */
export const inPane = () => processes({ [CLI]: PANE, [PANE]: process.pid })
/** The CLI run by the claude in pane-1, a terminal worker's place. */
export const underTerminalAgent = () =>
  processes(
    { [CLI]: SHELL, [SHELL]: TERMINAL_AGENT, [TERMINAL_AGENT]: PANE, [PANE]: process.pid },
    { [TERMINAL_AGENT]: 'claude --dangerously-skip-permissions' }
  )
export const personsPane = () =>
  registerPty({ ptyId: 'pane-1', worktreeId: null, sessionId: null, paneKey: null, pid: PANE })
export const naming = (chat: string, method: string, params: Record<string, unknown>) =>
  requestFrom(chat, chat, method, params, IN_TERMINAL)
/** The process that calls now opens pane-1. */
export const openPane = (
  two: Two,
  env: Parameters<typeof requestFrom>[4] = {},
  pane = 'pane-1',
  pid = PANE
) => send(two, requestFrom(WREN, WREN, OPEN_PANE.name, { pane, pid }, env))
export const actAs = (chat: string) => ['connector.act', { sessionId: chat, ...post }] as const
