// Branch clashes (FORK.md, SLRM-2394): this host's own report, over its local git projects. The
// desktop and every paired server answer `fork.clashes.local` with it. No Electron here: orcad runs
// it too.
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { appLostWorkGit } from '../lost-work/lost-work-app-git'
import { listRepoWorktreeGraph } from '../../workspaces/catalog/repo-worktrees'
import { resolveWorkspaceCleanupRepoGitRoute } from '../../workspaces/cleanup/scan/workspace-cleanup-git-route'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  withWorkspaceCleanupTimeout
} from '../../workspaces/cleanup/scan/workspace-cleanup-scan-primitives'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import {
  forkClashRepoMatches,
  readForkBranchClashConfig,
  type ForkClashHostReport
} from '../../../shared/fork/branch-clashes'
import { resolveLostWorkSettings, type LostWorkSettings } from '../../../shared/fork/lost-work'
import type { LostWorkGit } from '../lost-work/lost-work-git'
import {
  ForkClashCache,
  scanClashRepo,
  type ClashRepo,
  type ClashScanDeps
} from './branch-clashes-git'
import { ClashRepoFactsCache } from './branch-clashes-repo-facts'
import { ClashStatusCache, type ClashActivityReader } from './branch-clashes-status-cache'

const REPO_CONCURRENCY = 2

const git: LostWorkGit = appLostWorkGit('branch-clashes')

const cache = new ForkClashCache()
const repoFacts = new ClashRepoFactsCache()
const statusCache = new ClashStatusCache()
/** Scans running now, by project; a caller asking for the same one joins it. */
const inFlight = new Map<string, Promise<ForkClashHostReport>>()

/** This host's terminals: the workspace each runs in and when it last printed. */
export type ClashTerminals = () =>
  | Iterable<{ readonly worktreeId: string; readonly lastOutputAt: number | null }>
  | undefined

/** A workspace's activity from its record's stamps and its terminals' output (BAD-1418). */
export function clashActivityReader(
  store: RuntimeStore,
  terminals: ClashTerminals
): ClashActivityReader {
  // One pass over the terminals per check, not one per worktree.
  let outputByWorktree: Map<string, number> | null = null
  return (worktreeId) => {
    if (!outputByWorktree) {
      outputByWorktree = new Map()
      for (const pty of terminals() ?? []) {
        const at = pty.lastOutputAt ?? 0
        if (at > (outputByWorktree.get(pty.worktreeId) ?? 0)) {
          outputByWorktree.set(pty.worktreeId, at)
        }
      }
    }
    const meta = store.getWorktreeMetaForHost
      ? store.getWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
      : store.getWorktreeMeta(worktreeId)
    return {
      stamp: [
        meta?.lastActivityAt ?? 0,
        meta?.lastTerminalUseAt ?? 0,
        meta?.smartTier ?? '',
        meta?.smartAt ?? 0
      ].join('|'),
      busy: meta?.smartTier === 'working',
      outputAt: outputByWorktree.get(worktreeId) ?? null
    }
  }
}

/** Without `terminals` nothing tells an idle worktree from a busy one, so `status` runs each check. */
export function forkClashStoreDeps(store: RuntimeStore, terminals?: ClashTerminals): ClashScanDeps {
  return {
    git,
    repoFacts,
    ...(terminals ? { statusCache, activity: clashActivityReader(store, terminals) } : {}),
    // The check lists only once its own repo facts moved, so it reads git, never the shared catalog
    // that upstream v1.4.290 serves cleanup from (#56368), which can still hold the old heads.
    listWorktrees: async (clashRepo, signal) => {
      const repo = store.getRepos().find((entry) => entry.id === clashRepo.id)
      if (!repo || resolveWorkspaceCleanupRepoGitRoute(repo).kind === 'ssh') {
        return []
      }
      const options = getLocalProjectWorktreeGitOptions(store, repo)
      return withWorkspaceCleanupTimeout(
        (timeout) => listRepoWorktreeGraph(repo, { ...options, signal: timeout }),
        WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
        'Timed out listing worktrees.',
        signal
      )
    }
  }
}

/**
 * This host's report, shared with any caller already waiting for the same project. A shared scan
 * takes no caller's abort signal, so one caller hanging up never fails the others; it is bounded.
 */
export function scanForkClashesHere(
  store: RuntimeStore,
  project: string | undefined,
  terminals?: ClashTerminals
): Promise<ForkClashHostReport> {
  const key = project ?? ''
  const running = inFlight.get(key)
  if (running) {
    return running
  }
  const next = scanForkClashesNow(
    store,
    project,
    undefined,
    forkClashStoreDeps(store, terminals)
  ).finally(() => inFlight.delete(key))
  inFlight.set(key, next)
  return next
}

/** This host's report; `off` when this host has the warning switched off. */
export async function scanForkClashesNow(
  store: RuntimeStore,
  project: string | undefined,
  signal?: AbortSignal,
  deps: ClashScanDeps = forkClashStoreDeps(store)
): Promise<ForkClashHostReport> {
  const settings: unknown = store.getSettings()
  const config = readForkBranchClashConfig(settings)
  if (!config.enabled) {
    return { off: true, repos: [] }
  }
  const lostWork = (settings as { forkLostWork?: LostWorkSettings } | null)?.forkLostWork
  const defaults = resolveLostWorkSettings(lostWork).defaultBranches
  const repos: ClashRepo[] = store
    .getRepos()
    .filter(
      (repo) => !isFolderRepo(repo) && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
    .map((repo) => ({
      id: repo.id,
      name: repo.displayName || repo.path,
      path: repo.path,
      ...(defaults[repo.id] ? { defaultBranch: defaults[repo.id] } : {})
    }))
  // A project named by display name or id reads only those repos; a remote key needs every remote.
  const named = project
    ? repos.filter((repo) =>
        forkClashRepoMatches({ repoId: repo.id, name: repo.name, projectKey: null }, project)
      )
    : []
  const scanned = await mapWithConcurrency(
    named.length > 0 ? named : repos,
    REPO_CONCURRENCY,
    (repo) => scanClashRepo(deps, repo, cache, { uncommitted: config.uncommitted, signal })
  )
  return {
    repos: project ? scanned.filter((repo) => forkClashRepoMatches(repo, project)) : scanned
  }
}
