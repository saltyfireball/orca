// BAD-1314, through the real wiring: a bot's worker on a paired server (which has no bots of its own)
// runs `orca best-of` from a terminal in its workspace. The real best-of start core calls the
// server's real worker start for each attempt; the server's `worktree ps` then names the bot on the
// attempt's workspace, the home's real `worker-cleanup --bot` reaches the server's real pass (real git
// in a temporary repo), and the guarded `worktree rm` from that bot's chat reads the server's answer.
// Stood in: the agent placement (it needs a whole runtime; the attempt's workspace and finished
// worker are then written as a placement leaves them), the stores and the transport between machines.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  getAppEnvironment: () => ({ getPath: () => paths.userData }),
  hasAppEnvironment: () => true
}))
const SERVER = { id: 'env-server-b', name: 'server-b' }
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [SERVER]
}))
vi.mock(
  '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-start-agent-placement',
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    placeWorkerAgent: async () => {
      throw new Error('placement stands in for a whole runtime')
    }
  })
)

import type { ForkWorkerCleanupResult } from '../../../shared/fork/worker-archive'
import { readForkBestOfSettings } from '../../../shared/fork/best-of/best-of'
import { WorkerStartParams } from '../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { startForkBestOf } from '../../../cli/fork/best-of-start'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import '../../runtime/orchestration/db/contract-constants'
import '../../runtime/orchestration/db/messages/mailbox-routing-page'
import '../../runtime/orchestration/db/dispatch-row-writer'
import '../../runtime/orchestration/db/attempt-outcome-projection'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startWorker } from '../../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { FORK_WORKER_CLEANUP_METHODS } from '../../runtime/rpc/methods/fork/fork-worker-cleanup'
import { buildRuntimeWorktreePsSummaries } from '../../runtime/workspaces/process-listing/runtime-worktree-ps-summaries'
import {
  addTestWorktree,
  makeTestRepo,
  mergeIntoMain,
  type TestRepo
} from '../command-guards/command-guards-own-removal.test-fixture'
import { judgeOwnWorktreeRemoval } from '../command-guards/command-guards-own-removal'
import { forkOwnRemovalWorkerFactsOf } from '../command-guards/command-guards-own-worker-live'
import { forkStartedByBotCarry } from './worker-started-by-bot-carry'
import {
  forkRecordedBotsOfWorktrees,
  forkRecordStartedByBot,
  forkStartedByBotWorktreesRead
} from './worker-started-by-bot'
import {
  installForkTablesForTest,
  type ForkTablesTestHost
} from '../fork-tables/fork-tables.test-fixture'
import { withFlatParts } from '../flat-runtime.test-fixture'
import { forkTableWritesSettled } from '../fork-tables/fork-tables-client'

const BOTS = [
  { id: 'bot-wren', name: 'Wren', folderWorkspaceId: 'folder-home-wren' },
  { id: 'bot-moss', name: 'Moss', folderWorkspaceId: 'folder-home-moss' }
]
const PARENT = 'repo1::/s/wren-task'
const CALLER_TERMINAL = 'term_in_wren_task'
const ATTEMPT_PANE = 'tab-attempt:11111111-1111-4111-8111-111111111111'

let repo: TestRepo
let attempt: ReturnType<typeof addTestWorktree>
let serverDb: OrchestrationDb
let homeDb: OrchestrationDb
let agentsInAttempt: { paneKey: string; state: string }[]
let callerWorkspace: string

function serverStore() {
  return {
    getWorktreeMeta: () => undefined,
    getGitHubCache: () => ({ pr: {}, issue: {} }),
    getBots: () => [],
    getSettings: () => ({}),
    getRepos: () => [{ id: 'repo1', path: repo.main, displayName: 'repo', kind: 'git' }],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getAllWorktreeMeta: () => ({}),
    getAllWorkspaceLineage: () => ({}),
    getAllCrossStoreWorkspaceLineage: () => ({})
  }
}

