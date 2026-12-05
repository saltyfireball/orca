// Fleet view (BAD-1503): `orca fleet waiting` and `orca fleet answer` through the real CLI handlers,
// across two hosts. The paired server's items run on the real RPC dispatcher, bot items host and owner
// token methods; this computer's bot to bot requests on the real orchestration database and
// `fork.fleet.ownerRequests`. Canned: the roster, `worktree.ps`, and the Run mail and coordinators.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../../bots/bot.test-fixture'
import { BotItemsHost, type BotItemsHostDeps } from '../../bots/bot-items-runtime'
import { BotsDbWorkerClient } from '../../bots/db-worker/bots-db-worker-client'
import { closeBotsDbStores } from '../../bots/db-worker/bots-db-worker-entry'
import { inProcessBotsDbWorker } from '../../bots/db-worker/bots-db-worker.test-fixture'
import { OwnerTokenStore } from '../owner-token/owner-token-store'
import { BOT_ITEMS_METHODS } from '../../runtime/rpc/methods/bots-items'
import { forkOwnerTokenMethods } from '../../runtime/rpc/methods/fork/fork-owner-token'
import { FORK_QUICK_TASK_METHODS } from '../../runtime/rpc/methods/fork/fork-quick-task'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { BotRequestRecord } from '../../bots/bot-request-view'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { FORK_FLEET_OWNER_REQUESTS_METHOD } from '../../../shared/fork/fleet-wire'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { RuntimeClientError } from '../../../cli/runtime/connection/types'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => paths.userData
}))
vi.mock(import('../../runtime/rpc/methods/bots-chats'), async (importOriginal) => ({
  ...(await importOriginal()),
  botChatTakingMail: vi.fn(async () => null)
}))
// The paired server's client: what `new RuntimeClient(..., '<server>')` reaches.
const server = vi.hoisted(() => ({ call: null as null | ((m: string, p: unknown) => unknown) }))
vi.mock('../../../cli/runtime/client', () => ({
  RuntimeClient: class {
    call(method: string, params: unknown) {
      return server.call!(method, params)
    }
  }
}))

const { FORK_FLEET_HANDLERS } = await import('../../../cli/fork/fleet-handlers')

const CHAT = 'chat-home'
const SERVER = { name: 'build-box', on: 'build-box' }
const PERSON_RUN = 'run_person'
const BOT_RUN = 'run_bot'
const ELSEWHERE_RUN = 'run_elsewhere'
const coordinators: Record<string, unknown> = {
  [BOT_RUN]: { forkCoordinator: { bot: 'Concierge', chat: 'x' } },
  [ELSEWHERE_RUN]: { forkCoordinator: { coordinatedFrom: 'desk' } }
}

let host: BotItemsHost | null = null
let db: OrchestrationDb | null = null
let dir = ''

function serverHost() {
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
    runtime: {
      getRuntimeId: () => 'server',
      bots: { assertEnabled: () => {}, enabled: () => true, list: () => bots },
      botItems: host,
      getOrchestrationDb: () => orchestration,
      ensureStructuredAgentSessionHost: async () => {}
    } as unknown as OrcaRuntimeService,
    methods: [...BOT_ITEMS_METHODS, ...forkOwnerTokenMethods(() => tokens)]
  })
  return { items: host, dispatcher, token: tokens.mint().token }
}

function localHost() {
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
  const method = FORK_QUICK_TASK_METHODS.find((m) => m.name === FORK_FLEET_OWNER_REQUESTS_METHOD)!
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only the orchestration database.
    runtime: { getRuntimeId: () => 'local', getOrchestrationDb: () => db } as never,
    methods: [method]
  })
  return { db, dispatcher }
}

