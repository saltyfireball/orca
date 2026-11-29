// BAD-1055: the two gates a live run met on a finished worker that was clean and merged. The records
// are the shape of the real ones: a worker's chat shown in another tab than its resource names, still
// open and idle, with activity stamped after the report; and a stopped worker. The real query reads
// them from a real database and the real pass decides; landing is stood in (BAD-1055's own tests
// cover it over real git).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { runWorkerArchivePass, type WorkerArchiveDeps } from './worker-archive-cleanup'
import { workspacesWithOnlyOwnIdleChats, type OwnSessionPsRow } from './worker-archive-own-session'
import { listWorkerWorkspaceRecords } from './worker-archive-query'

const WT = 'repo::/wt/a'
const SESSION = '23edc93c-504f-4291-8fff-b3fb14fedff6'
const FINISHED = Date.parse('2026-01-02T03:04:05Z')
let db: OrchestrationDb

function dispatch(state: string, release = 'released', reason: string | null = null): void {
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, effects, updated_at)
       VALUES ('d-a', ?, ?, ?, '2026-01-02 03:04:05')`
    )
    .run(state, WT, JSON.stringify([{ kind: 'worktree', action: 'created_child', id: WT }]))
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, pane_key,
          release_state, retained_reason, created_at)
       VALUES ('r-a', 'd-a', 'd-a', ?, 'structworker_a', ?, ?, ?, '2026-01-02 02:00:00')`
    )
    .run(WT, `structured-agent-session-${SESSION}:old-tab`, release, reason)
}

const chatRow = (over: Partial<OwnSessionPsRow['agents'][number]> = {}): OwnSessionPsRow => ({
  worktreeId: WT,
  liveTerminalCount: 0,
  agents: [
    {
      orcaSessionId: SESSION,
      paneKey: `structured-agent-session-${SESSION}:new-tab`,
      state: 'done',
      ...over
    }
  ]
})

function pass(
  over: Partial<WorkerArchiveDeps>,
  landing = { dirtyFiles: 0, unlandedCommits: 0 },
  lastActivityAt = FINISHED + 509_000
) {
  return runWorkerArchivePass(
    {
      settings: {},
      nowMs: FINISHED + 24 * 3_600_000,
      records: listWorkerWorkspaceRecords(db),
      worktree: () => ({
        id: WT,
        name: 'a',
        path: '/wt/a',
        branch: 'a',
        createdAt: FINISHED - 2 * 3_600_000,
        isPinned: false,
        isMainWorktree: false,
        // The comber case: its own chat went on 8 minutes after the report.
        lastActivityAt
      }),
      turnStartedAt: () => undefined,
      focused: new Set(),
      botOf: () => null,
      landing: async () => landing,
      remove: async () => undefined,
      ...over
    },
    { mode: 'manual', dryRun: true }
  )
}

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  db.db.exec('PRAGMA foreign_keys = OFF')
})

afterEach(() => {
  db.close()
})

describe('used after the worker finished', () => {
  it('does not count the worker own idle chat, shown in another tab, as use', async () => {
    dispatch('succeeded')
    const records = listWorkerWorkspaceRecords(db)
    const own = workspacesWithOnlyOwnIdleChats([chatRow()], records, () => null)
    expect([...own]).toEqual([WT])
    expect((await pass({})).rows).toMatchObject([{ outcome: 'skip', reason: 'used-after-done' }])
    expect((await pass({ ownIdleChatsOnly: own })).rows).toMatchObject([{ outcome: 'remove' }])
  })

  it('still counts a busy chat, another session, a second terminal or an unreadable row as use', () => {
    dispatch('succeeded')
    const records = listWorkerWorkspaceRecords(db)
    const read = (rows: OwnSessionPsRow[]) =>
      workspacesWithOnlyOwnIdleChats(rows, records, () => null)
    expect(read([chatRow({ state: 'working' })]).size).toBe(0)
    expect(
      read([
        chatRow({
          orcaSessionId: 'someone-else',
          paneKey: 'structured-agent-session-someone-else:t'
        })
      ]).size
    ).toBe(0)
    expect(read([{ ...chatRow(), liveTerminalCount: 1 }]).size).toBe(0)
    expect(read([{ ...chatRow(), liveTerminalCount: undefined }]).size).toBe(0)
    expect(read([{ worktreeId: WT, liveTerminalCount: 0, agents: [] }]).size).toBe(0)
    expect(
      read([
        {
          ...chatRow(),
          agents: [...chatRow().agents, { ...chatRow().agents[0], state: 'working' }]
        }
      ]).size
    ).toBe(0)
  })

  it('names the worker session from its handle when the pane key is not a chat pane', () => {
    dispatch('succeeded')
    db.db.exec("UPDATE worker_terminal_resources SET pane_key = 'tab:pane'")
    const records = listWorkerWorkspaceRecords(db)
    expect(workspacesWithOnlyOwnIdleChats([chatRow()], records, () => SESSION).size).toBe(1)
    expect(workspacesWithOnlyOwnIdleChats([chatRow()], records, () => null).size).toBe(0)
  })
})

describe('a worker that was stopped', () => {
  it('is removed when its checkout is clean and merged, and kept when it is not', async () => {
    dispatch('stopped', 'retained', 'user_requested')
    expect((await pass({}, undefined, 0)).rows).toMatchObject([{ outcome: 'remove' }])
    expect((await pass({}, { dirtyFiles: 3, unlandedCommits: 0 }, 0)).rows).toMatchObject([
      { outcome: 'skip', reason: 'uncommitted-changes' }
    ])
    expect((await pass({}, { dirtyFiles: 0, unlandedCommits: 2 }, 0)).rows).toMatchObject([
      { outcome: 'skip', reason: 'unmerged-commits' }
    ])
  })
})
