// BAD-1038: worker-cleanup --bot on a paired server. The wire (the start's params), the server's
// record, the real archive pass on its database, and the starting machine's own records. The record
// is written through the fork tables worker to the server's file (BAD-1645).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WorkerStartParams } from '../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { runWorkerArchivePass } from './worker-archive-cleanup'
import { makeBotOf } from './worker-archive-bot'
import { listWorkerWorkspaceRecords } from './worker-archive-query'
import { forkRemoteBotWorktrees } from './worker-archive-remote-live'
import { forkStartedByBotCarry } from './worker-started-by-bot-carry'
import { forkRecordedBotsOfWorktrees, forkRecordStartedByBot } from './worker-started-by-bot'
import {
  installForkTablesForTest,
  type ForkTablesTestHost
} from '../fork-tables/fork-tables.test-fixture'
import { forkTableWritesSettled } from '../fork-tables/fork-tables-client'
import { withFlatParts } from '../flat-runtime.test-fixture'

const WORKSPACE = 'repo-lab::/s/lab-work'
const CHAT = 'sess-pixie-chat'
const ENV = 'env-lab-1'
const BOTS = [
  { id: 'bot-pixie', name: 'Pixie', folderWorkspaceId: 'home-pixie' },
  { id: 'bot-gizmo', name: 'Gizmo', folderWorkspaceId: 'home-gizmo' }
]

let serverDb: OrchestrationDb
let macDb: OrchestrationDb
let dir = ''
let tables: ForkTablesTestHost

function openDb(path = ':memory:'): OrchestrationDb {
  const db = new OrchestrationDb(path)
  db.db.exec('PRAGMA foreign_keys = OFF')
  return db
}

/** A finished worker the server ran for a task, in a workspace it made. */
function serverWorker(db: OrchestrationDb, dispatchId: string, worktreeId: string): void {
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, updated_at, worktree_id, effects)
       VALUES (?, 'succeeded', '2026-01-02 03:00:00', ?, ?)`
    )
    .run(
      dispatchId,
      worktreeId,
      JSON.stringify([{ kind: 'worktree', action: 'created_child', id: worktreeId }])
    )
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, pane_key,
          release_state, created_at)
       VALUES (?, ?, ?, ?, 'term-1', 'tab:worker', 'released', '2026-01-02 02:00:00')`
    )
    .run(`r-${dispatchId}`, dispatchId, dispatchId, worktreeId)
}

function runtime(db: OrchestrationDb, bots: typeof BOTS): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the readers call only the members given here.
  return withFlatParts({
    getOrchestrationDb: () => db,
    bots: { list: () => bots },
    botChatTreeIndex: {
      botOfSession: (sessionId: string) => (sessionId === CHAT ? 'bot-pixie' : null),
      botOfPane: () => null
    },
    requireStore: () => ({ getWorkspaceLineage: () => null })
  }) as unknown as OrcaRuntimeService
}

/** The server's own pass over its database, as fork.workerCleanup.run runs it. */
async function serverCleanup(
  bot: string,
  botWorktrees?: readonly string[],
  bots: typeof BOTS = []
) {
  const { rows } = await runWorkerArchivePass(
    {
      settings: {},
      nowMs: Date.parse('2026-01-03T00:00:00Z'),
      records: listWorkerWorkspaceRecords(serverDb),
      worktree: (id) => ({
        id,
        name: 'lab-work',
        path: '/s/lab-work',
        branch: 'bad-7-lab-work',
        createdAt: Date.parse('2026-01-02T01:00:00Z'),
        isPinned: false,
        isMainWorktree: false,
        lastActivityAt: 0
      }),
      turnStartedAt: () => undefined,
      focused: new Set(),
      botOf: makeBotOf(runtime(serverDb, bots)),
      landing: async () => ({ landed: true, dirtyFiles: 0, unlandedCommits: 0 }) as never,
      remove: async () => undefined
    },
    {
      mode: 'manual',
      dryRun: true,
      bot,
      ...(botWorktrees ? { botWorktrees: new Set(botWorktrees) } : {})
    }
  )
  return rows
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'started-by-bot-'))
  serverDb = openDb(join(dir, 'orchestration.db'))
  macDb = openDb()
  tables = await installForkTablesForTest(join(dir, 'orchestration.db'))
})

afterEach(() => {
  tables.close()
  serverDb.close()
  macDb.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('a worker started on a paired server from a bot chat', () => {
  it('sends the bot with the start and the server keeps it past the params schema', async () => {
    const noWorkspace = async () => null
    const carry = await forkStartedByBotCarry(
      runtime(macDb, BOTS),
      { orcaSessionId: CHAT, paneKey: null },
      noWorkspace
    )
    expect(carry).toEqual({ forkStartedByBot: 'Pixie', forkCoordinatorChat: CHAT })
    // BAD-1222: a person's chat carries its chat alone.
    expect(
      await forkStartedByBotCarry(
        runtime(macDb, BOTS),
        { orcaSessionId: 'sess-person', paneKey: null },
        noWorkspace
      )
    ).toEqual({ forkCoordinatorChat: 'sess-person' })
    const parsed = WorkerStartParams.parse({ from: 'term', spec: 'x', ...carry })
    expect(parsed.forkStartedByBot).toBe('Pixie')
    expect(parsed.forkCoordinatorChat).toBe(CHAT)
  })

  it('is found by --bot on the server alone, which has no bots of its own, and by no other bot', async () => {
    serverWorker(serverDb, 'disp-1', WORKSPACE)
    forkRecordStartedByBot('disp-1', { forkStartedByBot: 'Pixie' })
    await forkTableWritesSettled()
    expect(await serverCleanup('pixie')).toMatchObject([
      { worktreeId: WORKSPACE, outcome: 'remove', botName: 'Pixie' }
    ])
    expect(await serverCleanup('Gizmo')).toEqual([])
    expect(forkRecordedBotsOfWorktrees(serverDb)?.get(WORKSPACE)).toBe('Pixie')
    // A restart reads the record and its workspace back from the file.
    await tables.restart()
    expect(forkRecordedBotsOfWorktrees(serverDb)?.get(WORKSPACE)).toBe('Pixie')
  })

  it('names no bot when the start named none, so a bot cleanup skips it', async () => {
    serverWorker(serverDb, 'disp-2', WORKSPACE)
    forkRecordStartedByBot('disp-2', {})
    expect(await serverCleanup('Pixie')).toEqual([])
    expect(forkRecordedBotsOfWorktrees(serverDb)?.size).toBe(0)
  })

  it('for an old record with no bot on the server, matches by the starting machine own dispatch records', async () => {
    serverWorker(serverDb, 'disp-3', WORKSPACE)
    macDb.db
      .prepare(
        `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id,
           task_id, worker_state, creator_orca_session_id, worktree_id)
         VALUES ('disp-3', 'conv-1', 'run-1', ?, 'task-1', 'succeeded', ?, ?)`
      )
      .run(ENV, CHAT, WORKSPACE)
    const mine = forkRemoteBotWorktrees(runtime(macDb, BOTS), 'Pixie')(ENV)
    expect(mine).toEqual([WORKSPACE])
    expect(forkRemoteBotWorktrees(runtime(macDb, BOTS), 'Gizmo')(ENV)).toEqual([])
    expect(await serverCleanup('Pixie')).toEqual([])
    expect(await serverCleanup('Pixie', mine)).toMatchObject([
      { worktreeId: WORKSPACE, outcome: 'remove', botName: 'Pixie' }
    ])
    expect(await serverCleanup('Gizmo', [])).toEqual([])
  })
})