function attemptRecord() {
  return {
    id: attempt.id,
    repoId: 'repo1',
    displayName: 'best-of-tag-1',
    path: attempt.path,
    branch: `refs/heads/${attempt.branch}`,
    isMainWorktree: false,
    isPinned: false,
    createdAt: Date.parse('2026-01-02T01:00:00Z'),
    lastActivityAt: Date.parse('2026-01-02T01:00:00Z')
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start, ps and cleanup read only these members.
const serverRuntime = withFlatParts({
  getOrchestrationDb: () => serverDb,
  bots: { list: () => [] },
  botChatTreeIndex: null,
  requireStore: () => serverStore(),
  detectProjectLaunchContext: async () => ({ agents: ['claude', 'codex'] }),
  getNestedWorkerMaxDepth: () => 4,
  showTerminal: async (handle: string) => ({ handle, worktreeId: callerWorkspace }),
  validateOrchestrationAgentLauncher: () => undefined,
  getTerminalProcessIncarnation: () => 'pid-caller',
  getRuntimeId: () => 'runtime_server',
  showManagedTerminalWorkspace: async () => ({ id: PARENT, path: '/s/wren-task', repoId: 'repo1' }),
  getTerminalPaneKey: () => 'tab-caller:22222222-2222-4222-8222-222222222222',
  showRepo: async () => ({ id: 'repo1', path: '/s/repo', kind: 'git' }),
  notifyMessageArrived: vi.fn(),
  cancelMessageWaiters: vi.fn(),
  listManagedWorktrees: async () => ({ worktrees: [attemptRecord()] }),
  removeManagedWorktree: async () => undefined,
  getWorktreePs: async () => ({
    worktrees: [{ worktreeId: attempt.id, agents: agentsInAttempt, bot: serverPsBot() }]
  }),
  getExternalConversationSeam: () => null
}) as unknown as OrcaRuntimeService

/** The bot's own worker on the server, started from the home with the bot named (BAD-1038). */
async function botWorkerInParent(): Promise<void> {
  serverDb.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, updated_at, worktree_id, effects)
       VALUES ('ctx_wren_task', 'succeeded', '2026-01-02 00:00:00', ?, '[]')`
    )
    .run(PARENT)
  forkRecordStartedByBot('ctx_wren_task', { forkStartedByBot: 'Wren' })
  await forkTableWritesSettled()
}

/** `orca best-of 2 --on here` from the terminal, through the real start core and worker start. */
async function bestOfFromCallerTerminal() {
  return startForkBestOf(
    { count: 2, prompt: 'Try the parser two ways.', on: 'here', repo: 'id:repo1' },
    {
      settings: readForkBestOfSettings(undefined),
      tag: 'tag',
      placeAuto: async () => null,
      startWorker: async (params) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stock start's receipt.
        (await startWorker(
          WorkerStartParams.parse({ ...params, worktree: 'new-top-level', from: CALLER_TERMINAL }),
          { runtime: serverRuntime }
        )) as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run is not read back.
      record: async (attempts) => ({ id: 'run1', prompt: '', attempts, createdAt: 0 }) as never
    }
  )
}

/** What placement leaves for the first attempt: its new workspace and a finished worker in it. */
async function firstAttemptMadeItsWorkspace(dispatchId: string): Promise<void> {
  serverDb.db
    .prepare(
      `UPDATE worker_dispatches SET state = 'succeeded', updated_at = '2026-01-02 03:00:00',
         worktree_id = ?, agent_terminal_handle = 'term_attempt', effects = ? WHERE dispatch_id = ?`
    )
    .run(
      attempt.id,
      JSON.stringify([{ kind: 'worktree', action: 'created_top_level', id: attempt.id }]),
      dispatchId
    )
  serverDb.db
    .prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, pane_key,
          release_state, created_at)
       VALUES ('r-attempt', ?, ?, ?, 'term_attempt', ?, 'released', '2026-01-02 02:00:00')`
    )
    .run(dispatchId, dispatchId, attempt.id, ATTEMPT_PANE)
  // The dispatch row names the workspace after the record landed: a read starts the fork tables
  // worker's look-up, and the next read (ps polls) names it (BAD-1645).
  forkRecordedBotsOfWorktrees(serverDb)
  await forkStartedByBotWorktreesRead()
}

