// BAD-1829 (FORK.md "A new workspace on a nearly full disk"): a local worktree create is refused
// when the volume that would hold it is under isDiskAlmostFull's threshold (under 10 GB, or under
// 5% of a small disk), so a create on a full disk no longer fails inside git half done. A person's
// create from the app may go on with Create anyway (`forkCreateAnyway`); a worker start, an
// automation run and an agent's create (all `forkRepoProgramsOff`) cannot, and their error names
// the host, the free space and the cleanup commands. A read that fails or takes over a second lets
// the create go on. Folder workspaces write nothing; SSH workspaces are not read in this version.
import { hostname } from 'node:os'
import { isDiskAlmostFull } from '../../../shared/diagnostics/perf-notice-signals'
import { forkLowDiskCreateMessage } from '../../../shared/fork/low-disk-create'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings
} from '../../ipc/worktrees/paths/worktree-logic'
import { getWorktreeMirrorDistro } from '../../workspaces/execution-host/project-runtime-git-options'
import { resolveWorktreeCreateRoute } from '../../workspaces/creation/worktree-create-execution-host-route'
import { readVolumeFreeSpace } from './free-space-read'

export const FORK_LOW_DISK_READ_TIMEOUT_MS = 1000

type CreateRequest = { forkCreateAnyway?: true; forkRepoProgramsOff?: true }
// The path settings' getSettings first: a call on the intersection takes the first signature.
type Store = {
  getSettings(): Parameters<typeof getWorktreePathSettings>[1]
} & Parameters<typeof getWorktreeMirrorDistro>[0]

async function readWithin(path: string, ms: number) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      readVolumeFreeSpace(path).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms)
        timer.unref?.()
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

function workspaceRoot(repo: Repo, store: Store): string | null {
  try {
    if (isFolderRepo(repo) || resolveWorktreeCreateRoute(repo).kind !== 'local') {
      return null
    }
    const settings = getWorktreePathSettings(
      repo,
      store.getSettings(),
      getWorktreeMirrorDistro(store, repo)
    )
    return computeWorkspaceRoot(repo.path, settings)
  } catch {
    return null
  }
}

/** Throws the low-disk refusal for a local create whose volume is nearly full. */
export async function forkRefuseLowDiskCreate(
  request: CreateRequest,
  repo: Repo,
  store: Store,
  timeoutMs = FORK_LOW_DISK_READ_TIMEOUT_MS
): Promise<void> {
  // Create anyway is a person's answer; a caller that is an agent (or a worker or a move) gets none.
  if (request.forkCreateAnyway === true && request.forkRepoProgramsOff !== true) {
    return
  }
  await refuseWhenFull(workspaceRoot(repo, store), timeoutMs)
}

async function refuseWhenFull(path: string | null, timeoutMs: number): Promise<void> {
  const disk = path ? await readWithin(path, timeoutMs) : null
  if (disk && isDiskAlmostFull(disk)) {
    throw new Error(forkLowDiskCreateMessage(hostname(), disk))
  }
}

function isLocalGitRepo(repo: Repo): boolean {
  try {
    return !isFolderRepo(repo) && resolveWorktreeCreateRoute(repo).kind === 'local'
  } catch {
    return false
  }
}

/**
 * BAD-1857: the same refusal before a restore (an archived workspace, or `orca worktree restore`
 * from a snapshot) writes a checkout at `path`. `restoreAnyway` is a person's Restore anyway,
 * already resolved by the caller (see forkPersonRestoreAnyway).
 */
export async function forkRefuseLowDiskRestore(
  repo: Repo,
  path: string,
  restoreAnyway: boolean,
  timeoutMs = FORK_LOW_DISK_READ_TIMEOUT_MS
): Promise<void> {
  if (isLocalGitRepo(repo)) {
    await forkRefuseLowDiskLocalRestore(path, restoreAnyway, timeoutMs)
  }
}

/** As forkRefuseLowDiskRestore, for a caller that already knows the project is local Git. */
export async function forkRefuseLowDiskLocalRestore(
  path: string,
  restoreAnyway: boolean,
  timeoutMs = FORK_LOW_DISK_READ_TIMEOUT_MS
): Promise<void> {
  if (!restoreAnyway) {
    await refuseWhenFull(path, timeoutMs)
  }
}
