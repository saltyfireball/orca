// Fork hook for workspace-creation.ts, which sits at max-lines (v1.4.310 merge): upstream's
// per-project create lock, with the BAD-1720 repository-programs-off scope around it.
import { withProjectWorktreeCreate } from '../../workspaces/creation/worktree-create-in-flight'
import { forkCreateWithRepoProgramsOff } from './repo-programs-off'

/** Upstream's `withProjectWorktreeCreate(repo, create)`, run without repository programs when asked. */
export function forkProjectWorktreeCreate<P extends { id: string }, T>(
  args: { forkRepoProgramsOff?: true },
  runtime: Parameters<typeof forkCreateWithRepoProgramsOff>[1],
  repo: P,
  create: () => Promise<T>
): Promise<T> {
  return forkCreateWithRepoProgramsOff(args, runtime, repo, withProjectWorktreeCreate, create)
}
