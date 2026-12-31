// Fork hooks for project-worktree-companion-cleanup.ts (BAD-1544, FORK.md "Worktree snapshots").
// That upstream file sits at max-lines, so each companion's snapshot before its removal, and the
// reason a failed one stopped it, are one call each there (BAD-1640), and three of its own
// imports come through here. BAD-2077: the same call first refuses a companion with a mount inside.
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { forkRefuseCompanionNestedRepoWork } from '../nested-repo-work/companion-nested-repo-work'
import { forkRefuseMountsBelow } from '../worktree-mount-stop/worktree-mount-stop'
import {
  forkCompanionSnapshotStopReason,
  forkSnapshotBeforeCompanionRemoval
} from './worktree-snapshot-service'

export { parseWslUncPath }
export { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
export {
  preserveStagedWorktreeDetachedHead,
  removeMissingWorktreeRegistration
} from '../../git/worktrees/removal/missing-worktree-registration-removal'

export type ForkPersonForce = {
  /** BAD-1544: the window's delete; a failed companion snapshot then warns instead of stopping. */
  forkPersonForce?: boolean
}

/** Upstream's cleanup options (v1.4.322) with the fork's person force. */
export type ForkCompanionCleanupOptions = {
  force?: boolean
  discardSubmoduleWork?: boolean
  keepCompanionChanges?: boolean
  beforeCompanionDelete?: (path: string) => Promise<void>
  deleteBranch?: boolean
  hostId?: ExecutionHostId
  isRetry?: boolean
} & ForkPersonForce

/** One cleanup's mount checks and snapshots: `before` each companion's removal, `failed` in its
 *  catch, and `stops` for the error message (each stop followed by a space, or nothing). */
export function forkCompanionSnapshots(
  args: ForkPersonForce & { force?: boolean; forceBranchDelete?: boolean }
): {
  before: (member: { sourcePath: string; checkoutPath: string }) => Promise<void>
  failed: (error: unknown) => void
  stops: () => string
} {
  const stops: string[] = []
  return {
    before: async (member) => {
      const distro = parseWslUncPath(member.sourcePath)?.distro
      await forkRefuseMountsBelow(member.checkoutPath, undefined, distro)
      if (!args.forceBranchDelete) {
        await forkRefuseCompanionNestedRepoWork(member)
      }
      await forkSnapshotBeforeCompanionRemoval(member.sourcePath, member.checkoutPath, {
        force: args.force === true,
        personForce: args.forkPersonForce === true,
        forceBranchDelete: args.forceBranchDelete
      })
    },
    failed: (error) => {
      const stopped = forkCompanionSnapshotStopReason(error)
      if (stopped) {
        stops.push(stopped)
      }
    },
    stops: () => stops.map((stop) => `${stop} `).join('')
  }
}
