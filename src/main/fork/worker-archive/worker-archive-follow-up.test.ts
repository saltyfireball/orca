// BAD-1184: a finished worker given a follow-up (a send to its finished Dispatch) that finished again
// and whose chat is closed now: its own chat stamped the workspace after the first report, and with
// no agent open the BAD-1055 rule did not apply, so the cleanup kept it as "used after the worker
// finished". The records come from the real RPC follow-up path, the real query and the real pass.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionRecordLastUsedAt } from '../../runtime/agent-session/records/agent-session-record-forget'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  ADDRESS_X,
  createSessionCallerHarness,
  idOf,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  sessionRecord,
  type SessionCallerHarness,
  WORKSPACE_X
} from '../../runtime/rpc/orchestration/callers/session.test-fixture'
import {
  forkWorkerTurnStartedAt,
  noteForkWorkerTurn,
  resetForkWorkerTurns
} from '../worker-cleanup/worker-cleanup-activity'
import { chatSessionOf } from '../worker-cleanup/worker-cleanup-release'
import { runWorkerArchivePass } from './worker-archive-cleanup'
import {
  workspacesLastUsedByOwnClosedChats,
  workspacesWithOnlyOwnIdleChats
} from './worker-archive-own-session'
import { listWorkerWorkspaceRecords } from './worker-archive-query'

const hostRef = vi.hoisted((): { current: object | null } => ({ current: null }))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => hostRef.current,
  onStructuredAgentSessionHostChanged: () => () => undefined
}))

const OTHER = testOrcaSessionId('5b1e0c7d-3f2a-4d8e-9c6b-7a4f2e1d0c9b')
const MINUTE = 60_000

