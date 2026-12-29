// Worker archive (FORK.md, BAD-669): one pass over the workspaces worker starts created. It turns
// the facts into a row per workspace (removed, or left with the reason) and removes those that
// are due. No runtime, Electron or git here: every dependency is injected, so each rule is
// tested with fakes. Never deletes a branch and never touches a workspace a worker did not create,
// except one whose parent is a bot's home (BAD-1303).
import {
  FORK_WORKER_ARCHIVE_REPORT_SLACK_MS,
  decideWorkerWorkspace,
  forkWorkerArchiveDelayMinutes,
  workerWorkspaceFinishedAt,
  type ForkWorkerArchiveStatus,
  type ForkWorkerCleanupRow,
  type WorkerArchiveVerdict,
  type WorkerWorkspaceLanding
} from '../../../shared/fork/worker-archive'
import { chatSessionOfPane } from './worker-archive-pane'
import type { ParentOwnedWorkspace } from './worker-archive-parent-bot'
import { settleWorkspace } from './worker-archive-settle'
import type { WorkerWorkspaceRecord } from './worker-archive-query'

/** Stock stamps whole seconds; a workspace made after the worker started reuses a path, not a worker. */
const CREATED_CLOCK_SLACK_MS = 1_000
/** Another client's activity stamp this soon after the report is not use of the worker. */
export const ACTIVITY_STAMP_SLACK_MS = 60_000

export type WorkerArchiveWorktree = {
  id: string
  name: string
  path: string
  branch: string | null
  baseRef?: string
  createdAt?: number
  isPinned: boolean
  /** BAD-1269: the board status id; `in-review` keeps the workspace. */
  workspaceStatus?: string
  isMainWorktree: boolean
  lastActivityAt: number
  /** Why git cannot be read here (another host's project, a folder): the workspace is left alone. */
  unsupported?: 'remote-project' | 'not-a-git-workspace'
}

export type WorkerArchiveBot = { id: string; name: string }

export type WorkerArchiveDeps = {
  settings: unknown
  nowMs: number
  records: readonly WorkerWorkspaceRecord[]
  worktree: (worktreeId: string) => WorkerArchiveWorktree | undefined
  /** When the agent in this pane last started a turn in this run. */
  turnStartedAt: (paneKey: string) => number | undefined
  /**
   * BAD-1055: workspaces where only the workers' own idle chats are open; BAD-1184: or nothing is
   * open and the workers' own chats, closed now, were its last use. Their activity is not use.
   */
  ownIdleChatsOnly?: ReadonlySet<string>
  /** Workspaces a window shows now. */
  focused: ReadonlySet<string>
  /** BAD-1303: workspaces no worker made whose parent is a bot's home. */
  parentOwned?: readonly ParentOwnedWorkspace[]
  /** BAD-1303: workspaces with an agent open; null when that could not be read. */
  agentsOpen?: ReadonlySet<string> | null
  /** BAD-2213: an agent moved to another workspace still works in this one's folder. */
  holdsMovedAgent?: (worktreeId: string) => boolean
  botOf: (record: WorkerWorkspaceRecord) => WorkerArchiveBot | null
  landing: (worktree: WorkerArchiveWorktree) => Promise<WorkerWorkspaceLanding>
  /**
   * Removes the checkout through `worktree rm`: terminals stopped, branch kept. `nested` names the
   * landed nested worktrees that go with it (BAD-1031).
   */
  remove: (
    worktree: WorkerArchiveWorktree,
    force: boolean,
    nested?: readonly string[]
  ) => Promise<void>
  /**
   * BAD-1031: bring the bases up to date (a fetch) before a blocked workspace is read again; false
   * when nothing was fetched. Asked at most once per workspace.
   */
  refreshBases?: (worktree: WorkerArchiveWorktree) => Promise<boolean>
}

export type WorkerArchiveOptions = {
  /** `auto` waits out the delay; `manual` acts on everything that is finished now. */
  mode: 'auto' | 'manual'
  /** Only workers a bot started: its name or id. */
  bot?: string
  dryRun: boolean
  /** Workspaces the user confirmed "Remove anyway" for. */
  force?: ReadonlySet<string>
  /** Act on these workspaces only. */
  only?: ReadonlySet<string>
  /** BAD-1031: workspaces another machine says a worker of `bot` made; they match `bot` too. */
  botWorktrees?: ReadonlySet<string>
}

