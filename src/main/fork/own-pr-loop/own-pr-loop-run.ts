// Own pull request loop limit (BAD-819, FORK.md "Own pull request loop limit"): the run hook
// connector-cloud-install.ts calls for each trigger delivery, bound to this host's runtime and store.
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { ConnectorDelivery } from '../../../shared/connectors/connector-cloud-contract'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { unknownField } from '../../../shared/fork/unknown-field'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { notifyForkInboxSourceChanged } from '../idle-recovery/idle-recovery-sources'
import { runOwnPrLoopGuarded, skipOutsideStart, type OwnPrLoopDeps } from './own-pr-loop-guard'
import { installOwnPrLoopInbox, ownPrLoopReleasedAt } from './own-pr-loop-inbox'
import { latestCiStarts } from './ci-fix-loop-guard'
import {
  commitMadeInWorktrees,
  commitsMadeIn,
  ghLastCiPassAt,
  gitFolderLacks,
  gitFolderOf
} from './ci-fix-loop-host'
import { ciRunCommitsOf, noteCiRunCommits, setCiRunCallWatcher } from './ci-run-commits'
import { readChatCommitDirs, type ChatCommitDirs } from './run-chat-commit-dirs'

type TriggerDelivery = Extract<ConnectorDelivery, { kind: 'trigger' }>
// A run's newest workers; the one that opened the pull request is among them.
const RUN_WORKERS_READ = 20

export type OwnPrLoopHost = {
  runtime: Pick<OrcaRuntimeService, 'runAutomationForEvent' | 'getOrchestrationDb'> & {
    parts: {
      catalog: {
        showManagedTerminalWorkspace(
          worktreeSelector: string
        ): Promise<{ branch?: string | null; path?: string }>
      }
    }
  }
  store: OwnPrLoopDeps['store'] & {
    listAutomations(): readonly Pick<Automation, 'id' | 'name' | 'on'>[]
    getAllWorktreeMeta(): Readonly<Record<string, object>>
    getFolderWorkspace?(id: string): object | undefined
  }
  userDataPath: string
}

/** The worktrees on this host a run's work is in: its own workspace when that is a worktree, and
 *  those of the workers its chat started. `unknown` when a worker is on a paired server, whose
 *  worktree id names that server's worktree, not one here. */
export function runWorktrees(
  db: OrchestrationDb,
  run: Pick<AutomationRun, 'workspaceId' | 'chatSessionId'>
): { worktrees: Set<string>; unknown: boolean } {
  const worktrees = new Set<string>()
  let unknown = false
  if (run.workspaceId && splitWorktreeId(run.workspaceId)) {
    worktrees.add(run.workspaceId)
  }
  if (run.chatSessionId) {
    const ids = db.dispatches.listDispatchIdsCreatedBySession(run.chatSessionId, RUN_WORKERS_READ)
    for (const row of ids.length > 0
      ? db.terminalListing.listWorkerTerminalResources({ dispatchIds: ids })
      : []) {
      if (db.federatedDispatches.getFederatedDispatch(row.dispatchId)) {
        unknown = true
      } else if (row.worktreeId) {
        worktrees.add(row.worktreeId)
      }
    }
  }
  return { worktrees, unknown }
}

/** BAD-2098: the worktrees on this host the run's chat made with `orca worktree create`. */
function chatMadeWorktrees(host: OwnPrLoopHost, run: Pick<AutomationRun, 'chatSessionId'>) {
  if (!run.chatSessionId) {
    return []
  }
  const rootOf = createChatOrcaSessionIdResolver()
  const chat = rootOf(run.chatSessionId)
  return Object.entries(host.store.getAllWorktreeMeta()).flatMap(([worktreeId, meta]) => {
    const owner = unknownField(meta, 'botOwner')
    const origin = unknownField(owner, 'originChatSessionId')
    return unknownField(owner, 'how') === 'created' &&
      typeof origin === 'string' &&
      rootOf(origin) === chat
      ? [worktreeId]
      : []
  })
}

/** BAD-2098: the folders a chat of the run made commits in since the run began; null when the chat
 *  cannot be read. `home` is where its shell began. */
async function commitDirsOfChat(
  run: AutomationRun,
  sessionId: string,
  home: string | null
): Promise<ChatCommitDirs | null> {
  const sessions = getStructuredAgentSessionHost()
  return sessions
    ? await readChatCommitDirs(sessions, sessionId, run.createdAt, home).catch(() => null)
    : null
}

