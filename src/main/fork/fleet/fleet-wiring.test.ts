// Fleet view (BAD-1503): `orca fleet waiting`, `orca fleet owners` and `orca fleet answer` through the
// real CLI handlers, across two hosts. The paired server's items run on the real RPC dispatcher, bot items host and owner
// token methods; this computer's bot to bot requests on the real orchestration database and
// `fork.fleet.ownerAsks` (workers' questions and bot requests). Canned: the roster and `worktree.ps`.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { BotItemsHost, type BotItemsHostDeps } from '../../bots/items/bot-items-runtime'
import { BotsDbWorkerClient } from '../../bots/db-worker/bots-db-worker-client'
import { closeBotsDbStores } from '../../bots/db-worker/bots-db-worker-entry'
import { inProcessBotsDbWorker } from '../../bots/db-worker/bots-db-worker.test-fixture'
import { OwnerTokenStore } from '../owner-token/owner-token-store'
import { BOT_ITEMS_METHODS } from '../../runtime/rpc/methods/bots/items/bots-items'
import { forkOwnerTokenMethods } from '../../runtime/rpc/methods/fork/fork-owner-token'
import { FORK_QUICK_TASK_METHODS } from '../../runtime/rpc/methods/fork/fork-quick-task'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { BotRequestRecord } from '../../bots/requests/bot-request-view'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { FORK_FLEET_OWNER_ASKS_METHOD } from '../../../shared/fork/fleet-wire'
import { FORK_CARD_ROUTE_CLAIMS_METHOD } from '../../../shared/fork/card-routing'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import { forkRecordStartedByBot } from '../worker-archive/worker-started-by-bot'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { RuntimeClientError } from '../../../cli/runtime/connection/types'
import { withFlatParts } from '../flat-runtime.test-fixture'

const paths = vi.hoisted(() => ({ userData: '', botsRoot: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => paths.userData
}))
// This computer's bot homes, where `fork.cardRoute.claims` reads each SOUL.md.
vi.mock(import('../../bots/workspaces/bot-home'), async (importOriginal) => {
  const { join: joinPath } = await import('node:path')
  return {
    ...(await importOriginal()),
    botHomeFolder: (bot: { folder: string }) => joinPath(paths.botsRoot, bot.folder)
  }
})
vi.mock(import('../../runtime/rpc/methods/bots-chats'), async (importOriginal) => ({
  ...(await importOriginal()),
  botChatTakingMail: vi.fn(async () => null)
}))
// The paired server's client: what `new RuntimeClient(..., '<server>')` reaches.
const server = vi.hoisted(() => ({ call: null as null | ((m: string, p: unknown) => unknown) }))
vi.mock('../../../cli/runtime/client', () => ({
  RuntimeClient: class {
    async call(method: string, params: unknown) {
      return server.call!(method, params)
    }
  }
}))

const { FORK_FLEET_HANDLERS } = await import('../../../cli/fork/fleet-handlers')

const CHAT = 'chat-home'
const SERVER = { name: 'build-box', on: 'build-box' }
/** The environment `--environment` names: the computer whose runtime the CLI reads, not this one. */
const HOME = 'home-box'
const LIVE_CHAT = testOrcaSessionId('00000000-0000-4000-8000-0000000011aa')
const GONE_CHAT = testOrcaSessionId('00000000-0000-4000-8000-0000000000dd')

let host: BotItemsHost | null = null
let db: OrchestrationDb | null = null
let dir = ''

async function serverHost() {
  const bots = [makeTestBot({ id: 'ranger', name: 'Ranger' })]
  const orchestration = {
    db: { prepare: () => ({ get: () => undefined }) },
    getMessageById: () => undefined,
    getDispatchContextById: () => undefined
  }
  const deps = {
    workRuntime: { getOrchestrationDb: () => orchestration },
    db: new BotsDbWorkerClient(inProcessBotsDbWorker().factory),
    bots: () => bots,
    githubCache: () => ({ pr: {}, issue: {} }),
    chatTitle: () => null,
    chatExists: () => true,
    chatRoot: (id: string) => id,
    threadChats: () => [],
    automationRunChats: () => [],
    notify: () => {},
    sendMail: async () => true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host reads only these fields.
  host = new BotItemsHost(deps as unknown as BotItemsHostDeps)
  const tokens = new OwnerTokenStore(paths.userData)
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read only bots, botItems and the orchestration database.
    runtime: withFlatParts({
      getRuntimeId: () => 'server',
      bots: { assertEnabled: () => {}, enabled: () => true, list: () => bots },
      botItems: host,
      getOrchestrationDb: () => orchestration,
      ensureStructuredAgentSessionHost: async () => {}
    }) as unknown as OrcaRuntimeService,
    methods: [...BOT_ITEMS_METHODS, ...forkOwnerTokenMethods(() => tokens)]
  })
  return { items: host, dispatcher, token: (await tokens.mint()).token }
}