/** The bot `worktree ps` names on the attempt's workspace, through the real summary builder. */
function serverPsBot(): string | undefined {
  const row = {
    ...attemptRecord(),
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    sortOrder: 0,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: {
      path: attempt.path,
      head: 'abc',
      branch: attempt.branch,
      isBare: false,
      isMainWorktree: false
    }
  }
  const summaries = buildRuntimeWorktreePsSummaries({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test store with the reads the builder makes.
    store: serverStore() as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the builder reads.
    resolvedWorktrees: [row as never],
    platformByRepoId: new Map(),
    recordedBots: forkRecordedBotsOfWorktrees(serverDb, serverStore())
  })
  return [...summaries.values()].find((summary) => summary.worktreeId === attempt.id)?.bot
}

const method = (name: string) => {
  const found = FORK_WORKER_CLEANUP_METHODS.find((entry) => entry.name === name)
  if (!found) {
    throw new Error(`no method ${name}`)
  }
  return found
}

async function callServer(environmentId: string, name: string, params: unknown): Promise<unknown> {
  expect(environmentId).toBe(SERVER.id)
  if (name === 'worktree.show') {
    return {
      worktree: {
        id: attempt.id,
        path: attempt.path,
        branch: attempt.branch,
        isMainWorktree: false
      }
    }
  }
  if (name === 'worktree.ps') {
    return serverRuntime.parts.overview.getWorktreePs()
  }
  const target = method(name)
  const parsed = target.params ? target.params.parse(params) : params
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only the runtime methods stood in above.
  // What the server's transport stamps on a call from the paired home (BAD-1303 follow-up).
  const pairedHome = {
    runtime: serverRuntime,
    pairedDeviceId: 'device-home',
    clientKind: 'runtime',
    callerScope: { kind: 'runtime-paired', grants: [] }
  }
  return target.handler(parsed as never, pairedHome as never)
}

const homeRuntime = withFlatParts({
  requireStore: () => ({ getBots: () => BOTS }),
  bots: { list: () => BOTS },
  getOrchestrationDb: () => homeDb,
  isWorkerAgentInTurn: () => false,
  callOrchestrationWorkerServer: vi.fn(callServer)
})

async function homeCleanup(bot: string): Promise<ForkWorkerCleanupResult> {
  const run = method('fork.workerCleanup.run')
  const params = run.params.parse({
    bot,
    dryRun: true,
    includeRemote: true,
    environment: SERVER.name
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the home handler reads only the runtime methods stood in above.
  const context = { runtime: homeRuntime } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler returns the cleanup result.
  return (await run.handler(params as never, context)) as ForkWorkerCleanupResult
}

async function guardedRemoval(paneBot: string) {
  return judgeOwnWorktreeRemoval(
    {
      bots: () => BOTS,
      botIdOfPane: () => paneBot,
      botIdOfSession: () => null,
      botIdOfWorktree: () => null,
      resolveWorktree: async () => {
        throw new Error('the target is on the server')
      },
      psRows: async () => [],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the facts read only the runtime methods stood in above.
      workerFacts: forkOwnRemovalWorkerFactsOf(homeRuntime as never, async () => [SERVER])
    },
    { workspaceId: 'home-ws', root: '/elsewhere', paneKey: 'tab:1' },
    { selector: `id:${attempt.id}`, deleteBranch: false, environment: SERVER.name },
    [],
    20_000
  )
}

beforeAll(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'inherited-bot-'))
})

afterAll(() => {
  rmSync(paths.userData, { recursive: true, force: true })
})

let opened = 0
let tables: Promise<ForkTablesTestHost>

