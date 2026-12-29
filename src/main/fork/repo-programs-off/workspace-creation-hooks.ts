// Fork hook for workspace-creation.ts, which sits at max-lines (v1.4.310 merge): upstream's
// per-project create lock, with the BAD-1720 repository-programs-off scope around it, after the
// BAD-1829 refusal of a create on a nearly full disk.
import { withProjectWorktreeCreate } from '../../workspaces/creation/worktree-create-in-flight'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  forkSettleRepoTrust,
  forkSettleRepoTrustForCreate
} from '../repo-trust-identity/repo-trust-identity'
import { forkRefuseLowDiskCreate } from '../low-disk-create/low-disk-create'
import { forkCreateWithRepoProgramsOff, forkRepoProgramsOffActive } from './repo-programs-off'

// BAD-2030: the setup request of an unwatched create carries the host's own approvals.
export { forkAgentSetupRequest } from './agent-setup-approval'

/** Upstream's `withProjectWorktreeCreate(repo, create)`, run without repository programs when asked. */
export async function forkProjectWorktreeCreate<P extends Repo, T>(
  args: { forkRepoProgramsOff?: true; forkCreateAnyway?: true },
  runtime: Parameters<typeof forkCreateWithRepoProgramsOff>[1] & {
    parts: {
      host: {
        requireStore(): Parameters<typeof forkRefuseLowDiskCreate>[2] &
          Parameters<typeof forkSettleRepoTrustForCreate>[1]
      }
    }
  },
  repo: P,
  create: () => Promise<T>
): Promise<T> {
  await forkRefuseLowDiskCreate(args, repo, runtime.parts.host.requireStore())
  // BAD-2173: before the trust is read, here and by the setup check after the checkout.
  await forkSettleRepoTrustForCreate(args, runtime.parts.host.requireStore(), repo)
  return forkCreateWithRepoProgramsOff(args, runtime, repo, withProjectWorktreeCreate, create)
}

export const FORK_RESTORE_PROGRAMS_OFF =
  "The repository's own Git hooks and filters were left off for this restore: an agent asked for it and the project is not trusted. A person can choose Always trust for the project's hooks in the Orca window."

/**
 * BAD-2192: a restore from the archive, or a snapshot (BAD-2231), under a create's rule. The trust is settled (BAD-2173) before
 * the checkout, and an agent's checkout in an untrusted project runs no repository program.
 */
export async function forkProjectWorktreeRestore<P extends Repo>(
  options: { forkRepoProgramsOff?: true },
  runtime: Parameters<typeof forkCreateWithRepoProgramsOff>[1],
  store: Parameters<typeof forkSettleRepoTrust>[0],
  repo: P,
  restore: () => Promise<string | undefined>
): Promise<string | undefined> {
  await forkSettleRepoTrust(store, repo)
  return forkCreateWithRepoProgramsOff(
    options,
    runtime,
    repo,
    withProjectWorktreeCreate,
    async () => {
      const warning = await restore()
      if (!forkRepoProgramsOffActive()) {
        return warning
      }
      return warning ? `${FORK_RESTORE_PROGRAMS_OFF} ${warning}` : FORK_RESTORE_PROGRAMS_OFF
    }
  )
}
