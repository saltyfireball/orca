// Worktree move (BAD-1589, FORK.md): the review base travels with a moved workspace. The source
// hands over its record; the target keeps it only on a workspace Orca created moments ago, so an
// agent calling the import on its own older workspace cannot choose what its review compares with.
import {
  readForkCreationBase,
  type ForkCreationBase
} from '../../../shared/fork/review-creation-base'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '../../../shared/worktree/host-qualified-identity'

/** How long after Orca created the target a move may still hand it the source's base. */
export const WORKTREE_MOVE_CARRIED_BASE_WINDOW_MS = 10 * 60 * 1000

export type WorktreeMoveBaseRuntime = {
  resolveRuntimeFileTarget(selector: string): Promise<{ executionHostId: ExecutionHostId }>
  requireStore(): {
    getWorktreeMetaForHost?(
      worktreeId: string,
      executionHostId: ExecutionHostId
    ): Pick<WorktreeMeta, 'forkCreationBase' | 'orcaCreatedAt'> | undefined
    setWorktreeMeta(target: HostWorktreeTarget, meta: Partial<WorktreeMeta>): unknown
  }
}

export type WorktreeMoveBaseDeps = ReturnType<typeof worktreeMoveBaseDeps>

/** The source's record for the export; null when it has none or cannot be read. */
export async function exportedCreationBase(
  deps: WorktreeMoveBaseDeps | undefined,
  worktreeId: string
): Promise<ForkCreationBase | null> {
  return (await deps?.creationBase(worktreeId).catch(() => null)) ?? null
}

/** The import's result, saying whether the target kept the base the move handed over. */
export async function withCarriedBase<R extends object>(
  result: R,
  worktreeId: string,
  carried: ForkCreationBase | undefined,
  deps: WorktreeMoveBaseDeps | undefined
): Promise<R & { creationBase?: 'kept' | 'not-kept' }> {
  if (!carried) {
    return result
  }
  const kept = (await deps?.keepCarriedBase(worktreeId, carried).catch(() => false)) === true
  return { ...result, creationBase: kept ? 'kept' : 'not-kept' }
}

export function worktreeMoveBaseDeps(
  runtime: WorktreeMoveBaseRuntime,
  now: () => number = Date.now
): {
  creationBase(worktreeId: string): Promise<ForkCreationBase | null>
  keepCarriedBase(worktreeId: string, base: ForkCreationBase): Promise<boolean>
} {
  const metaOf = async (worktreeId: string) => {
    const { executionHostId } = await runtime.resolveRuntimeFileTarget(`id:${worktreeId}`)
    const store = runtime.requireStore()
    return {
      store,
      target: hostWorktreeTarget({ id: worktreeId, hostId: executionHostId }),
      meta: store.getWorktreeMetaForHost?.(worktreeId, executionHostId)
    }
  }
  return {
    creationBase: async (worktreeId) =>
      readForkCreationBase((await metaOf(worktreeId)).meta?.forkCreationBase),
    keepCarriedBase: async (worktreeId, carried) => {
      const base = readForkCreationBase(carried)
      if (!base) {
        return false
      }
      const { store, target, meta } = await metaOf(worktreeId)
      const created = meta?.orcaCreatedAt
      const age = typeof created === 'number' ? now() - created : Number.NaN
      if (!(age >= 0 && age <= WORKTREE_MOVE_CARRIED_BASE_WINDOW_MS)) {
        return false
      }
      store.setWorktreeMeta(target, { forkCreationBase: base })
      return true
    }
  }
}
