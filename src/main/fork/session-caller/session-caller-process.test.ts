// BAD-1132 (FORK.md "A chat is named only from its own process"): bot Wren's process that sets
// ORCA_AGENT_SESSION_ID to bot Finch's chat is refused, and every honest caller still goes. Through
// the real seal of a chat's environment, the CLI's own evidence, the real dispatcher, real handlers
// and a real agent-session host that holds both chats; processes come from a table, and in the last
// block from real processes over the real runtime socket.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => paths.userData, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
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

import { OrchestrationRequestEvidence } from '../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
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
import { SharedToolProcessSession } from '../../runtime/agent-session/environment/shared-tool-process-callers'
import { sealStructuredSessionChild } from '../../runtime/agent-session/environment/structured-session-child-env'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { CONNECTOR_METHODS } from '../../runtime/rpc/methods/connectors/connector'
import { FORK_DEPUTY_METHODS } from '../../runtime/rpc/methods/fork/fork-deputy'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS } from '../../runtime/rpc/methods/structured-sessions/identity/structured-agent-session-tool-caller'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { setForkCallerProcessRead } from '../pairing-person/caller-process-tree'
import { standInCliEnv } from '../pairing-person/socket-cli-stand-in.test-fixture'
import { resetForkPauseAllCacheForTests } from '../pause-all/pause-all-state'

const WREN = testOrcaSessionId('8b3c4d5e-6f70-4b8c-9dae-1f2a3b4c5d6e')
const FINCH = testOrcaSessionId('7e3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')
const METHODS = [
  ...CONNECTOR_METHODS,
  ...AUTOMATION_METHODS,
  ...FORK_DEPUTY_METHODS,
  ...STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS
]
const CLI = 900_001
const SHELL = 900_002
const AGENT: Record<string, number> = { [WREN]: 900_010, [FINCH]: 900_020 }
const TOKEN: Record<string, string> = { [WREN]: 'spawn-wren', [FINCH]: 'spawn-finch' }
const OTHER_CHAT = 'session_caller_other_chat'

const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let lines: string[] = []

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-session-caller-'))
  testState.dir = paths.userData
  resetForkPauseAllCacheForTests()
  lines = []
  const note = (...words: unknown[]) => void lines.push(words.join(' '))
  vi.spyOn(console, 'log').mockImplementation(note)
  vi.spyOn(console, 'warn').mockImplementation(note)
})

afterEach(async () => {
  setForkCallerProcessRead(null)
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  await closeTestStores()
  resetForkPauseAllCacheForTests()
  rmSync(paths.userData, { recursive: true, force: true })
  paths.userData = ''
  vi.restoreAllMocks()
})

type Owner = { pid: number; processStartTimeMs: number | null }

