// BAD-1031, through the real wiring: the guard's hook entry point decides on real `orca worktree rm`
// command lines. The worker facts come from real orchestration databases (this machine's, and a
// paired server's) through the real fact readers; git runs on real temporary repos; the server's
// answer is the real archive pass over its own database and checkout. Only the transport to the
// server, Orca's workspace rows and the bot chat index are stood in. Names are made up.
import { rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { ForkWorkerCleanupRunParams } from '../../../shared/fork/worker-archive'
import {
  commitFile,
  createLostWorkRepo,
  createLostWorkSandbox,
  type LostWorkSandbox
} from '../lost-work/lost-work.test-fixture'
import { runWorkerArchivePass } from '../worker-archive/worker-archive-cleanup'
import { readWorkerArchiveLanding } from '../worker-archive/worker-archive-git'
import { listWorkerWorkspaceRecords } from '../worker-archive/worker-archive-query'
import { cleanUpPairedServers } from '../worker-archive/worker-archive-remote'
import { forkRemoteBotWorktrees } from '../worker-archive/worker-archive-remote-live'
import {
  forkCommandGuardAnswer,
  startForkCommandGuards,
  stopForkCommandGuards
} from './command-guards-live'
import type { OwnRemovalPsAgent } from './command-guards-own-removal'
import { forkOwnRemovalWorkerFactsOf } from './command-guards-own-worker-live'
import { setForkOwnRemovalWorkerFacts } from './command-guards-own-worker-slot'
import { installForkWorkspaceFolders } from '../workspace-folder/workspace-folder-path'
import { withFlatParts } from '../flat-runtime.test-fixture'
import {
  addTestWorktree,
  makeOwnershipRuntime,
  makeTestRepo,
  TEST_BOTS,
  type TestOwnership,
  type TestRepo
} from './command-guards-own-removal.test-fixture'

const SWEEP_CHAT = 'sess-pixie-sweep'
const SERVER = { id: 'env-lab-1', name: 'lab-server' }
const REMOTE_HANDLE = 'term-remote-1'

let repo: TestRepo
let home: ReturnType<typeof addTestWorktree>
let homeDb: OrchestrationDb
let inTurn: boolean
let serverCall: (environmentId: string, method: string, params: unknown) => Promise<unknown>

function openDb(): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  db.db.exec('PRAGMA foreign_keys = OFF')
  return db
}

/** A dispatch the bot's sweep chat started on this machine. */
function botDispatch(db: OrchestrationDb): string {
  const run = db.runs.createRun({
    objective: 'sweep',
    coordinatorHandle: 'term_coordinator',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a well-formed pane key; the run only stores it.
    coordinatorPaneKey: 'tab-c::22222222-2222-4222-8222-222222222222' as never
  })
  const task = db.tasks.createTask({ spec: 'one card', runId: run.id })
  const dispatch = createRootDispatch(db, task.id, 'term_worker')
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(SWEEP_CHAT, dispatch.id)
  return dispatch.id
}

const created = (worktreeId: string): string =>
  JSON.stringify([{ kind: 'worktree', action: 'created_child', id: worktreeId }])