export type WorkerArchiveOutcome = {
  rows: ForkWorkerCleanupRow[]
  /** The same workspaces as sidebar status: why each is still there. */
  status: ForkWorkerArchiveStatus[]
}

function sameBot(bot: WorkerArchiveBot | null, wanted: string): boolean {
  const needle = wanted.trim().toLowerCase()
  return bot !== null && (bot.id.toLowerCase() === needle || bot.name.toLowerCase() === needle)
}

/** The chat a pane belongs to (a follow-up may show it in another tab); the pane itself otherwise. */
function turnOwner(paneKey: string | null): string {
  return chatSessionOfPane(paneKey) ?? paneKey ?? ''
}

/**
 * BAD-1269: when each chat's newest dispatch finished. A follow-up Dispatch runs in the chat of the
 * one before it, so its turn is the worker's own work, not use after the earlier report.
 */
function lastFinishByChat(record: WorkerWorkspaceRecord): Map<string, number> {
  const found = new Map<string, number>()
  for (const dispatch of record.dispatches) {
    if (dispatch.paneKey) {
      const owner = turnOwner(dispatch.paneKey)
      found.set(owner, Math.max(found.get(owner) ?? 0, dispatch.finishedAtMs))
    }
  }
  return found
}

function usedAfterDone(
  deps: WorkerArchiveDeps,
  record: WorkerWorkspaceRecord,
  worktree: WorkerArchiveWorktree,
  finishedAtMs: number
): boolean {
  if (deps.holdsMovedAgent?.(worktree.id)) {
    return true
  }
  const lastFinish = lastFinishByChat(record)
  for (const dispatch of record.dispatches) {
    const turnAt = dispatch.paneKey ? deps.turnStartedAt(dispatch.paneKey) : undefined
    if (
      turnAt !== undefined &&
      turnAt >
        (lastFinish.get(turnOwner(dispatch.paneKey)) ?? dispatch.finishedAtMs) +
          FORK_WORKER_ARCHIVE_REPORT_SLACK_MS
    ) {
      return true
    }
  }
  return (
    deps.ownIdleChatsOnly?.has(worktree.id) !== true &&
    worktree.lastActivityAt > finishedAtMs + ACTIVITY_STAMP_SLACK_MS
  )
}

/** BAD-1314: the agents of a bot's finished workers, so a guard elsewhere knows them as its own. */
function finishedWorkerAgents(
  record: WorkerWorkspaceRecord,
  bot: WorkerArchiveBot | null
): string[] | undefined {
  if (!bot) {
    return undefined
  }
  const agents = new Set<string>()
  for (const dispatch of record.dispatches) {
    if (dispatch.state !== 'succeeded' && dispatch.state !== 'failed') {
      continue
    }
    for (const name of [dispatch.terminalHandle, dispatch.paneKey]) {
      if (name) {
        agents.add(name)
      }
    }
    const session = dispatch.paneKey ? chatSessionOfPane(dispatch.paneKey) : null
    if (session) {
      agents.add(`structured-agent-session-${session}`)
    }
  }
  return [...agents]
}

