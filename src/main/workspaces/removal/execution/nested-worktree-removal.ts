import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { getWorktreeRemovalGitOptions } from '../worktree-removal-git-options'
import { resolveWorktreeRemovalHomeForHost } from '../worktree-removal-execution-host-route'
import {
  getNestedWorktreeRemovalPlan,
  assertNestedWorktreeRemovalApproval,
  removeNestedWorktreePlanChildren,
  type NestedWorktreeChildrenRemovalResult
} from '../nested-worktree-removal-plan'
import { readWorktreeRemovalConfig } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import { forkCheckParentBeforeNested } from '../../../fork/nested-repo-work/parent-before-nested'
import { runParentArchiveHook, type ArchiveHookOutcome } from './execute-worktree-removal'
import type { RemoveWorktreeArgs, WorktreeRemovalContext } from './worktree-removal-request'
import { stopPtysForDestructiveWorktreeRemoval } from './worktree-removal-ownership'
import { assertLocalWorktreeRemovalServed } from '../local-worktree-removal-admission'

export async function previewNestedWorktreeRemoval(
  context: WorktreeRemovalContext,
  repo: Repo,
  worktreePath: string,
  hostId: ExecutionHostId
): Promise<GitWorktreeInfo[]> {
  if (isFolderRepo(repo)) {
    throw new Error('Nested worktree deletion is only available for Git workspaces.')
  }
  assertLocalWorktreeRemovalServed(repo, repo.id, hostId)
  const worktrees = await listWorktreesStrict(
    repo.path,
    getWorktreeRemovalGitOptions(context.store, repo, worktreePath)
  )
  return getNestedWorktreeRemovalPlan({
    repoPath: repo.path,
    worktreePath,
    worktrees,
    home: resolveWorktreeRemovalHomeForHost(hostId)
  })
}

export async function removeApprovedNestedWorktrees(args: {
  context: WorktreeRemovalContext
  repo: Repo
  worktreePath: string
  hostId: ExecutionHostId
  removalArgs: RemoveWorktreeArgs
  remove: (args: RemoveWorktreeArgs) => Promise<RemoveWorktreeResult>
}): Promise<
  NestedWorktreeChildrenRemovalResult & {
    /** Fork (BAD-2188): the workspace as its archive hook left it, and that hook's outcome. */
    parent?: GitWorktreeInfo
    archiveOutcome?: ArchiveHookOutcome
  }
> {
  const { context, repo, worktreePath, hostId, removalArgs, remove } = args
  if (!removalArgs.force || !removalArgs.approvedNestedWorktrees) {
    throw new Error('Deleting nested worktrees requires an explicit confirmation.')
  }
  const plan = await previewNestedWorktreeRemoval(context, repo, worktreePath, hostId)
  assertNestedWorktreeRemovalApproval(plan, removalArgs.approvedNestedWorktrees)
  context.runtime.parts.workspaces.assertNoLiveChildWorker(
    plan.map((entry) => composeWorktreeId(repo.id, entry.path)),
    hostId
  )
  const localOptions = getWorktreeRemovalGitOptions(context.store, repo, worktreePath)
  // Fork (BAD-2188): a refused delete changes nothing.
  const checked = await forkCheckParentBeforeNested({
    repo,
    worktreeId: removalArgs.worktreeId,
    hostId,
    store: context.store,
    localOptions,
    discardSubmoduleWork: removalArgs.allowUnverifiedPtyStop === true,
    plan,
    relist: () => previewNestedWorktreeRemoval(context, repo, worktreePath, hostId),
    runArchiveHook: async (parent) =>
      runParentArchiveHook(
        { registeredWorktree: parent, repo, projectStore: context.store },
        await readWorktreeRemovalConfig(repo, parent.path),
        removalArgs,
        localOptions
      ),
    // Fork (BAD-2223).
    stopTerminals: removalArgs.allowUnverifiedPtyStop
      ? undefined
      : (worktreeId) => stopPtysForDestructiveWorktreeRemoval(context.runtime, worktreeId)
  })
  const children = await removeNestedWorktreePlanChildren(
    repo.id,
    checked.plan,
    (worktreeId, child) =>
      remove({
        ...removalArgs,
        hostId,
        worktreeId,
        approvedNestedWorktrees: undefined,
        expectedCheckout: child
      })
  )
  return { ...children, parent: checked.plan.at(-1), archiveOutcome: checked.archiveOutcome }
}