async function chatCommitDirs(host: OwnPrLoopHost, run: AutomationRun): Promise<ChatCommitDirs> {
  if (!run.chatSessionId) {
    return { dirs: new Set(), unknown: false }
  }
  const place = run.workspaceId ? parseWorkspaceKey(run.workspaceId) : null
  const home =
    place?.type === 'folder'
      ? unknownField(host.store.getFolderWorkspace?.(place.folderWorkspaceId), 'folderPath')
      : run.workspaceId && splitWorktreeId(run.workspaceId)?.worktreePath
  const read = await commitDirsOfChat(
    run,
    run.chatSessionId,
    typeof home === 'string' && home ? home : null
  )
  return read ?? { dirs: new Set(), unknown: true }
}

/** BAD-2118: the chats on this host of the workers the run's chat started, and each one's worktree. */
function workerChats(db: OrchestrationDb, run: Pick<AutomationRun, 'chatSessionId'>) {
  const ids = run.chatSessionId
    ? db.dispatches.listDispatchIdsCreatedBySession(run.chatSessionId, RUN_WORKERS_READ)
    : []
  return (
    ids.length > 0 ? db.terminalListing.listWorkerTerminalResources({ dispatchIds: ids }) : []
  ).flatMap(({ dispatchId, worktreeId }) => {
    const sessionId = db.federatedDispatches.getFederatedDispatch(dispatchId)
      ? null
      : db.dispatches.getDispatchContextById(dispatchId)?.assignee_orca_session_id
    const home = (worktreeId && splitWorktreeId(worktreeId)?.worktreePath) || null
    return sessionId ? [{ sessionId, home }] : []
  })
}

type RunFolders = {
  paths: Set<string>
  /** Worktrees of the run this host no longer lists. */
  gone: string[]
  /** Some of its work is in a folder nothing names. */
  unknown: boolean
}

/** Every folder on this host the run's work is in: its worktrees and its workers', its chat's own
 *  (BAD-2098), and those a worker's chat made commits in (BAD-2118). */
async function runFolders(host: OwnPrLoopHost, run: AutomationRun): Promise<RunFolders> {
  const db = host.runtime.getOrchestrationDb()
  const { worktrees, unknown } = runWorktrees(db, run)
  const chat = await chatCommitDirs(host, run)
  const folders: RunFolders = {
    paths: new Set(chat.dirs),
    gone: [],
    unknown: unknown || chat.unknown
  }
  for (const worktreeId of new Set([...worktrees, ...chatMadeWorktrees(host, run)])) {
    const workspace = await host.runtime.parts.catalog
      .showManagedTerminalWorkspace(`id:${worktreeId}`)
      .catch(() => null)
    if (workspace?.path) {
      folders.paths.add(workspace.path)
    } else {
      folders.gone.push(splitWorktreeId(worktreeId)?.worktreePath ?? worktreeId)
    }
  }
  // A worker's chat that cannot be read adds nothing: its worktree above is still read.
  const workers = await Promise.all(
    workerChats(db, run).map(({ sessionId, home }) => commitDirsOfChat(run, sessionId, home))
  )
  for (const worker of workers) {
    for (const dir of worker?.dirs ?? []) {
      folders.paths.add(dir)
    }
    folders.unknown ||= worker?.unknown === true
  }
  return folders
}

/** BAD-2052: whether the run's work made the commit; null when it cannot be told. BAD-2118: a
 *  worktree that is gone is answered by what was noted of it while the run worked. */
async function runMadeCommit(
  host: OwnPrLoopHost,
  run: AutomationRun,
  sha: string
): Promise<boolean | null> {
  const noted = await ciRunCommitsOf(run.id)
  if (noted?.commits.includes(sha)) {
    return true
  }
  const { paths, gone, unknown } = await runFolders(host, run)
  const read = new Set([...paths, ...Object.keys(noted?.repos ?? {})])
  const { made, unread } = await commitMadeInWorktrees(read, sha)
  if (made) {
    return true
  }
  if (unknown || read.size + gone.length === 0) {
    return null
  }
  for (const path of new Set([...gone, ...unread])) {
    const gitFolder = noted?.repos[path]
    if (!gitFolder || !(await gitFolderLacks(gitFolder, sha))) {
      return null
    }
  }
  return false
}

