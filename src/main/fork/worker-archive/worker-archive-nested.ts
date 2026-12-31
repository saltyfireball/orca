// Worker archive (FORK.md, BAD-1031): removing a finished worker's workspace that holds landed
// nested worktrees. A nested worktree of the same project is a workspace of its own, which a plain
// removal refuses; the stock nested removal takes it, but only when every nested worktree in the
// plan is one the landing check found clean and landed. Anything else is refused as before.
import { lstat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { LostWorkGit } from '../lost-work/lost-work-git'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { forkRefuseNestedRepoWork } from '../nested-repo-work/nested-repo-work'
import { forkRemoveWindowsSideCheckout } from '../windows-side-removal/windows-side-removal'
import { forkRefuseMountsBelow, type ForkMountIo } from '../worktree-mount-stop/worktree-mount-stop'

type NestedRemoval = OrcaRuntimeService['parts']['workspaceRemoval']['nestedWorktreeRemoval']
type Options = Parameters<NestedRemoval['remove']>[2]

export async function removeWithLandedNested(
  removal: Pick<NestedRemoval, 'preview' | 'remove'>,
  selector: string,
  landed: readonly string[],
  options: NonNullable<Options>
): Promise<unknown> {
  const plan = await removal.preview(selector, options.hostId)
  const allowed = new Set(landed.map((path) => resolve(path)))
  // The plan ends with the workspace itself; every other entry must be a landed nested worktree.
  const children = plan.slice(0, -1)
  const unknown = children.find((child) => !allowed.has(resolve(child.path)))
  if (unknown) {
    throw new Error(`Refusing to remove the nested worktree ${unknown.path}: it was not checked.`)
  }
  return removal.remove(
    selector,
    plan.map((entry) => ({ path: entry.path, head: entry.head, branch: entry.branch })),
    { ...options, force: true }
  )
}

/**
 * BAD-1055: a landed, clean nested worktree is taken out with `git worktree remove` before the
 * workspace goes, so git keeps no stale registration of it. Returns the ones still on disk (git
 * refused, or it is not a registered worktree), which the stock nested removal then takes.
 * BAD-2060: first the workspace and every nested worktree are checked for a mounted disk (the
 * BAD-2007 check), since `git worktree remove` deletes ignored files and would empty a disk mounted
 * at an ignored folder before the workspace's own delete reached that check.
 */
export async function removeRegisteredNestedWorktrees(
  git: LostWorkGit,
  cwd: string,
  landed: readonly string[],
  mountIo?: ForkMountIo
): Promise<string[]> {
  for (const root of [cwd, ...landed]) {
    await forkRefuseMountsBelow(root, mountIo)
  }
  const remaining: string[] = []
  for (const path of landed) {
    await forkRefuseNestedRepoWork(path) // BAD-2120; the workspace's own delete checks the rest
    await forkRemoveWindowsSideCheckout(cwd, path, false)
      .then(async (removed) => removed || (await git(['worktree', 'remove', path], { cwd })))
      .catch(() => undefined)
    if (
      await lstat(path).then(
        () => true,
        () => false
      )
    ) {
      remaining.push(path)
    }
  }
  return remaining
}