function request(
  orchestration: OrchestrationDb,
  subject: string,
  askedBy: BotRequestRecord['askers']
): string {
  const runId = orchestration.createRun({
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
  const admitted = orchestration.admitBotRequest({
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

const ok = (result: unknown) => ({ id: '1', ok: true, result, _meta: { runtimeId: 't' } })

async function through(dispatcher: RpcDispatcher, method: string, params: unknown) {
  const response = await dispatcher.dispatch({ id: '1', authToken: 'tok', method, params })
  if (!response.ok) {
    throw new RuntimeClientError(response.error.code, response.error.message)
  }
  return response
}

const inbox = [
  {
    id: 'msg_person',
    type: 'question',
    from_handle: 'dispatch:ctx_a',
    to_handle: `run:${PERSON_RUN}`,
    subject: 'Which branch?',
    body: 'Base it on main or the release branch?',
    created_at: new Date().toISOString()
  },
  {
    id: 'msg_bot',
    type: 'question',
    from_handle: 'dispatch:ctx_b',
    to_handle: `run:${BOT_RUN}`,
    subject: 'Which port?',
    body: 'Use 8080?',
    created_at: new Date().toISOString()
  },
  {
    id: 'msg_done',
    type: 'question',
    from_handle: 'dispatch:ctx_c',
    to_handle: `run:${PERSON_RUN}`,
    subject: 'Old',
    body: 'Answered already',
    created_at: new Date().toISOString()
  },
  {
    id: 'msg_done_reply',
    type: 'status',
    from_handle: `run:${PERSON_RUN}`,
    to_handle: 'dispatch:ctx_c',
    thread_id: 'msg_done',
    subject: 'Re: Old',
    body: 'Yes',
    created_at: new Date().toISOString()
  },
  {
    id: 'msg_elsewhere',
    type: 'escalation',
    from_handle: 'dispatch:ctx_d',
    to_handle: `run:${ELSEWHERE_RUN}`,
    subject: 'Stopped',
    body: 'Worker stopped',
    created_at: new Date().toISOString()
  }
]

function run(handler: string, flags: Record<string, string | true>, local: RpcDispatcher) {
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
      call: async (method: string, params?: unknown) => {
        switch (method) {
          case 'bots.roster':
            return ok({
              bots: [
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
            })
          case 'worktree.ps':
            return ok({ worktrees: [], totalCount: 0, truncated: false })
          case 'bots.items.list':
            return ok({ items: [] })
          case 'orchestration.inbox':
            return ok({ messages: inbox, count: inbox.length })
          case 'orchestration.runShow':
            return ok(coordinators[(params as { id: string }).id] ?? {})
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
})

describe('orca fleet across this computer and a paired server', () => {
  it("lists what waits on the owner, and answers a server bot's hard gate only with the owner's quoted words", async () => {
    const remote = serverHost()
    const local = localHost()
    server.call = (method, params) => {
      if (method === 'orchestration.inbox') {
        return ok({ messages: [], count: 0 })
      }
      if (method === FORK_FLEET_OWNER_REQUESTS_METHOD) {
        return ok({ requests: [] })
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
      .set(plain.uid, { status: 'needs_you', comment: 'Light or dark?' }, actor)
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
    local.db.recordBotAnswer(answered)

    const waiting = await run('fleet waiting', {}, local.dispatcher)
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
    expect(waiting.questions.map((q: { id: string; why: string }) => [q.id, q.why])).toEqual([
      ['msg_person', 'person-run']
    ])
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

    expect(await answer({ 'owner-quote': true })).toMatchObject({
      kind: 'item',
      machine: 'build-box',
      quoted: true,
      hardGates: ['delete'],
      item: { status: 'working', owner: 'Ranger' }
    })
    const comment = (await remote.items.events(gated.uid, 0, 50)).findLast(
      (event) => event.kind === 'commented' && event.actor.kind === 'owner'
    )
    expect(comment?.data.text).toBe(
      "> Yes, delete them\n\n_Relayed from the owner by Concierge: the owner's own words, quoted._"
    )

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
})
