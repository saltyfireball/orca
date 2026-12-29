// BAD-2188 (FORK.md "A refused delete keeps the nested worktrees"): what can refuse a workspace's own
// delete is asked before the worktrees nested in it go, for the window's delete and `worktree.rm`.
import { errorMessage } from '#shared/errors/error-message'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { NestedWorktreeRemovalApproval } from '#shared/worktree/removal/nested-removal'
import { composeWorktreeId } from '#shared/worktree/id'
import { CheckoutIdentityRefusal } from '#shared/worktree/removal/removal'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { usesNativeWindowsRemoval } from '../../git/worktrees/removal/windows-worktree-removal'
import { assertStoredWorktreeCompanionsClean } from '../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import type { LocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { formatWorktreeRemovalError } from '../../workspaces/paths/worktree-logic'
import { assertNestedWorktreeRemovalApproval } from '../../workspaces/removal/nested-worktree-removal-plan'
import { assertRegisteredLocalWorktreePreflight } from '../../workspaces/removal/registered-worktree-removal-reads'
import { runSerializedWorktreeRemovalAcceptance } from '../../workspaces/removal/worktree-removal-acceptance-queue'
import { readCheckoutRootState } from '../../workspaces/removal/worktree-removal-gitdir-identity'
import { forkRefuseUnpluggedDrive } from '../lost-work/unplugged-drive'
import { forkRefuseNestedRepoWork } from './nested-repo-work'

type ParentCheck<Outcome> = {
  repo: Repo
  worktreeId: string
  hostId: ExecutionHostId
  store: Parameters<typeof assertStoredWorktreeCompanionsClean>[0]
  localOptions: LocalProjectWorktreeGitOptions
  discardSubmoduleWork: boolean
  /** Nested worktrees deepest-first, then the workspace, as the caller approved them. */
  plan: readonly GitWorktreeInfo[]
  relist: () => Promise<GitWorktreeInfo[]>
  /** The workspace's own hook; throws when its failure refuses the delete. */
  runArchiveHook: (parent: GitWorktreeInfo) => Promise<Outcome>
  /** BAD-2223: throws when a terminal or chat is not proven stopped; absent for Delete anyway. */
  stopTerminals: ((worktreeId: string) => Promise<void>) | undefined
}

/**
 * Throws before anything is deleted. Returns the plan as it is after the hook, which may have moved
 * the workspace's own branch, and the hook's outcome, so the workspace's delete does not run it again.
 */
export function forkCheckParentBeforeNested<Outcome>(
  args: ParentCheck<Outcome>
): Promise<{ plan: readonly GitWorktreeInfo[]; archiveOutcome?: Outcome }> {
  const { repo, plan, localOptions } = args
  const parent = plan.at(-1)!
  const nested = plan.slice(0, -1)
  return runSerializedWorktreeRemovalAcceptance(repo.path, async () => {
    for (const { path } of plan) {
      await forkRefuseUnpluggedDrive(path)
    }
    if ((await readCheckoutRootState(parent.path, localOptions)).kind === 'absent') {
      await stopTerminalsOf(args, plan)
      return { plan }
    }
    await forkRefuseNestedRepoWork(parent.path, {
      ...localOptions,
      approvedWorktrees: nested.map(({ path }) => path)
    })
    await assertStoredWorktreeCompanionsClean(
      args.store,
      args.worktreeId,
      parent.path,
      true,
      args.hostId,
      args.discardSubmoduleWork
    )
    await assertSubmodulesRemovable(repo, parent, localOptions, args.discardSubmoduleWork)
    const archiveOutcome = await args.runArchiveHook(parent)
    const current = await args.relist()
    const left = current.slice(0, -1)
    // The hook may have removed a nested worktree, but not added or moved one.
    assertNestedWorktreeRemovalApproval(left, stillListed(nested, left))
    await stopTerminalsOf(args, current)
    return { plan: current, archiveOutcome }
  })
}

/** BAD-2223: the last thing that can refuse, the workspace's own first. */
async function stopTerminalsOf(
  { repo, worktreeId, stopTerminals }: ParentCheck<unknown>,
  plan: readonly GitWorktreeInfo[]
): Promise<void> {
  if (!stopTerminals) {
    return
  }
  await stopTerminals(worktreeId)
  for (const { path } of plan.slice(0, -1)) {
    try {
      await stopTerminals(composeWorktreeId(repo.id, path))
    } catch (error) {
      // The words a nested worktree's own delete refuses with.
      throw new Error(`Could not delete nested worktree ${path}: ${errorMessage(error)}`, {
        cause: error
      })
    }
  }
}

function stillListed(
  approved: readonly NestedWorktreeRemovalApproval[],
  listed: readonly GitWorktreeInfo[]
): NestedWorktreeRemovalApproval[] {
  return approved.filter((item) =>
    listed.some((current) => areWorktreePathsEqual(current.path, item.path))
  )
}

async function assertSubmodulesRemovable(
  repo: Repo,
  parent: GitWorktreeInfo,
  localOptions: LocalProjectWorktreeGitOptions,
  discardSubmoduleWork: boolean
): Promise<void> {
  // Native Windows checks this together with nested worktrees, which are still there.
  if (usesNativeWindowsRemoval(parent.path, localOptions)) {
    return
  }
  try {
    await assertRegisteredLocalWorktreePreflight(
      repo.path,
      parent.path,
      parent,
      true,
      localOptions,
      Object.keys(localOptions).length > 0,
      [],
      false,
      {},
      discardSubmoduleWork
    )
  } catch (error) {
    throw error instanceof CheckoutIdentityRefusal
      ? error
      : new Error(formatWorktreeRemovalError(error, parent.path, true), { cause: error })
  }
}
