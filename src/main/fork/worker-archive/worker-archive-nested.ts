// Worker archive (FORK.md, BAD-1031): removing a finished worker's workspace that holds landed
// nested worktrees. A nested worktree of the same project is a workspace of its own, which a plain
// removal refuses; the stock nested removal takes it, but only when every nested worktree in the
// plan is one the landing check found clean and landed. Anything else is refused as before.
import { resolve } from 'node:path'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

type Options = Parameters<OrcaRuntimeService['removeManagedWorktreeWithNested']>[2]

export async function removeWithLandedNested(
  runtime: Pick<
    OrcaRuntimeService,
    'previewNestedManagedWorktreeRemoval' | 'removeManagedWorktreeWithNested'
  >,
  selector: string,
  landed: readonly string[],
  options: NonNullable<Options>
): Promise<unknown> {
  const plan = await runtime.previewNestedManagedWorktreeRemoval(selector, options.hostId)
  const allowed = new Set(landed.map((path) => resolve(path)))
  // The plan ends with the workspace itself; every other entry must be a landed nested worktree.
  const children = plan.slice(0, -1)
  const unknown = children.find((child) => !allowed.has(resolve(child.path)))
  if (unknown) {
    throw new Error(`Refusing to remove the nested worktree ${unknown.path}: it was not checked.`)
  }
  return runtime.removeManagedWorktreeWithNested(
    selector,
    plan.map((entry) => ({ path: entry.path, head: entry.head, branch: entry.branch })),
    { ...options, force: true }
  )
}
