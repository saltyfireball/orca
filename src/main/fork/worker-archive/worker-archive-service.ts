// Worker archive (FORK.md, BAD-669): the archive pass and the terminal stop wired to this
// process's runtime, store and git. One hook inside installForkWorkerCleanup starts the timer;
// the desktop, `orca serve` and orcad all run it for their own workspaces. A manual cleanup
// (fork.workerCleanup.run) runs the same pass with the delay waived.
import { appLostWorkGit } from '../lost-work/lost-work-app-git'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../../shared/worktree/id'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeWorktreeRecord } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  forkWorkerArchiveEnabled,
  forkWorkerTerminalStopMinutes,
  type ForkWorkerArchiveStatus,
  type ForkWorkerCleanupResult,
  type ForkWorkerCleanupRow,
  type WorkerWorkspaceLanding
} from '../../../shared/fork/worker-archive'
import type { ForkWorkerCleanupItem } from '../../../shared/fork/worker-cleanup'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { queueWorkspaceDelete } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { LostWorkGit } from '../lost-work/lost-work-git'
import { startForkBackoffTimer } from '../fork-backoff-timer'
import { readAutoWorkerArchiveLanding } from './worker-archive-auto-landing'
import { forkWorkerTurnStartedAt } from '../worker-cleanup/worker-cleanup-activity'
import { listWorkerCleanupCandidates } from '../worker-cleanup/worker-cleanup-query'
import { chatSessionOf, closeThroughStockRelease } from '../worker-cleanup/worker-cleanup-release'
import {
  workspacesLastUsedByOwnClosedChats,
  workspacesWithOnlyOwnIdleChats
} from './worker-archive-own-session'
import { peekOpenedAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-slot'
import { agentSessionRecordLastUsedAt } from '../../runtime/agent-session/records/agent-session-record-forget'
import { publishWorkerCleanup, rememberNotice } from '../worker-cleanup/worker-cleanup-notices'
import { installForkBotChatAutoClose } from '../bot-chat-close/bot-chat-auto-close-service'
import { installForkAutomationRunAutoClose } from '../automation-run-close/automation-run-auto-close-service'
import { forkFiledAgentFolders, forkHoldsMovedAgent } from '../moved-agents/moved-agent-folders'
import { forkFocusedWorkspaces } from './worker-archive-activity'
import {
  runWorkerArchivePass,
  type WorkerArchiveDeps,
  type WorkerArchiveWorktree
} from './worker-archive-cleanup'
import { readWorkerArchiveLanding, refreshBasesOncePerProject } from './worker-archive-git'
import { listWorkerWorkspaceRecords } from './worker-archive-query'
import { makeBotOf } from './worker-archive-bot'
import { parentOwnedFacts } from './worker-archive-parent-bot'
import { announceForkBotHomes } from './worker-archive-bot-homes-announce'
import { removeRegisteredNestedWorktrees, removeWithLandedNested } from './worker-archive-nested'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import type { WorkerCleanupGh } from '../worker-cleanup/worker-cleanup-git'
import { pickWorkerTerminalsToStop } from './worker-archive-terminal-stop'

export const FORK_WORKER_ARCHIVE_SWEEP_MS = 60_000
export const FORK_WORKER_ARCHIVE_IDLE_SWEEP_MS = 5 * 60_000

/** What the sweep needs of a runtime; the real one is an OrcaRuntimeService. */
type ArchiveRuntime = OrcaRuntimeService

const git: LostWorkGit = appLostWorkGit('worker-archive')
const gh: WorkerCleanupGh = async (args, options) =>
  (await ghExecFileAsync(args, { cwd: options.cwd, signal: options.signal })).stdout

function isArchiveRuntime(runtime: unknown): runtime is ArchiveRuntime {
  // The hook receives the runtime through a narrower type; the real one has these methods.
  const parts = (runtime as Partial<ArchiveRuntime> | null | undefined)?.parts
  return (
    typeof parts?.catalog?.listManagedWorktrees === 'function' &&
    typeof parts.workspaces?.removeManagedWorktree === 'function'
  )
}

function worktreeView(
  record: RuntimeWorktreeRecord,
  repos: readonly Repo[]
): WorkerArchiveWorktree {
  const repo = repos.find((entry) => entry.id === record.repoId)
  const unsupported = !repo
    ? ('not-a-git-workspace' as const)
    : isFolderRepo(repo)
      ? ('not-a-git-workspace' as const)
      : getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID
        ? ('remote-project' as const)
        : undefined
  return {
    id: record.id,
    name: record.displayName,
    path: record.path,
    branch: record.branch ? record.branch.replace(/^refs\/heads\//, '') : null,
    ...(record.baseRef ? { baseRef: record.baseRef } : {}),
    ...(record.createdAt !== undefined ? { createdAt: record.createdAt } : {}),
    isPinned: record.isPinned === true,
    ...(record.workspaceStatus ? { workspaceStatus: record.workspaceStatus } : {}),
    isMainWorktree: record.isMainWorktree === true,
    lastActivityAt: record.lastActivityAt ?? 0,
    ...(unsupported ? { unsupported } : {})
  }
}

async function buildDeps(
  runtime: ArchiveRuntime,
  settings: unknown,
  mode: 'auto' | 'manual'
): Promise<WorkerArchiveDeps> {
  const store = runtime.parts.host.requireStore?.()
  const repos = store?.getRepos() ?? []
  const listed = await runtime.parts.catalog.listManagedWorktrees(
    undefined,
    Number.MAX_SAFE_INTEGER
  )
  const byId = new Map(listed.worktrees.map((entry) => [entry.id, entry]))
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const records = listWorkerWorkspaceRecords(db)
  const filedFolders = forkFiledAgentFolders(store)
  const ps = await runtime.parts.overview
    .getWorktreePs(Number.MAX_SAFE_INTEGER, true, false)
    .catch(() => null)
  return {
    settings,
    nowMs: Date.now(),
    records,
    ownIdleChatsOnly: ownIdleChatWorkspaces(
      runtime,
      ps,
      records,
      (id) => byId.get(id)?.lastActivityAt
    ),
    ...parentOwnedFacts(store, db, ps),
    worktree: (id) => {
      const record = byId.get(id)
      return record ? worktreeView(record, repos) : undefined
    },
    turnStartedAt: forkWorkerTurnStartedAt,
    focused: forkFocusedWorkspaces(),
    holdsMovedAgent: (worktreeId) => forkHoldsMovedAgent(worktreeId, filedFolders),
    botOf: makeBotOf(runtime),
    // The timer pass stays offline; gh and a fetch are for the cleanup someone asked for.
    // BAD-1190: the timer pass reuses a held workspace's reading (see worker-archive-auto-landing).
    landing: (worktree) => {
      const read = (): Promise<WorkerWorkspaceLanding> =>
        readWorkerArchiveLanding(git, worktree.path, worktree.baseRef, undefined, {
          gh: mode === 'manual' ? gh : null
        })
      return mode === 'manual' ? read() : readAutoWorkerArchiveLanding(worktree, read)
    },
    ...(mode === 'manual' ? { refreshBases: refreshBasesOncePerProject(git) } : {}),
    remove: async (worktree, force, landedNested = []) => {
      const nested = await removeRegisteredNestedWorktrees(git, worktree.path, landedNested)
      const selector = `id:${worktree.id}`
      const parsed = splitWorktreeId(worktree.id)
      const repo = parsed ? repos.find((entry) => entry.id === parsed.repoId) : undefined
      const hostId = repo ? getRepoExecutionHostId(repo) : undefined
      // The same path as `orca worktree rm`: terminals stopped, checkout removed, branch kept.
      const removalHostId = hostId === LOCAL_EXECUTION_HOST_ID ? undefined : hostId
      await queueWorkspaceDelete(
        runtime,
        selector,
        removalHostId,
        { deleteBranch: false, force },
        () => runtime.parts.workspaces.resolveWorktreeRemovalTarget(selector, removalHostId),
        (target, removal) =>
          nested.length > 0
            ? removeWithLandedNested(
                runtime.parts.workspaceRemoval.nestedWorktreeRemoval,
                selector,
                nested,
                {
                  ...removal,
                  resolvedTarget: target,
                  waitForBackgroundRemoval: true
                }
              )
            : runtime.parts.workspaces.removeManagedWorktree(selector, {
                ...removal,
                resolvedTarget: target,
                waitForBackgroundRemoval: true
              })
      )
    }
  }
}

/** BAD-1055, BAD-1184: read once per pass; a workspace whose rows cannot be read keeps the activity rule. */
function ownIdleChatWorkspaces(
  runtime: ArchiveRuntime,
  ps: Awaited<ReturnType<ArchiveRuntime['parts']['overview']['getWorktreePs']>> | null,
  records: Parameters<typeof workspacesWithOnlyOwnIdleChats>[1],
  stampOf: (worktreeId: string) => number | undefined
): Set<string> {
  if (!ps) {
    return new Set()
  }
  try {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const sessionOfHandle = (handle: string) => chatSessionOf(handle, db)
    const chats = (peekOpenedAgentSessionRecordStore()?.listRecords() ?? []).map((chat) => ({
      sessionId: chat.sessionId,
      workspaceId: chat.location.workspaceId,
      lastUsedAt: agentSessionRecordLastUsedAt(chat)
    }))
    return new Set([
      ...workspacesWithOnlyOwnIdleChats(ps.worktrees, records, sessionOfHandle),
      ...workspacesLastUsedByOwnClosedChats(ps.worktrees, records, sessionOfHandle, chats, stampOf)
    ])
  } catch {
    return new Set()
  }
}

function settingsOf(runtime: ArchiveRuntime): unknown {
  try {
    return runtime.parts.host.requireStore?.().getSettings()
  } catch {
    return undefined
  }
}

/** Why each held workspace is still there, from the last pass; read by fork.workerCleanup.status. */
let lastStatus: ForkWorkerArchiveStatus[] = []

export function readForkWorkerArchiveStatus(): ForkWorkerArchiveStatus[] {
  return lastStatus
}

/**
 * The manual cleanup: every finished worker workspace now, the delay waived. A dry run only
 * lists. `force` names the workspaces the user confirmed "Remove anyway" for.
 */
export async function runForkWorkerCleanupLocal(
  runtime: unknown,
  params: {
    bot?: string
    dryRun: boolean
    force?: readonly string[]
    only?: readonly string[]
    botWorktrees?: readonly string[]
  }
): Promise<ForkWorkerCleanupResult> {
  if (!isArchiveRuntime(runtime)) {
    return { dryRun: params.dryRun, enabled: false, rows: [], servers: [] }
  }
  const settings = settingsOf(runtime)
  const deps = await buildDeps(runtime, settings, 'manual')
  const outcome = await runWorkerArchivePass(deps, {
    mode: 'manual',
    ...(params.botWorktrees ? { botWorktrees: new Set(params.botWorktrees) } : {}),
    ...(params.bot !== undefined ? { bot: params.bot } : {}),
    dryRun: params.dryRun,
    force: new Set(params.force ?? []),
    ...(params.only ? { only: new Set(params.only) } : {})
  })
  if (!params.dryRun && params.bot === undefined) {
    lastStatus = outcome.status
  }
  return {
    dryRun: params.dryRun,
    enabled: forkWorkerArchiveEnabled(settings),
    rows: outcome.rows,
    servers: []
  }
}

type Installed = { runtime: ArchiveRuntime; running: boolean }
let installed: Installed | null = null
let stopTimer: (() => void) | null = null

/** Hook (from installForkWorkerCleanup): starts the archive timer for this runtime. */
export function installForkWorkerArchive(runtime: unknown): void {
  if (!isArchiveRuntime(runtime) || installed?.runtime === runtime) {
    return
  }
  installed = { runtime, running: false }
  installForkBotChatAutoClose(runtime)
  installForkAutomationRunAutoClose(runtime)
  stopTimer ??= startForkBackoffTimer({
    run: sweepForkWorkerArchive,
    baseMs: FORK_WORKER_ARCHIVE_SWEEP_MS,
    maxMs: FORK_WORKER_ARCHIVE_IDLE_SWEEP_MS
  })
}

function describeRows(rows: readonly ForkWorkerCleanupRow[]): string {
  return rows.map((row) => `${row.name}:${row.outcome}`).join(', ')
}

/** One timer tick; resolves false while the setting is off so the timer backs off. */
export async function sweepForkWorkerArchive(): Promise<boolean> {
  const state = installed
  if (!state || state.running) {
    return true
  }
  announceForkBotHomes(state.runtime)
  const settings = settingsOf(state.runtime)
  if (!forkWorkerArchiveEnabled(settings)) {
    lastStatus = []
    return false
  }
  state.running = true
  try {
    await stopIdleTerminals(state.runtime, settings)
    const deps = await buildDeps(state.runtime, settings, 'auto')
    const { rows, status } = await runWorkerArchivePass(deps, {
      mode: 'auto',
      dryRun: false
    })
    lastStatus = status
    const failed = rows.filter((row) => row.outcome === 'failed')
    if (failed.length > 0) {
      console.warn('[fork worker archive] could not remove', describeRows(failed))
    }
  } catch (error) {
    console.warn('[fork worker archive] sweep failed', error)
  } finally {
    state.running = false
  }
  return true
}

async function stopIdleTerminals(runtime: ArchiveRuntime, settings: unknown): Promise<void> {
  const db: OrchestrationDb = runtime.parts.orchestration.getOrchestrationDb()
  const due = pickWorkerTerminalsToStop({
    nowMs: Date.now(),
    stopAfterMs: forkWorkerTerminalStopMinutes(settings) * 60_000,
    candidates: listWorkerCleanupCandidates(db, 0),
    inTurn: (candidate) =>
      runtime.parts.workers.isWorkerAgentInTurn({
        pane_key: candidate.paneKey,
        terminal_handle: candidate.terminalHandle
      }),
    turnStartedAt: forkWorkerTurnStartedAt
  })
  if (due.length === 0) {
    return
  }
  const items: ForkWorkerCleanupItem[] = await closeThroughStockRelease(runtime, db, due)
  if (items.length > 0) {
    publishWorkerCleanup(rememberNotice(items))
  }
}