export async function runWorkerArchivePass(
  deps: WorkerArchiveDeps,
  options: WorkerArchiveOptions
): Promise<WorkerArchiveOutcome> {
  const delayMs = forkWorkerArchiveDelayMinutes(deps.settings) * 60_000
  const outcome: WorkerArchiveOutcome = { rows: [], status: [] }
  const seen = new Set<string>()
  for (const record of deps.records) {
    seen.add(record.worktreeId)
    const worktree = deps.worktree(record.worktreeId)
    if (!worktree || worktree.isMainWorktree) {
      continue
    }
    // A workspace made later at the same path is the user's, not the worker's.
    if (
      worktree.createdAt === undefined ||
      worktree.createdAt >= record.created.workerStartedAt + CREATED_CLOCK_SLACK_MS
    ) {
      continue
    }
    if (options.only && !options.only.has(worktree.id)) {
      continue
    }
    const own = deps.botOf(record)
    const named = options.botWorktrees?.has(worktree.id) === true
    if (options.bot !== undefined && !sameBot(own, options.bot) && !named) {
      continue
    }
    const bot = own ?? (named && options.bot ? { id: options.bot, name: options.bot } : null)
    const finishedAtMs = workerWorkspaceFinishedAt(record)
    await settleWorkspace(
      deps,
      options,
      outcome,
      worktree,
      { botName: bot?.name ?? null, finishedAtMs, workerAgents: finishedWorkerAgents(record, bot) },
      () =>
        decideWorkerWorkspace({
          facts: {
            dispatches: record.dispatches,
            pinned: worktree.isPinned,
            inReview: worktree.workspaceStatus === 'in-review',
            usedAfterDone: usedAfterDone(deps, record, worktree, finishedAtMs),
            focused: deps.focused.has(worktree.id)
          },
          nowMs: deps.nowMs,
          delayMs,
          ignoreDelay: options.mode === 'manual',
          readLanding: () => readLanding(deps, worktree)
        })
    )
  }
  for (const owned of deps.parentOwned ?? []) {
    const worktree = seen.has(owned.worktreeId) ? undefined : deps.worktree(owned.worktreeId)
    if (
      !worktree ||
      worktree.isMainWorktree ||
      // Not a worker's: a workspace git cannot read here is left out, not listed as held.
      worktree.unsupported ||
      (options.only && !options.only.has(worktree.id)) ||
      (options.bot !== undefined &&
        !sameBot({ id: owned.botName, name: owned.botName }, options.bot))
    ) {
      continue
    }
    const finishedAtMs = Math.max(worktree.createdAt ?? 0, worktree.lastActivityAt)
    await settleWorkspace(
      deps,
      options,
      outcome,
      worktree,
      { botName: owned.botName, finishedAtMs, parentHome: true },
      () => decideParentOwnedWorkspace(deps, options, worktree, finishedAtMs, delayMs)
    )
  }
  return outcome
}

/**
 * BAD-1303: a workspace under a bot home that no worker made is finished when no agent is open in
 * it (unreadable counts as open) and its last activity is the delay old; the rest is the worker rules.
 */
async function decideParentOwnedWorkspace(
  deps: WorkerArchiveDeps,
  options: WorkerArchiveOptions,
  worktree: WorkerArchiveWorktree,
  finishedAtMs: number,
  delayMs: number
): Promise<WorkerArchiveVerdict> {
  if (
    deps.agentsOpen == null ||
    deps.agentsOpen.has(worktree.id) ||
    deps.holdsMovedAgent?.(worktree.id)
  ) {
    return { kind: 'hold', reason: 'agent-open' }
  }
  // A manual cleanup waives the delay, not the minute an agent takes to start in a new workspace.
  if (options.mode === 'manual' && deps.nowMs < finishedAtMs + ACTIVITY_STAMP_SLACK_MS) {
    return { kind: 'wait', dueAtMs: finishedAtMs + ACTIVITY_STAMP_SLACK_MS }
  }
  return decideWorkerWorkspace({
    facts: {
      dispatches: [{ state: 'succeeded', finishedAtMs, keptOpen: false, takenOver: false }],
      pinned: worktree.isPinned,
      inReview: worktree.workspaceStatus === 'in-review',
      usedAfterDone: false,
      focused: deps.focused.has(worktree.id)
    },
    nowMs: deps.nowMs,
    delayMs,
    ignoreDelay: options.mode === 'manual',
    readLanding: () => readLanding(deps, worktree)
  })
}

const UNREADABLE: WorkerWorkspaceLanding = { dirtyFiles: null, unlandedCommits: null }

/** The landing, read again once after a fetch when it blocks the removal (BAD-1031). */
async function readLanding(
  deps: WorkerArchiveDeps,
  worktree: WorkerArchiveWorktree
): Promise<WorkerWorkspaceLanding> {
  const landing = await deps.landing(worktree).catch(() => UNREADABLE)
  const blocked = landing.dirtyFiles !== 0 || landing.unlandedCommits !== 0
  if (!blocked || !deps.refreshBases || !(await deps.refreshBases(worktree).catch(() => false))) {
    return landing
  }
  return deps.landing(worktree).catch(() => UNREADABLE)
}