function localHost() {
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
  const method = FORK_QUICK_TASK_METHODS.find((m) => m.name === FORK_FLEET_OWNER_ASKS_METHOD)!
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only the orchestration database.
    runtime: withFlatParts({ getRuntimeId: () => 'local', getOrchestrationDb: () => db }) as never,
    methods: [method]
  })
  return { db, dispatcher }
}

function request(
  orchestration: OrchestrationDb,
  subject: string,
  askedBy: BotRequestRecord['askers']
): string {
  const runId = orchestration.runs.createRun({
    objective: 'concierge',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-00000000c0c0')
  }).id
  const record: BotRequestRecord = {
    fromBotId: 'concierge',
    fromBotName: 'Concierge',
    toBotId: 'ranger',
    toBotName: 'Ranger',
    purpose: 'question',
    depth: 1,
    askers: askedBy,
    askedBy,
    request: null,
    conversation: null
  }
  const admitted = orchestration.botRequests.admitBotRequest({
    rootKey: subject,
    fromBotId: 'concierge',
    toBotId: 'ranger',
    purpose: 'question',
    depth: 1,
    record: JSON.stringify(record),
    message: { from: `run:${runId}`, to: 'orca_session_id:chat', subject, type: 'question', runId }
  })
  if (admitted.kind !== 'sent') {
    throw new Error('not admitted')
  }
  return admitted.message.id
}

type ClaimBot = { name: string; soul: string; skillProjects?: string[] }

/** This computer with the real `fork.cardRoute.claims`: its bots, their SOUL.md files and its repos. */
function claimsHost(bots: ClaimBot[], repos: string[]) {
  paths.botsRoot = mkdtempSync(join(tmpdir(), 'fleet-bots-'))
  const records = bots.map((bot) => {
    const folder = bot.name.toLowerCase()
    mkdirSync(join(paths.botsRoot, folder))
    writeFileSync(join(paths.botsRoot, folder, 'SOUL.md'), `# ${bot.name}\n\n${bot.soul}\n`)
    return makeTestBot({
      id: folder,
      name: bot.name,
      folder,
      ...(bot.skillProjects ? { skillProjects: bot.skillProjects } : {})
    })
  })
  const method = FORK_QUICK_TASK_METHODS.find((m) => m.name === FORK_CARD_ROUTE_CLAIMS_METHOD)!
  return new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the claims read only bots and repos.
    runtime: withFlatParts({
      getRuntimeId: () => 'local',
      bots: { enabled: () => true, list: () => records },
      listRepos: () =>
        repos.map((name) => ({ id: `repo-${name}`, displayName: name, path: `/src/${name}` }))
    }) as unknown as OrcaRuntimeService,
    methods: [method]
  })
}

const ok = (result: unknown) => ({ id: '1', ok: true, result, _meta: { runtimeId: 't' } })

async function through(dispatcher: RpcDispatcher, method: string, params: unknown) {
  const response = await dispatcher.dispatch({ id: '1', authToken: 'tok', method, params })
  if (!response.ok) {
    throw new RuntimeClientError(response.error.code, response.error.message)
  }
  return response
}

/** A worker's question to a Run here; `bot` records the bot that started the worker. */
function workerAsk(
  orchestration: OrchestrationDb,
  question: string,
  coordinator: { chat?: string; bot?: string; answered?: true }
): string {
  const run = orchestration.runs.createRun({
    objective: question,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: (coordinator.chat ?? null) as never
  })
  const task = orchestration.tasks.createTask({ runId: run.id, spec: question })
  const worker = `term_${run.id}`
  const dispatch = createRootDispatch(orchestration, task.id, worker)
  forkRecordStartedByBot(dispatch.id, { forkStartedByBot: coordinator.bot })
  const { message } = orchestration.questions.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: worker,
    question
  })
  if (coordinator.answered) {
    orchestration.questions.answerQuestion({
      messageId: message.id,
      runId: run.id,
      body: 'Main',
      consumerGeneration: run.consumer_generation
    })
  }
  return message.id
}