beforeEach(async () => {
  repo = makeTestRepo()
  attempt = addTestWorktree(repo, 'best-of-tag-1')
  mergeIntoMain(repo, attempt.branch)
  serverDb = new OrchestrationDb(join(paths.userData, `server-${++opened}.db`))
  serverDb.db.exec('PRAGMA foreign_keys = OFF')
  tables = installForkTablesForTest(join(paths.userData, `server-${opened}.db`))
  homeDb = new OrchestrationDb(':memory:')
  agentsInAttempt = [{ paneKey: ATTEMPT_PANE, state: 'done' }]
  callerWorkspace = PARENT
  await tables
})

afterEach(async () => {
  ;(await tables).close()
  serverDb.close()
  homeDb.close()
  rmSync(dirname(repo.main), { recursive: true, force: true })
})

const attemptsRecorded = async () => {
  await forkTableWritesSettled()
  return serverDb.db
    .prepare(
      `SELECT b.bot_name FROM fork_worker_started_by_bot b
        WHERE b.dispatch_id <> 'ctx_wren_task' ORDER BY b.dispatch_id`
    )
    .all()
}

describe("a best-of run from a terminal in a bot worker's workspace on a server", () => {
  it("records the worker's bot on every attempt, so ps names it on the attempt's workspace", async () => {
    await botWorkerInParent()
    const run = await bestOfFromCallerTerminal()
    expect(run.attempts).toHaveLength(2)
    const dispatchId = run.attempts[0].dispatchId!
    expect(await attemptsRecorded()).toEqual([{ bot_name: 'Wren' }, { bot_name: 'Wren' }])
    await firstAttemptMadeItsWorkspace(dispatchId)
    // `worktree ps` prints this as "under bot Wren".
    expect(serverPsBot()).toBe('Wren')
  })

  it('is found by that bot cleanup from the home and no other, and the guard lets only that bot remove it', async () => {
    await botWorkerInParent()
    const run = await bestOfFromCallerTerminal()
    await firstAttemptMadeItsWorkspace(run.attempts[0].dispatchId!)
    expect((await homeCleanup('Wren')).servers[0].rows).toEqual([
      expect.objectContaining({ worktreeId: attempt.id, botName: 'Wren', outcome: 'remove' })
    ])
    expect((await homeCleanup('Moss')).servers[0].rows).toEqual([])
    // The attempt's own finished agent stays open idle, as best-of keeps it.
    expect((await guardedRemoval('bot-wren')).decision).toMatchObject({
      allowed: true,
      bot: 'Wren'
    })
    expect((await guardedRemoval('bot-moss')).decision).toMatchObject({
      allowed: false,
      failed: 'target-not-owned'
    })
    agentsInAttempt.push({ paneKey: 'tab-other:9', state: 'done' })
    expect((await guardedRemoval('bot-wren')).decision).toMatchObject({
      allowed: false,
      failed: 'agent-running'
    })
  })

  it('names no bot when the caller workspace is no bot one', async () => {
    callerWorkspace = 'repo1::/s/someone-else'
    await botWorkerInParent()
    await bestOfFromCallerTerminal()
    expect(await attemptsRecorded()).toEqual([])
  })
})

describe('a best-of attempt sent to a paired server', () => {
  it("names the bot of the caller's workspace when the caller is no bot chat", async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the carry reads only these members.
    const home = withFlatParts({
      bots: { list: () => BOTS },
      botChatTreeIndex: {
        botOfSession: () => null,
        botOfPane: () => null,
        botOfWorktree: (id: string) => (id === 'repo1::/h/wren-task' ? 'bot-wren' : null)
      },
      requireStore: () => ({ getBots: () => BOTS }),
      getOrchestrationDb: () => homeDb,
      getExternalConversationSeam: () => null
    }) as unknown as OrcaRuntimeService
    const caller = { orcaSessionId: null, paneKey: 'tab-caller:1' }
    expect(await forkStartedByBotCarry(home, caller, async () => 'repo1::/h/wren-task')).toEqual({
      forkStartedByBot: 'Wren'
    })
    expect(
      await forkStartedByBotCarry(home, caller, async () => 'folder:folder-home-moss')
    ).toEqual({ forkStartedByBot: 'Moss' })
    expect(await forkStartedByBotCarry(home, caller, async () => 'repo1::/h/mine')).toEqual({})
  })
})