function terminal(db: OrchestrationDb, dispatchId: string, worktreeId: string, handle: string) {
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, pane_key,
          release_state, created_at)
       VALUES (?, ?, ?, ?, ?, 'tab:worker', 'not_requested', '2026-01-02 02:00:00')`
    )
    .run(`r-${dispatchId}`, dispatchId, dispatchId, worktreeId, handle)
}

function homeRuntime(): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fact readers call only the members given here.
  return withFlatParts({
    getOrchestrationDb: () => homeDb,
    isWorkerAgentInTurn: () => inTurn,
    callOrchestrationWorkerServer: (
      id: string,
      method: string,
      params: unknown,
      timeoutMs: number
    ) =>
      Promise.race([
        serverCall(id, method, params),
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error('timed out')), timeoutMs).unref()
        })
      ]),
    bots: {
      list: () => TEST_BOTS.map((bot) => ({ ...bot, folderWorkspaceId: `home-${bot.id}` }))
    },
    botChatTreeIndex: {
      botOfSession: (sessionId: string) => (sessionId === SWEEP_CHAT ? 'bot-pixie' : null),
      botOfPane: () => null
    },
    requireStore: () => ({ getWorkspaceLineage: () => null, getFolderWorkspaces: () => [] })
  }) as unknown as OrcaRuntimeService
}

function start(state: TestOwnership): void {
  const { runtime } = makeOwnershipRuntime(repo, state)
  startForkCommandGuards(
    withFlatParts({
      ...runtime,
      requireStore: () => ({
        getSettings: () => ({}),
        getRepos: () => [],
        getBots: () => TEST_BOTS
      })
    })
  )
  setForkOwnRemovalWorkerFacts(forkOwnRemovalWorkerFactsOf(homeRuntime(), async () => [SERVER]))
}

const ask = (command: string, paneKey = 'tab:1'): Promise<string | null> =>
  forkCommandGuardAnswer(
    'claude',
    { payload: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } },
    { paneKey, worktreeId: home.id, hookEventName: 'PreToolUse' },
    true
  )
const message = (answer: string | null): string =>
  JSON.parse(answer ?? '{}').hookSpecificOutput?.permissionDecisionReason ?? ''
const panes = { 'tab:1': 'bot-pixie', 'tab:2': 'bot-gizmo' }

beforeEach(() => {
  repo = makeTestRepo()
  home = addTestWorktree(repo, 'home')
  homeDb = openDb()
  inTurn = false
  serverCall = async () => {
    throw new Error('no paired server here')
  }
  installForkWorkspaceFolders(null)
})

afterEach(() => {
  stopForkCommandGuards()
  setForkOwnRemovalWorkerFacts({})
  homeDb.close()
  rmSync(dirname(repo.main), { recursive: true, force: true })
})

describe("a bot's own finished worker still open in its workspace (case 1)", () => {
  let target: ReturnType<typeof addTestWorktree>
  let dispatchId: string

  beforeEach(() => {
    target = addTestWorktree(repo, 'worker-one')
    dispatchId = botDispatch(homeDb)
    homeDb.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, effects, updated_at)
         VALUES (?, 'succeeded', ?, ?, '2026-01-02 03:00:00')`
      )
      .run(dispatchId, target.id, created(target.id))
    terminal(homeDb, dispatchId, target.id, 'term-worker-1')
  })

  const remove = (): string => `orca worktree rm --worktree id:${target.id}`
  const withAgents = (agents: OwnRemovalPsAgent[]): TestOwnership => ({
    psBot: { [home.id]: 'Pixie', [target.id]: 'Pixie' },
    paneOf: panes,
    agentRows: { [target.id]: agents }
  })

  it('lets the removal through when the only open agent is that finished worker, idle', async () => {
    start(withAgents([{ paneKey: 'tab:worker', state: 'done' }]))
    expect(await ask(remove())).toBeNull()
  })

  it('refuses while that agent works, is in a turn, or another agent is open', async () => {
    start(withAgents([{ paneKey: 'tab:worker', state: 'working' }]))
    expect(message(await ask(remove()))).toContain('agent-running')
    start(withAgents([{ paneKey: 'tab:worker', state: 'done' }]))
    inTurn = true
    expect(message(await ask(remove()))).toContain('agent-running')
    inTurn = false
    start(
      withAgents([
        { paneKey: 'tab:worker', state: 'done' },
        { paneKey: 'tab:other', state: 'done' }
      ])
    )
    expect(message(await ask(remove()))).toContain('agent-running')
  })

  it("refuses when the worker has not finished, or for another bot's agent", async () => {
    start(withAgents([{ paneKey: 'tab:worker', state: 'done' }]))
    expect(message(await ask(remove(), 'tab:2'))).toContain('target-not-owned')
    homeDb.db
      .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
      .run(dispatchId)
    expect(message(await ask(remove()))).toContain('agent-running')
  })
})