/** One host with Wren's and Finch's own chats live, each agent running as its own process. */
async function twoBots(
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
  const { runtime } = h.setup(false, store as never, join(paths.userData, 'orchestration.sqlite'))
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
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
  vi.spyOn(runtime, 'getConnectorCloud').mockReturnValue(cloud as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  vi.spyOn(runtime, 'getExternalConversationSeam').mockReturnValue({
    replyTarget: () => ({
      key: { source: 'slack', externalId: 'T1:C1:1712.1:UBOT' },
      turnId: 2,
      place: 'the thread',
      worktreeId: home[FINCH],
      bot: { kind: 'bot', botId: finch.id }
    })
  } as never)
  Object.assign(runtime, {
    telegramHost: {
      ownerPlace: async (botId: string) => {
        effects.push(`owner post as ${botId}`)
        return { source: 'telegram', externalId: 'telegram:42:1:dm', label: 'DM', lastUsedAt: 1 }
      },
      repliesFilled: () => {}
    }
  })
  return { runtime, store, effects, dispatcher: new RpcDispatcher({ runtime, methods: METHODS }) }
}

type Two = Awaited<ReturnType<typeof twoBots>>

/** What the CLI in `chat`'s shell sends when its environment then names `named`. */
function requestFrom(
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
function processes(parents: Record<number, number>): void {
  setForkCallerProcessRead(async (pid) =>
    parents[pid] === undefined ? null : { ppid: parents[pid], command: `program-${pid}` }
  )
}

const under = (agent: number) => processes({ [CLI]: SHELL, [SHELL]: agent, [agent]: process.pid })

async function send(
  two: Two,
  request: ReturnType<typeof requestFrom>,
  peer: (() => Promise<number | null>) | undefined = async () => CLI
) {
  const reply = await two.dispatcher.dispatch(request, {
    caller: { kind: 'local-cli' },
    forkSocketCallerPid: CLI,
    ...(peer ? { forkSocketPeerPid: peer } : {})
  })
  return reply.ok ? { ok: true } : { ok: false, code: reply.error.code, why: reply.error.message }
}

const post = {
  source: 'slack',
  verb: 'post',
  ref: 'slack:T1:C1',
  args: { text: 'Hi.', postId: 'p1' }
}

/** Each write as Finch, and what it does when it is taken. */
const WRITES = {
  'connector.act': { params: { sessionId: FINCH, ...post }, effect: 'post as bot-finch' },
  'connector.reply': {
    params: { sessionId: FINCH, replyId: 'r1', text: 'Done.' },
    effect: 'reply: Done.'
  },
  'connector.postOwner': {
    params: { callerSessionId: FINCH, postId: 'p2', text: 'Done.' },
    effect: 'owner post as bot-finch'
  },
  'automation.create': {
    params: {
      name: 'Garden',
      prompt: 'Water the plants.',
      agentId: 'codex',
      bot: { botId: 'bot-finch', runsIn: 'new', resultsTo: 'chat' },
      workspaceMode: 'existing',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1
    },
    effect: 'automation Garden'
  },
  // The owner's deputy is Finch: the grant is what the caller would borrow.
  'fork.deputy.act': {
    params: {
      action: 'automation.create',
      params: {
        name: 'Orchard',
        prompt: 'Water the trees.',
        agentId: 'codex',
        bot: { botId: 'bot-wren', runsIn: 'new', resultsTo: 'chat' },
        workspaceMode: 'existing',
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        dtstart: 1
      }
    },
    effect: 'automation Orchard'
  }
} as const
const effectsOf = (two: Two) => [
  ...two.effects,
  ...two.store.listAutomations().map(({ name }) => `automation ${name}`)
]

describe.each(Object.entries(WRITES))('%s', (method, { params, effect }) => {
  it("goes from the chat's own process", async () => {
    const two = await twoBots()
    under(AGENT[FINCH])
    expect(await send(two, requestFrom(FINCH, FINCH, method, params))).toEqual({ ok: true })
    expect(effectsOf(two)).toEqual([effect])
    expect(lines.filter((line) => line.includes('[session-caller]'))).toEqual([])
  })

  it("is refused from another chat's process that names it, and does nothing", async () => {
    const two = await twoBots()
    under(AGENT[WREN])
    expect(await send(two, requestFrom(WREN, FINCH, method, params))).toMatchObject({
      ok: false,
      code: OTHER_CHAT,
      why: expect.stringContaining('an agent acts only as its own bot')
    })
    expect(effectsOf(two)).toEqual([])
  })
})

const ACT = ['connector.act', WRITES['connector.act'].params] as const
const TOOK = '[session-caller] took a caller of connector.act'

describe('callers that keep working', () => {
  it.each([
    ['still holding its token', {}],
    ['with no token', { ORCA_AGENT_SESSION_SPAWN_TOKEN: undefined }],
    ['from an earlier start of the chat', { ORCA_AGENT_SESSION_SPAWN_TOKEN: 'spawn-before' }]
  ])('a background command adopted by init, %s', async (_name, env) => {
    const two = await twoBots()
    processes({ [CLI]: SHELL, [SHELL]: 1 })
    expect(await send(two, requestFrom(FINCH, FINCH, ...ACT, env))).toEqual({ ok: true })
  })

  it('a background command of a chat that sleeps', async () => {
    const two = await twoBots()
    const { lifetime } = rig!.host.collaboratorsForTests()
    await lifetime.stopAgent(FINCH, { cause: 'evict', resting: true })
    expect(rig!.store.getRecord(FINCH)?.lease).toMatchObject({
      claimStatus: 'released',
      ownerProcess: null
    })
    processes({ [CLI]: SHELL, [SHELL]: 1 })
    expect(await send(two, requestFrom(FINCH, FINCH, ...ACT))).toEqual({ ok: true })
  })

  it('a chat adopted after a restart, whose agent runs under its broker with the old token', async () => {
    const two = await twoBots()
    const [supervisor, claude] = [900_021, 900_022]
    // The app that started the broker is gone, so init holds it.
    processes({
      [CLI]: claude,
      [claude]: supervisor,
      [supervisor]: AGENT[FINCH],
      [AGENT[FINCH]]: 1
    })
    const env = { ORCA_AGENT_SESSION_SPAWN_TOKEN: 'spawn-before-restart' }
    expect(await send(two, requestFrom(FINCH, FINCH, ...ACT, env))).toEqual({ ok: true })
  })

  it('a tool in a process that chats share, below the agent that started it', async () => {
    const two = await twoBots()
    // A process of its own: the host remembers it as Finch's from the trade on.
    const tool = 900_003
    const peer = async () => tool
    processes({ [tool]: AGENT[WREN], [AGENT[WREN]]: process.pid })
    const sealed = requestFrom(FINCH, FINCH, ...ACT)
    let toolToken = ''
    const session = SharedToolProcessSession.forLaunch(
      {
        sharedToolProcess: {
          publishSessionEnv: async ({ values }) => {
            toolToken = values.ORCA_AGENT_SESSION_TOOL_TOKEN!
            return async () => {}
          }
        }
      },
      { ORCA_AGENT_SESSION_ID: FINCH }
    )!
    await session.publishFor({ link: { handle: { nativeId: 'shared-1' } } })
    // The shared process carries the token of the chat that started it; the CLI must not send it.
    const env = {
      ORCA_AGENT_SESSION_SPAWN_TOKEN: TOKEN[WREN],
      ORCA_AGENT_SESSION_TOOL_TOKEN: toolToken
    }
    const request = requestFrom(FINCH, FINCH, ...ACT, env)
    expect(request.callerSpawnToken).toBeUndefined()
    // Before the trade nothing says the tool is Finch's; every orca command there trades first.
    expect(await send(two, sealed, peer)).toMatchObject({ code: OTHER_CHAT })
    expect(
      await send(
        two,
        { ...sealed, method: 'agentSession.toolCaller', params: { token: toolToken } },
        peer
      )
    ).toEqual({ ok: true })
    expect(await send(two, request, peer)).toEqual({ ok: true })
    session.end()
  })

  it('a chat whose Codex server also runs another chat', async () => {
    const shared = { pid: 900_030, processStartTimeMs: null }
    const two = await twoBots({ [WREN]: shared, [FINCH]: shared })
    under(shared.pid)
    expect(await send(two, requestFrom(FINCH, FINCH, ...ACT))).toEqual({ ok: true })
    const unmarked = { ORCA_AGENT_SESSION_SPAWN_TOKEN: undefined }
    expect(await send(two, requestFrom(FINCH, FINCH, ...ACT, unmarked))).toEqual({ ok: true })
    // The token each thread's commands carry still tells the two chats apart.
    expect(await send(two, requestFrom(WREN, FINCH, ...ACT))).toMatchObject({ code: OTHER_CHAT })
  })

  it('a shell in an Orca terminal', async () => {
    const two = await twoBots()
    processes({ [CLI]: SHELL, [SHELL]: process.pid })
    registerPty({ ptyId: 'pty-1132', worktreeId: null, sessionId: null, paneKey: null, pid: SHELL })
    try {
      const env = { ORCA_AGENT_SESSION_SPAWN_TOKEN: undefined }
      expect(await send(two, requestFrom(FINCH, FINCH, ...ACT, env))).toEqual({ ok: true })
      expect(lines.join('\n')).toContain('it runs in an Orca terminal')
    } finally {
      unregisterPty('pty-1132')
    }
  })

  it('a host that reads no peer (Windows), and a peer that cannot be read', async () => {
    const two = await twoBots()
    under(AGENT[FINCH])
    const request = requestFrom(FINCH, FINCH, ...ACT)
    const reply = await two.dispatcher.dispatch(request, { caller: { kind: 'local-cli' } })
    expect(reply.ok).toBe(true)
    expect(await send(two, request, async () => null)).toEqual({ ok: true })
    expect(lines.filter((line) => line.startsWith(TOOK))).toHaveLength(2)
  })

  it("a process whose parent has the process id another chat's agent used to have", async () => {
    // Recorded with a start time that no process of that id has now.
    const two = await twoBots({ [WREN]: { pid: AGENT[WREN], processStartTimeMs: 1_000 } })
    under(AGENT[WREN])
    expect(await send(two, requestFrom(FINCH, FINCH, ...ACT))).toEqual({ ok: true })
  })
})

describe('other ways to name another chat', () => {
  it('refuses a background command that still holds the token of the chat it left', async () => {
    const two = await twoBots()
    processes({ [CLI]: SHELL, [SHELL]: 1 })
    expect(await send(two, requestFrom(WREN, FINCH, ...ACT))).toMatchObject({ code: OTHER_CHAT })
    expect(two.effects).toEqual([])
  })

  it("refuses another chat's process that also copied the token of the chat it names", async () => {
    const two = await twoBots()
    under(AGENT[WREN])
    expect(await send(two, requestFrom(FINCH, FINCH, ...ACT))).toMatchObject({ code: OTHER_CHAT })
    expect(two.effects).toEqual([])
  })

  it('refuses connector.act whose params name another chat than its evidence', async () => {
    const two = await twoBots()
    under(AGENT[WREN])
    expect(await send(two, requestFrom(WREN, WREN, ...ACT))).toMatchObject({
      code: 'connector_refused',
      why: expect.stringContaining("This chat is bot Wren's, not bot Finch's")
    })
    expect(two.effects).toEqual([])
  })

  it("refuses a look-around run's connector.act that names its bot's own chat", async () => {
    const two = await twoBots({}, { oneHome: true })
    under(AGENT[WREN])
    // Another chat of the bot goes, as before; a look-around run would escape its own limits.
    expect(await send(two, requestFrom(WREN, WREN, ...ACT))).toEqual({ ok: true })
    two.effects.length = 0
    const { lookAround } = two.runtime
    const look = lookAround.botOfLook(FINCH)
    expect(look).toBeFalsy()
    vi.spyOn(lookAround, 'botOfLook').mockImplementation((id) => (id === WREN ? 'bot-finch' : look))
    expect(await send(two, requestFrom(WREN, WREN, ...ACT))).toMatchObject({
      code: 'connector_refused',
      why: expect.stringContaining('only from its own chat')
    })
    expect(two.effects).toEqual([])
  })

  // BAD-2099: the plain reply follows the look-around rule of connector.act.
  it.each([
    ['look-around', 'by session id', 'botOfLook', 'only from its own chat'],
    ['look-around', 'by pane key', 'botOfLook', 'only from its own chat'],
    // The dispatcher refuses a tidy-up run every call before the handler.
    ['tidy-up', 'by session id', 'botOfTidyUp', 'A tidy-up only replies'],
    ['tidy-up', 'by pane key', 'botOfTidyUp', 'A tidy-up only replies']
  ] as const)(
    "refuses a %s run's connector.reply that names its bot's own chat %s",
    async (_run, how, run, why) => {
      const two = await twoBots({}, { oneHome: true })
      under(AGENT[WREN])
      const words = { replyId: 'r1', text: 'Done.' }
      const params =
        how === 'by pane key'
          ? { paneKey: chatPaneKey(FINCH), ...words }
          : { sessionId: FINCH, ...words }
      const reply = requestFrom(WREN, WREN, 'connector.reply', params)
      // Another ordinary chat of the bot still replies.
      expect(await send(two, reply)).toEqual({ ok: true })
      expect(two.effects).toEqual(['reply: Done.'])
      two.effects.length = 0
      vi.spyOn(two.runtime.lookAround, run).mockImplementation((id) =>
        id === WREN ? 'bot-finch' : null
      )
      expect(await send(two, reply)).toMatchObject({
        ok: false,
        why: expect.stringContaining(why)
      })
      expect(two.effects).toEqual([])
      // The chat that owns the thread still replies while the run is on.
      under(AGENT[FINCH])
      expect(await send(two, requestFrom(FINCH, FINCH, 'connector.reply', params))).toEqual({
        ok: true
      })
      expect(two.effects).toEqual(['reply: Done.'])
    }
  )
})

/** A plain shell standing in for a chat's agent: each call runs a node stand-in CLI as its child. */
function agentShell(children: ChildProcess[]) {
  const shell = spawn(
    'bash',
    [
      '-c',
      'while read -r at; do read -r body; STAND_IN_ENDPOINT="$at" STAND_IN_REQUEST="$body" "$STAND_IN_NODE" -e "$STAND_IN_CLIENT"; echo; done'
    ],
    { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ...standInCliEnv('', {}) } }
  )
  children.push(shell)
  const replies = createInterface({ input: shell.stdout })[Symbol.asyncIterator]()
  return {
    pid: shell.pid!,
    call: async (endpoint: string, request: object): Promise<unknown> => {
      shell.stdin.write(`${endpoint}\n${JSON.stringify(request)}\n`)
      return JSON.parse((await replies.next()).value ?? 'null')
    }
  }
}

describe.runIf(process.platform === 'linux' || process.platform === 'darwin')(
  'real processes over the real runtime socket',
  () => {
    const children: ChildProcess[] = []
    let server: OrcaRuntimeRpcServer | undefined
    afterEach(async () => {
      for (const child of children.splice(0)) {
        child.kill('SIGKILL')
      }
      await server?.stop()
      server = undefined
    })

    it("takes Finch's chat from Finch's agent and refuses it from Wren's", async () => {
      const agents = { [WREN]: agentShell(children), [FINCH]: agentShell(children) }
      const owner = async ({ pid }: { pid: number }) => ({
        pid,
        processStartTimeMs: await readProcessStartTimeMs(pid)
      })
      const two = await twoBots({
        [WREN]: await owner(agents[WREN]),
        [FINCH]: await owner(agents[FINCH])
      })
      server = new OrcaRuntimeRpcServer({
        runtime: two.runtime,
        methods: METHODS,
        userDataPath: paths.userData,
        enableWebSocket: false
      })
      await server.start()
      const { transports, authToken } = readRuntimeMetadata(paths.userData)!
      const from = (chat: typeof WREN | typeof FINCH) =>
        agents[chat].call(transports[0]!.endpoint, {
          ...requestFrom(chat, FINCH, ...ACT),
          authToken
        })
      expect(await from(WREN)).toMatchObject({ ok: false, error: { code: OTHER_CHAT } })
      expect(two.effects).toEqual([])
      expect(await from(FINCH)).toMatchObject({ ok: true })
      expect(two.effects).toEqual(['post as bot-finch'])
      expect(lines.filter((line) => line.includes('by its own word'))).toEqual([])
    })
  }
)