/** Ends the task of the worker that asked `messageId`, as its worker_done does. */
function finishTask(orchestration: OrchestrationDb, messageId: string): void {
  orchestration.db
    .prepare(
      `UPDATE tasks SET status = 'completed' WHERE id IN (SELECT d.task_id FROM dispatch_contexts d
       JOIN question_threads q ON q.dispatch_id = d.id WHERE q.message_id = ?)`
    )
    .run(messageId)
}

function backdate(orchestration: OrchestrationDb, messageId: string, days: number): void {
  orchestration.db
    .prepare(`UPDATE messages SET created_at = datetime('now', ?) WHERE id = ?`)
    .run(`-${days} days`, messageId)
}

const ROSTER = [
  {
    id: 'concierge',
    name: 'Concierge',
    agent: 'claude',
    paused: false,
    specialty: 'Front door',
    linked: []
  },
  {
    id: 'ranger',
    name: 'Ranger',
    agent: 'claude',
    paused: false,
    specialty: 'Builds',
    linked: [],
    server: SERVER
  }
]

function run(
  handler: string,
  flags: Record<string, string | true>,
  local: RpcDispatcher,
  extra: { roster?: unknown[]; claims?: unknown[] } = {}
) {
  const printed: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    printed.push(line)
  })
  const ctx = {
    flags: new Map(Object.entries(flags)),
    cwd: dir,
    json: true,
    client: {
      userDataPath: dir,
      environmentSelector: HOME,
      call: async (method: string, params?: unknown) => {
        switch (method) {
          case 'bots.roster':
            return ok({ bots: extra.roster ?? ROSTER })
          case FORK_CARD_ROUTE_CLAIMS_METHOD:
            return extra.claims ? ok({ bots: extra.claims }) : through(local, method, params)
          case 'worktree.ps':
            return ok({
              worktrees: [
                { worktreeId: 'w1', agents: [{ orcaSessionId: LIVE_CHAT, state: 'working' }] }
              ],
              totalCount: 1,
              truncated: false
            })
          case 'bots.items.list':
            return ok({ items: [] })
          default:
            return through(local, method, params)
        }
      }
    }
  } as unknown as HandlerContext
  return FORK_FLEET_HANDLERS[handler]!(ctx).then(() => JSON.parse(printed.at(-1)!).result)
}

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'fleet-server-'))
  dir = mkdtempSync(join(tmpdir(), 'fleet-local-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  host?.dispose()
  host = null
  db?.close()
  db = null
  closeBotsDbStores()
  rmSync(paths.userData, { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
  if (paths.botsRoot) {
    rmSync(paths.botsRoot, { recursive: true, force: true })
    paths.botsRoot = ''
  }
})

describe('orca fleet across this computer and a paired server', () => {
  it("lists what waits on the owner, and refuses a server bot's hard gate without the owner's own message there", async () => {
    const remote = await serverHost()
    const local = localHost()
    server.call = (method, params) => {
      if (method === FORK_FLEET_OWNER_ASKS_METHOD) {
        return ok({ runAsks: [], requests: [] })
      }
      return through(remote.dispatcher, method, params)
    }
    const actor = { kind: 'bot' as const, botId: 'ranger', chatId: CHAT }
    const source = { kind: 'home' as const, title: 'Home Chat' }
    const plain = await remote.items.store().add(
      {
        ownerBotId: 'ranger',
        chatId: CHAT,
        source,
        title: 'Pick a theme',
        status: 'working',
        links: []
      },
      actor
    )
    await remote.items
      .store()
      .set(plain.uid, { status: 'needs_you', comment: 'Light or dark design tokens?' }, actor)
    const gated = await remote.items.store().add(
      {
        ownerBotId: 'ranger',
        chatId: CHAT,
        source,
        title: 'Clean up the bucket',
        status: 'working',
        links: []
      },
      actor
    )
    await remote.items
      .store()
      .set(gated.uid, { status: 'needs_you', comment: 'Delete the old backups?' }, actor)
    const forOwner = request(local.db, 'Ask Ranger when the build lands', [{ kind: 'owner' }])
    request(local.db, 'Not for the owner', [])
    const answered = request(local.db, 'Already answered', [{ kind: 'owner' }])
    local.db.botRequestOutcomes.recordBotAnswer(answered)
    const personRun = workerAsk(local.db, 'Base it on main or the release branch?', {})
    const goneChat = workerAsk(local.db, 'Which port?', { chat: GONE_CHAT })
    workerAsk(local.db, 'Which theme?', { chat: LIVE_CHAT })
    workerAsk(local.db, 'Which bucket?', { bot: 'Concierge' })
    workerAsk(local.db, 'Which base?', { answered: true })
    // The worker that asked already finished: the ask waits on no one.
    finishTask(local.db, workerAsk(local.db, 'Which region?', {}))
    // An ended Run's ask from before the 7 days: history, even with --include-ended.
    backdate(local.db, workerAsk(local.db, 'Which mirror?', { chat: GONE_CHAT }), 10)

    const waiting = await run('fleet waiting', { days: '30' }, local.dispatcher)
    expect(
      waiting.items.map((item: { title: string; machine: string; hardGates: string[] }) => [
        item.title,
        item.machine,
        item.hardGates
      ])
    ).toEqual(
      expect.arrayContaining([
        ['Pick a theme', 'build-box', []],
        ['Clean up the bucket', 'build-box', ['delete']]
      ])
    )
    // An ended Run's ask (its coordinator chat gone) is counted under the computer read, not listed.
    expect(
      waiting.questions.map((q: { id: string; why: string; machine: string }) => [
        q.id,
        q.why,
        q.machine
      ])
    ).toEqual([[personRun, 'person-run', HOME]])
    expect(waiting.ended).toEqual([{ machine: HOME, on: null, count: 1 }])
    expect(waiting.totals).toEqual({
      items: 2,
      questions: 1,
      requests: 1,
      ended: 1,
      byHost: {
        [HOME]: { items: 0, questions: 1, requests: 1, ended: 1 },
        'build-box': { items: 2, questions: 0, requests: 0, ended: 0 }
      }
    })
    const ended = await run(
      'fleet waiting',
      { days: '30', 'include-ended': true },
      local.dispatcher
    )
    expect(ended.questions.map((q: { id: string; why: string }) => [q.id, q.why])).toEqual(
      expect.arrayContaining([
        [personRun, 'person-run'],
        [goneChat, 'coordinator-gone']
      ])
    )
    expect(ended.questions).toHaveLength(2)
    expect(ended.ended).toEqual([])
    expect(
      waiting.requests.map((r: { id: string; from: string; to: string }) => [r.id, r.to])
    ).toEqual([[forOwner, 'Ranger']])

    const tokenFile = join(dir, 'owner-token')
    writeFileSync(tokenFile, remote.token)
    chmodSync(tokenFile, 0o600)
    const gatedNumber = String(
      waiting.items.find((item: { title: string }) => item.title === 'Clean up the bucket').number
    )
    const answer = (extra: Record<string, string | true>) =>
      run(
        'fleet answer',
        {
          item: gatedNumber,
          bot: 'Ranger',
          text: 'Yes, delete them',
          'relayed-by': 'Concierge',
          'owner-token-file': tokenFile,
          ...extra
        },
        local.dispatcher
      )
    await expect(answer({})).rejects.toThrow(/hard gate \(delete\)/)
    expect((await remote.items.store().get(gated.uid))?.status).toBe('needs_you')
    // The token's own answer is held to the same gate.
    await expect(
      through(remote.dispatcher, 'fork.botItems.ownerAnswer', {
        ownerToken: remote.token,
        item: gatedNumber,
        text: 'Yes'
      })
    ).rejects.toThrow(/hard gate/)

    // BAD-1545: the flag alone passes nothing, and the owner's message must be in a chat on the
    // server that answers; this relay's chat is on another computer, so the owner answers it there.
    await expect(answer({ 'owner-quote': true })).rejects.toThrow(/--owner-message/)
    await expect(
      answer({ 'owner-message': 'row-1', 'owner-chat': LIVE_CHAT, 'owner-quote': true })
    ).rejects.toThrow(/on this computer/)
    expect((await remote.items.store().get(gated.uid))?.status).toBe('needs_you')

    const plainNumber = String(
      waiting.items.find((item: { title: string }) => item.title === 'Pick a theme').number
    )
    await run(
      'fleet answer',
      {
        item: plainNumber,
        bot: 'Ranger',
        text: 'Dark',
        'relayed-by': 'Concierge',
        'owner-token-file': tokenFile
      },
      local.dispatcher
    )
    const relayed = (await remote.items.events(plain.uid, 0, 50)).findLast(
      (event) => event.kind === 'commented' && event.actor.kind === 'owner'
    )
    expect(relayed?.data.text).toBe('Dark\n\n_Relayed from the owner by Concierge._')
    expect((await remote.items.store().get(plain.uid))?.status).toBe('working')
  })
  it("names the computer a repo's bot lives on, each bot with its own host's claims", async () => {
    const local = localHost()
    // A bot of the same name on each computer: the server's claims stay the server's.
    server.call = (method) =>
      method === FORK_CARD_ROUTE_CLAIMS_METHOD
        ? ok({ bots: [{ name: 'Ranger', repos: ['engine'], pathRepos: [] }] })
        : Promise.reject(new RuntimeClientError('method_not_found', method))
    const roster = [{ ...ROSTER[1], id: 'ranger-home', server: undefined }, ROSTER[1]]
    const claims = [{ name: 'Ranger', repos: ['site'], pathRepos: [] }]
    const owners = (what: string) =>
      run('fleet owners', { what }, local.dispatcher, { roster, claims })

    const engine = await owners('engine')
    expect(engine.match).toMatchObject({
      bot: 'Ranger',
      via: 'repo',
      machine: 'build-box',
      on: 'build-box'
    })
    expect(
      engine.bots.map((bot: { machine: string; repos: string[] }) => [bot.machine, bot.repos])
    ).toEqual([
      [HOME, ['site']],
      ['build-box', ['engine']]
    ])
    expect((await owners('site')).match).toMatchObject({ bot: 'Ranger', machine: HOME, on: null })
  })
  it('answers who owns a repo from what a bot owns, with the repos it only links shown apart', async () => {
    server.call = (method) => Promise.reject(new RuntimeClientError('method_not_found', method))
    const repos = ['notes-hub', 'notes-app', 'gallery', 'shipyard', 'shipyard-mcp', 'toolbox']
    // Every bot loads skills from notes-hub and gallery; several name notes-hub or shipyard in passing.
    const linked = ['repo-notes-hub', 'repo-gallery']
    const local = claimsHost(
      [
        {
          name: 'Router',
          soul: 'Routes quick tasks to the bot that owns them.',
          skillProjects: linked
        },
        {
          name: 'Muse',
          soul: 'Muse herself in Shipyard: each message is a turn of her own mind, as notes-hub runs her.',
          skillProjects: linked
        },
        {
          name: 'Tools',
          soul: 'Owns the toolbox repo and the home lab.\n\nShips fixes to shipyard when asked.',
          skillProjects: linked
        },
        {
          name: 'Keeper',
          soul: 'Owns the systems that support notes-hub: the notes-hub and notes-app repos.',
          skillProjects: linked
        },
        {
          name: 'Shipwright',
          soul: 'Owns the shipyard and shipyard-mcp repos.',
          skillProjects: linked
        }
      ],
      repos
    )
    const roster = ['Router', 'Muse', 'Tools', 'Keeper', 'Shipwright'].map((name) => ({
      ...ROSTER[0],
      id: name.toLowerCase(),
      name
    }))
    const owners = (what: string) => run('fleet owners', { what }, local, { roster })

    const hub = await owners('notes-hub')
    expect(hub.match).toMatchObject({ bot: 'Keeper', via: 'repo', machine: HOME })
    expect((await owners('shipyard')).match).toMatchObject({ bot: 'Shipwright', via: 'repo' })
    expect((await owners('gallery')).match).toMatchObject({ bot: null, via: null })
    expect(
      Object.fromEntries(
        hub.bots.map((bot: { name: string; repos: string[]; linked: string[] }) => [
          bot.name,
          { repos: bot.repos, linked: bot.linked }
        ])
      )
    ).toEqual({
      Router: { repos: [], linked: ['gallery', 'notes-hub'] },
      Muse: { repos: [], linked: ['gallery', 'notes-hub', 'shipyard'] },
      Tools: { repos: ['toolbox'], linked: ['gallery', 'notes-hub', 'shipyard'] },
      Keeper: { repos: ['notes-app', 'notes-hub'], linked: ['gallery'] },
      Shipwright: { repos: ['shipyard', 'shipyard-mcp'], linked: ['gallery', 'notes-hub'] }
    })
  })
})