describe('a workspace a bot started on a paired server (case 2)', () => {
  let sandbox: LostWorkSandbox
  let serverDb: OrchestrationDb
  let serverRepo: string
  let workspace: { id: string; path: string }
  let serverAgents: OwnRemovalPsAgent[]
  /** The bot the server's own records name for the worker; null when it was started from elsewhere. */
  let serverBot: (typeof TEST_BOTS)[number] | null
  let serverGit: LostWorkSandbox['git']

  /** The server's own fork.workerCleanup.run: the real pass over its database and checkout. */
  async function serverCleanup(raw: unknown) {
    const params = ForkWorkerCleanupRunParams.parse(raw)
    const { rows } = await runWorkerArchivePass(
      {
        settings: {},
        nowMs: Date.parse('2026-01-03T00:00:00Z'),
        records: listWorkerWorkspaceRecords(serverDb),
        worktree: (id) =>
          id === workspace.id
            ? {
                id,
                name: 'lab-work',
                path: workspace.path,
                branch: 'bad-7-lab-work',
                createdAt: Date.parse('2026-01-02T01:00:00Z'),
                isPinned: false,
                isMainWorktree: false,
                lastActivityAt: 0
              }
            : undefined,
        turnStartedAt: () => undefined,
        focused: new Set(),
        botOf: () => serverBot,
        landing: (worktree) => readWorkerArchiveLanding(serverGit, worktree.path, undefined),
        remove: async () => undefined
      },
      {
        mode: 'manual',
        dryRun: params.dryRun === true,
        ...(params.bot !== undefined ? { bot: params.bot } : {}),
        ...(params.only ? { only: new Set(params.only) } : {}),
        ...(params.botWorktrees ? { botWorktrees: new Set(params.botWorktrees) } : {})
      }
    )
    return { dryRun: params.dryRun === true, enabled: true, rows }
  }

  beforeEach(async () => {
    sandbox = await createLostWorkSandbox()
    serverRepo = (await createLostWorkRepo(sandbox)).path
    const path = join(sandbox.root, 'lab-work')
    await sandbox.run(serverRepo, 'worktree', 'add', '-q', '-b', 'bad-7-lab-work', path, 'main')
    await commitFile(sandbox, path, 'feature.txt', 'feature\n', 'the worker commit')
    await commitFile(sandbox, path, 'tests.txt', 'tests\n', 'its follow-up')
    // The PR was squash-merged: main has the same files in one new commit.
    writeFileSync(join(serverRepo, 'feature.txt'), 'feature\n')
    writeFileSync(join(serverRepo, 'tests.txt'), 'tests\n')
    await sandbox.run(serverRepo, 'add', 'feature.txt', 'tests.txt')
    await sandbox.run(serverRepo, 'commit', '-q', '-m', 'squash of the PR')
    await sandbox.run(serverRepo, 'push', '-q', 'origin', 'main')
    await sandbox.run(path, 'fetch', '-q', 'origin')
    workspace = { id: `repo-lab::${path}`, path }
    serverAgents = []
    serverBot = null
    serverGit = sandbox.git

    const dispatchId = botDispatch(homeDb)
    homeDb.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, updated_at)
         VALUES (?, 'succeeded', '2026-01-02 03:00:00')`
      )
      .run(dispatchId)
    homeDb.db
      .prepare(
        `INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name,
           peer_fingerprint, remote_worktree_id, remote_terminal_handle)
         VALUES (?, ?, ?, 'fp-lab', ?, ?)`
      )
      .run(dispatchId, SERVER.id, SERVER.name, workspace.id, REMOTE_HANDLE)

    serverDb = openDb()
    serverDb.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments (dispatch_id, task_id, home_peer_fingerprint,
           runtime_epoch, state, worktree_id, terminal_handle, effects, updated_at)
         VALUES (?, 'task-lab', 'fp-home', 'epoch-1', 'succeeded', ?, ?, ?, '2026-01-02 03:00:00')`
      )
      .run(dispatchId, workspace.id, REMOTE_HANDLE, created(workspace.id))
    terminal(serverDb, dispatchId, workspace.id, REMOTE_HANDLE)

    serverCall = async (environmentId, method, params) => {
      expect(environmentId).toBe(SERVER.id)
      if (method === 'worktree.show') {
        const selector = z.object({ worktree: z.string() }).parse(params).worktree
        if (selector !== `id:${workspace.id}` && selector !== workspace.path) {
          throw new Error('selector_not_found')
        }
        return {
          worktree: { ...workspace, branch: 'refs/heads/bad-7-lab-work', isMainWorktree: false }
        }
      }
      if (method === 'worktree.ps') {
        return { worktrees: [{ worktreeId: workspace.id, agents: serverAgents }] }
      }
      if (method === 'fork.workerCleanup.run') {
        return serverCleanup(params)
      }
      throw new Error(`unexpected ${method}`)
    }
  })

  afterEach(async () => {
    serverDb.close()
    await sandbox.dispose()
  })

  const cleanup = (bot: string, withHome = true) =>
    cleanUpPairedServers(
      {
        listEnvironments: () => [SERVER],
        callEnvironment: (id, method, params) => serverCall(id, method, params),
        ...(withHome ? { botWorktreesOn: forkRemoteBotWorktrees(homeRuntime(), bot) } : {})
      },
      { bot, dryRun: true, includeRemote: true, environment: SERVER.name }
    )

  it('worker-cleanup --bot matches the workers the bot started there, and reads the squash merge as merged', async () => {
    const [server] = await cleanup('Pixie')
    expect(server.rows).toMatchObject([
      { worktreeId: workspace.id, outcome: 'remove', botName: 'Pixie', landedBy: 'files' }
    ])
    // The server alone cannot match the bot (the fault this fixes), nor another bot.
    expect((await cleanup('Pixie', false))[0].rows).toEqual([])
    expect((await cleanup('Gizmo'))[0].rows).toEqual([])
  })

  it('lets the bot remove the workspace with worktree rm --environment, its idle finished worker included', async () => {
    const remove = `orca worktree rm --worktree id:${workspace.id} --environment ${SERVER.name}`
    start({ psBot: { [home.id]: 'Pixie' }, paneOf: panes })
    expect(await ask(remove)).toBeNull()
    serverAgents = [{ address: REMOTE_HANDLE, state: 'done' }]
    expect(await ask(remove)).toBeNull()
    serverAgents = [{ address: REMOTE_HANDLE, state: 'working' }]
    expect(message(await ask(remove))).toContain('agent-running')
    serverAgents = []
    expect(message(await ask(remove, 'tab:2'))).toContain('target-not-owned')
    expect(message(await ask(`${remove} --delete-branch`))).toContain('branch-not-merged')
    expect(message(await ask(`${remove.replace(SERVER.name, 'other-server')}`))).toContain(
      'target-unresolved'
    )
  })

  describe('when only the server knows whose worker it was (BAD-2235)', () => {
    const remove = (): string =>
      `orca worktree rm --worktree id:${workspace.id} --environment ${SERVER.name}`

    beforeEach(() => {
      homeDb.db.prepare('DELETE FROM federated_dispatches').run()
      serverBot = TEST_BOTS[0]
      start({ psBot: { [home.id]: 'Pixie' }, paneOf: panes })
    })

    it('answers in time for a branch on the fork while the upstream has moved far away', async () => {
      const fork = join(sandbox.root, 'team.git')
      await sandbox.run(sandbox.root, 'init', '-q', '--bare', '-b', 'main', fork)
      await sandbox.run(serverRepo, 'remote', 'add', 'team', fork)
      await sandbox.run(workspace.path, 'push', '-q', 'team', 'bad-7-lab-work:main')
      await sandbox.run(serverRepo, 'fetch', '-q', 'team')
      await sandbox.run(serverRepo, 'remote', 'set-head', 'team', 'main')
      // Comparing patches with a diverged upstream outlasts the guard's wait.
      serverGit = (args, options) =>
        args[0] === 'cherry' && args[1] === 'origin/main'
          ? new Promise(() => undefined)
          : sandbox.git(args, options)
      expect(await ask(remove())).toBeNull()
      expect(message(await ask(remove(), 'tab:2'))).toContain('target-not-owned')
      expect(message(await ask(`${remove()} --force`))).toContain('without --force')
      serverBot = null
      expect(message(await ask(remove()))).toContain('target-not-owned')
    })

    it('still refuses when the server does not answer, and says that is why', async () => {
      const answering = serverCall
      serverCall = (id, method, params) =>
        method === 'fork.workerCleanup.run'
          ? Promise.reject(new Error('timed out'))
          : answering(id, method, params)
      const refused = message(await ask(remove()))
      expect(refused).toContain('owner-unread')
      expect(refused).not.toContain('target-not-owned')
    })
  })

  it('refuses work that is not on the base, and lets leftovers through (case 3, BAD-1165)', async () => {
    const remove = `orca worktree rm --worktree id:${workspace.id} --environment ${SERVER.name}`
    start({ psBot: { [home.id]: 'Pixie' }, paneOf: panes })
    writeFileSync(join(workspace.path, 'scratch.txt'), 'only here\n')
    const refused = message(await ask(remove))
    expect(refused).toContain('worker-not-finished')
    expect(refused).toContain('uncommitted changes (1 files)')
    rmSync(join(workspace.path, 'scratch.txt'))
    writeFileSync(join(workspace.path, 'README.md'), 'hello\n')
    writeFileSync(join(workspace.path, 'feature.txt'), 'feature\n')
    // A change already on main: the removal snapshots it and forces past it.
    writeFileSync(join(workspace.path, 'README.md'), 'hello, staged elsewhere\n')
    writeFileSync(join(serverRepo, 'README.md'), 'hello, staged elsewhere\n')
    await sandbox.run(serverRepo, 'commit', '-q', '-am', 'the staged patch, committed elsewhere')
    await sandbox.run(serverRepo, 'push', '-q', 'origin', 'main')
    await sandbox.run(workspace.path, 'fetch', '-q', 'origin')
    expect(await ask(remove)).toBeNull()
    expect((await cleanup('Pixie'))[0].rows).toMatchObject([
      { outcome: 'remove', leftoverFiles: 1 }
    ])
  })

  it('takes a staged patch that landed under its card and was changed again there (BAD-1165)', async () => {
    const remove = `orca worktree rm --worktree id:${workspace.id} --environment ${SERVER.name}`
    start({ psBot: { [home.id]: 'Pixie' }, paneOf: panes })
    // The worker could not commit: its checkout sits on main with the patch staged.
    await sandbox.run(workspace.path, 'reset', '-q', '--hard', 'origin/main')
    const patch: Record<string, string> = {
      'alpha.txt': 'alpha\n',
      'beta.txt': 'beta one\nbeta two\n',
      'gamma.txt': 'gamma\n',
      'delta.txt': 'delta\n'
    }
    // The coordinator tidied two files before landing; later commits changed them again.
    const landed: Record<string, string> = {
      ...patch,
      'beta.txt': 'beta one\nbeta two, tidied\n',
      'gamma.txt': 'gamma, tidied\n'
    }
    for (const [file, text] of Object.entries(patch)) {
      writeFileSync(join(workspace.path, file), text)
      writeFileSync(join(serverRepo, file), landed[file])
    }
    await sandbox.run(workspace.path, 'add', 'alpha.txt', 'beta.txt', 'gamma.txt')
    await sandbox.run(serverRepo, 'add', '.')
    await sandbox.run(serverRepo, 'commit', '-q', '-m', 'BAD-7 Land the worker patch')
    writeFileSync(join(serverRepo, 'beta.txt'), 'beta reworded\n')
    writeFileSync(join(serverRepo, 'gamma.txt'), 'gamma, renamed later\n')
    await sandbox.run(serverRepo, 'commit', '-q', '-am', 'BAD-7 Follow-up on the same card')
    // Another card's commit touching a file the worker also changed proves nothing.
    writeFileSync(join(workspace.path, 'epsilon.txt'), 'epsilon, the worker\n')
    await sandbox.run(workspace.path, 'add', 'epsilon.txt')
    writeFileSync(join(serverRepo, 'epsilon.txt'), 'epsilon, another card\n')
    await sandbox.run(serverRepo, 'add', 'epsilon.txt')
    await sandbox.run(serverRepo, 'commit', '-q', '-m', 'BAD-9 Unrelated card')
    await sandbox.run(serverRepo, 'push', '-q', 'origin', 'main')
    await sandbox.run(workspace.path, 'fetch', '-q', 'origin')

    const refused = message(await ask(remove))
    expect(refused).toContain('worker-not-finished')
    expect(refused).toContain('uncommitted changes (1 files)')

    await sandbox.run(workspace.path, 'rm', '-q', '--cached', 'epsilon.txt')
    rmSync(join(workspace.path, 'epsilon.txt'))
    expect(await ask(remove)).toBeNull()
    expect((await cleanup('Pixie'))[0].rows).toMatchObject([
      { outcome: 'remove', leftoverFiles: 4 }
    ])
    // Work under no card that reached the base still holds it.
    writeFileSync(join(workspace.path, 'zeta.txt'), 'zeta\n')
    expect(message(await ask(remove))).toContain('worker-not-finished')
  })
})