describe('a worker given a follow-up, finished again and closed', () => {
  let h: SessionCallerHarness
  let first: string
  let followUp: string
  let visible: Set<string>

  beforeEach(async () => {
    visible = new Set([SESSION_X])
    h = createSessionCallerHarness(hostRef, () => ({ present: true, sessionIds: [...visible] }))
    h.records.set(
      SESSION_Y,
      sessionRecord(SESSION_Y, {
        lease: { claimStatus: 'released', ownerProcess: null, reservedSpawnToken: null }
      })
    )
    Object.assign(Reflect.get(hostRef.current!, 'reads'), {
      revealSession: async (sessionId: string) => ({
        sessionId,
        workspaceId: WORKSPACE_X,
        agent: 'claude',
        readable: true
      })
    })
    Object.assign(hostRef.current!, {
      captureAgentStartDestination: () => null,
      tabs: { isSessionTabVisible: (sessionId: string) => visible.has(sessionId) },
      send: async (
        _caller: unknown,
        request: { envelope: { clientOperationId: string } }
      ): Promise<unknown> => ({
        ok: true,
        replayed: false,
        fence: 7,
        cursor: { epoch: 'test', sequence: 1 },
        value: {
          clientMessageId: request.envelope.clientOperationId,
          queued: { messageId: request.envelope.clientOperationId, position: 1, state: 'waiting' }
        }
      })
    })
    const git = {
      path: '/work/tree-x',
      head: 'abc',
      branch: 'main',
      isBare: false,
      isMainWorktree: false
    }
    vi.spyOn(h.runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue({
      ...git,
      git,
      id: WORKSPACE_X,
      repoId: 'repo_1',
      parentWorktreeId: null,
      childWorktreeIds: [],
      lineage: null,
      displayName: 'Worker workspace',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    })
    vi.spyOn(h.runtime.parts.workers, 'validateOrchestrationAgentLauncher').mockReturnValue()
    vi.spyOn(h.runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
      supported: true
    })
    vi.spyOn(h.runtime.parts.chats, 'publishStructuredAgentSessionTab').mockImplementation(
      async (input) => {
        visible.add(input.sessionId)
      }
    )
    const runId = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: ADDRESS_X, objective: 'Land the card' },
            { sessionId: SESSION_X }
          )
        )
      ).run
    )
    // The worker that made the workspace, then finished.
    const { dispatch } = h.db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'Build the card',
      taskRunId: runId,
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.parts.host.getRuntimeId()
    })
    first = dispatch.id
    h.db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: first,
      handle: mintStructuredWorkerHandle(),
      paneKey: mintStructuredWorkerPaneKey(SESSION_Y),
      processIncarnation: structuredWorkerProcessIncarnation(SESSION_Y),
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: WORKSPACE_X,
      setupState: 'not_applicable',
      effects: [{ kind: 'worktree', action: 'created_top_level', id: WORKSPACE_X }],
      terminalOwnership: 'created'
    })
    h.db.workerDispatches.failWorkerStart(first, 'dispatch_input', 'Reported')
    // Its terminal is released after the report, as on a host, so the follow-up gets a record of its
    // own in the same chat pane (BAD-1269).
    const release = h.db.terminalReleases.requestWorkerTerminalRelease(first)
    if (release.disposition !== 'requested') {
      throw new Error('Expected the finished worker to have a release request')
    }
    h.db.terminalArchives.settleWorkerTerminalRelease(release.resource.id)
    // The follow-up came half an hour after that report.
    for (const table of ['worker_dispatches', 'worker_terminal_resources']) {
      const owner = table === 'worker_dispatches' ? 'dispatch_id' : 'owner_dispatch_id'
      h.db.db
        .prepare(
          `UPDATE ${table} SET updated_at = datetime('now', '-30 minutes') WHERE ${owner} = ?`
        )
        .run(first)
    }
    // The coordinator sends the finished Dispatch more work: Orca reopens the same chat for it.
    const sent = resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.send',
          { from: ADDRESS_X, to: `dispatch:${first}`, subject: 'One more thing', body: 'Fix it' },
          { sessionId: SESSION_X }
        )
      )
    )
    expect(sent).toMatchObject({ followUpOf: first })
    followUp = String(sent.dispatchId)
    // The reopened chat runs again.
    h.records.set(SESSION_Y, sessionRecord(SESSION_Y))
    const done = resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: formatOrcaSessionAddress(SESSION_Y),
            type: 'worker_done',
            subject: 'Fixed',
            payload: JSON.stringify({
              taskId: sent.taskId,
              dispatchId: followUp,
              outcome: 'succeeded'
            })
          },
          { sessionId: SESSION_Y }
        )
      )
    )
    expect(done).toMatchObject({ lifecycle: { action: 'completed' } })
  })

  afterEach(async () => {
    resetForkWorkerTurns()
    await Promise.resolve()
    h.close()
    vi.restoreAllMocks()
  })

  /**
   * The closed chat was last used `ownAt` after the last report; the workspace was stamped at
   * `stampAt`. `turnAt`: the chat's pane started a turn then (the real turn hook), relative to the
   * last report. `status`: the workspace's board status.
   */
  async function cleanup(
    ownAt: number,
    stampAt: number,
    otherAt?: number,
    extra: { turnAt?: number; status?: string } = {}
  ) {
    const records = listWorkerWorkspaceRecords(h.db)
    const [record] = records
    expect(record.dispatches.map((entry) => entry.dispatchId).sort()).toEqual(
      [first, followUp].sort()
    )
    const finishedAt = Math.max(...record.dispatches.map((entry) => entry.finishedAtMs))
    if (extra.turnAt !== undefined) {
      for (const pane of new Set(record.dispatches.map((entry) => entry.paneKey))) {
        noteForkWorkerTurn(pane!, true, finishedAt + extra.turnAt)
        noteForkWorkerTurn(pane!, false, finishedAt + extra.turnAt + MINUTE)
      }
    }
    h.records.get(SESSION_Y)!.lastTurn = { state: 'settled', at: finishedAt + ownAt }
    if (otherAt !== undefined) {
      h.records.set(OTHER, {
        ...sessionRecord(OTHER),
        lastTurn: { state: 'settled', at: finishedAt + otherAt }
      })
    }
    const chats = [...h.records.values()].map((chat) => ({
      sessionId: chat.sessionId,
      workspaceId: chat.location.workspaceId,
      lastUsedAt: agentSessionRecordLastUsedAt(chat)
    }))
    // The chat is closed: nothing is open in the workspace.
    const ps = [{ worktreeId: WORKSPACE_X, liveTerminalCount: 0, agents: [] }]
    const sessionOfHandle = (handle: string) => chatSessionOf(handle, h.db)
    const lastActivityAt = finishedAt + stampAt
    const own = new Set([
      ...workspacesWithOnlyOwnIdleChats(ps, records, sessionOfHandle),
      ...workspacesLastUsedByOwnClosedChats(
        ps,
        records,
        sessionOfHandle,
        chats,
        () => lastActivityAt
      )
    ])
    const outcome = await runWorkerArchivePass(
      {
        settings: {},
        nowMs: finishedAt + 24 * 60 * MINUTE,
        records,
        ownIdleChatsOnly: own,
        worktree: () => ({
          id: WORKSPACE_X,
          name: 'tree-x',
          path: '/work/tree-x',
          branch: 'tree-x',
          createdAt: record.created.workerStartedAt - MINUTE,
          isPinned: false,
          ...(extra.status ? { workspaceStatus: extra.status } : {}),
          isMainWorktree: false,
          lastActivityAt
        }),
        turnStartedAt: forkWorkerTurnStartedAt,
        focused: new Set(),
        botOf: () => null,
        landing: async () => ({ dirtyFiles: 0, unlandedCommits: 0 }),
        remove: async () => undefined
      },
      { mode: 'manual', dryRun: true }
    )
    return outcome.rows
  }

  it('is removed when its own chat was the last use', async () => {
    expect(await cleanup(5 * MINUTE, 5 * MINUTE + 10_000)).toMatchObject([{ outcome: 'remove' }])
  })

  it('stays when another chat was used after the worker finished', async () => {
    expect(await cleanup(5 * MINUTE, 9 * MINUTE, 9 * MINUTE)).toMatchObject([
      { outcome: 'skip', reason: 'used-after-done' }
    ])
  })

  it('stays when the workspace was used after its own chat (a shell)', async () => {
    expect(await cleanup(5 * MINUTE, 30 * MINUTE)).toMatchObject([
      { outcome: 'skip', reason: 'used-after-done' }
    ])
  })

  // BAD-1269: the follow-up runs in the first Dispatch's chat, so its turn starts after the first
  // report. That turn is the worker's own work; only a turn after the newest report is use.
  describe('when the follow-up ran in the same chat', () => {
    beforeEach(() => {
      const [record] = listWorkerWorkspaceRecords(h.db)
      const byId = new Map(record.dispatches.map((entry) => [entry.dispatchId, entry]))
      expect(byId.get(followUp)!.finishedAtMs - byId.get(first)!.finishedAtMs).toBeGreaterThan(
        20 * MINUTE
      )
      // Each Dispatch has its own record, both in the one chat pane.
      expect(new Set(record.dispatches.map((entry) => entry.paneKey)).size).toBe(1)
      expect(record.dispatches.every((entry) => entry.paneKey !== null)).toBe(true)
    })

    it("is removed: the follow-up's own turn is not use after the first report", async () => {
      expect(await cleanup(0, 0, undefined, { turnAt: -10 * MINUTE })).toMatchObject([
        { outcome: 'remove' }
      ])
    })

    it('stays when its chat started a turn after the last report', async () => {
      expect(await cleanup(0, 0, undefined, { turnAt: 5 * MINUTE })).toMatchObject([
        { outcome: 'skip', reason: 'used-after-done' }
      ])
    })
  })

  // BAD-1269: a board status of In review is a keep mark for a card waiting on a deploy.
  it('stays while its board status is In review, and goes once it moves on', async () => {
    expect(await cleanup(5 * MINUTE, 5 * MINUTE, undefined, { status: 'in-review' })).toMatchObject(
      [{ outcome: 'skip', reason: 'in-review', canForce: true }]
    )
    expect(await cleanup(5 * MINUTE, 5 * MINUTE, undefined, { status: 'completed' })).toMatchObject(
      [{ outcome: 'remove' }]
    )
  })
})
