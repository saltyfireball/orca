// Fork hook for workspace-creation.ts, which sits at max-lines (v1.4.310 merge): upstream's
// per-project create lock, with the BAD-1720 repository-programs-off scope around it, after the
// BAD-1829 refusal of a create on a nearly full disk.
import { withProjectWorktreeCreate } from '../../workspaces/creation/worktree-create-in-flight'
import type { Repo } from '../../../shared/repository/repo-types'
import { forkRefuseLowDiskCreate } from '../low-disk-create/low-disk-create'
import { forkCreateWithRepoProgramsOff } from './repo-programs-off'

// BAD-2030: the setup request of an unwatched create carries the host's own approvals.
export { forkAgentSetupRequest } from './agent-setup-approval'

/** Upstream's `withProjectWorktreeCreate(repo, create)`, run without repository programs when asked. */
export async function forkProjectWorktreeCreate<P extends Repo, T>(
  args: { forkRepoProgramsOff?: true; forkCreateAnyway?: true },
  runtime: Parameters<typeof forkCreateWithRepoProgramsOff>[1] & {
    requireStore(): Parameters<typeof forkRefuseLowDiskCreate>[2]
  },
  repo: P,
  create: () => Promise<T>
): Promise<T> {
  await forkRefuseLowDiskCreate(args, repo, runtime.requireStore())
  return forkCreateWithRepoProgramsOff(args, runtime, repo, withProjectWorktreeCreate, create)
}