/** BAD-2118: notes the commits of the CI run this chat works for, if it does: the newest start of a
 *  `github.ci_failed` rule on a branch, whose commit the next failure there is compared with. */
async function noteCommitsOfChat(host: OwnPrLoopHost, sessionId: string): Promise<void> {
  const rules = host.store
    .listAutomations()
    .filter(({ on }) => on?.some((rule) => rule.source === 'github' && rule.event === 'ci_failed'))
  const runs = rules.flatMap(({ id }) => latestCiStarts(host.store.listAutomationRuns(id)))
  if (runs.length === 0) {
    return
  }
  const db = host.runtime.getOrchestrationDb()
  const rootOf = createChatOrcaSessionIdResolver()
  const chat = rootOf(sessionId)
  for (const run of runs) {
    const chats = [run.chatSessionId, ...workerChats(db, run).map((worker) => worker.sessionId)]
    if (!chats.some((id) => id && rootOf(id) === chat)) {
      continue
    }
    const commits: string[] = []
    const repos: Record<string, string> = {}
    for (const path of (await runFolders(host, run)).paths) {
      const gitFolder = await gitFolderOf(path)
      if (gitFolder) {
        repos[path] = gitFolder
        commits.push(...((await commitsMadeIn(path)) ?? []))
      }
    }
    await noteCiRunCommits(run.id, { commits, repos })
  }
}

let installedFor: object | null = null

/** Lists this host's stopped automations in the Decision inbox, and notes the commits CI runs make
 *  (once per store). */
export function installOwnPrLoop(host: OwnPrLoopHost): void {
  installOwnPrLoopInbox(host.store, host.userDataPath)
  if (installedFor === host.store) {
    return
  }
  installedFor = host.store
  // One read at a time for each chat, and one more when it made calls meanwhile.
  const reading = new Map<string, { again: boolean }>()
  setCiRunCallWatcher((sessionId) => {
    const current = reading.get(sessionId)
    if (current) {
      current.again = true
      return
    }
    const state = { again: true }
    reading.set(sessionId, state)
    void (async () => {
      while (state.again) {
        state.again = false
        await noteCommitsOfChat(host, sessionId)
      }
    })()
      .catch((error: unknown) =>
        console.warn("[fork ci loop] could not note a run's commits", error)
      )
      .finally(() => reading.delete(sessionId))
  })
}

function hostDeps(host: OwnPrLoopHost): OwnPrLoopDeps {
  const { runtime, store } = host
  return {
    store,
    runBranches: async (run) => {
      const { worktrees, unknown } = runWorktrees(runtime.getOrchestrationDb(), run)
      let unread = unknown
      const branches: string[] = []
      for (const worktreeId of worktrees) {
        const workspace = await runtime.parts.catalog
          .showManagedTerminalWorkspace(`id:${worktreeId}`)
          .catch(() => null)
        if (workspace?.branch) {
          branches.push(workspace.branch)
        } else if (!workspace) {
          unread = true
        }
      }
      // Cannot tell which run opened it: only the window cap holds.
      return branches.length === 0 && unread ? null : branches
    },
    runMadeCommit: (run, failure) => runMadeCommit(host, run, failure.headSha),
    lastPassAt: ghLastCiPassAt,
    runForEvent: (id, event, gate) => runtime.runAutomationForEvent(id, event, gate),
    stopped: notifyForkInboxSourceChanged,
    releasedAt: (automationId) => ownPrLoopReleasedAt(host.userDataPath, automationId)
  }
}

/** The run a trigger delivery's event starts, through the own pull request loop limit, and the
 *  skipped run an outsider's pull request event is kept as (BAD-2001). */
export function forkOwnPrLoopRun(
  host: OwnPrLoopHost,
  delivery: TriggerDelivery
): {
  run: (automationId: string, event: AutomationRunEvent) => Promise<AutomationRun | null>
  skipped: (
    automationId: string,
    event: AutomationRunEvent,
    reason: string
  ) => Promise<AutomationRun | null>
} {
  const deps = hostDeps(host)
  return {
    run: (automationId, event) => runOwnPrLoopGuarded(deps, automationId, event, delivery),
    skipped: (automationId, event, reason) => skipOutsideStart(deps, automationId, event, reason)
  }
}
