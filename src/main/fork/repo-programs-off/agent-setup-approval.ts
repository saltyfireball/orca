// FORK.md "An agent's create runs no unapproved orca.yaml setup" (BAD-2030): a create that sends no
// approval hash ran the branch's shared setup as decided (inherit plus run-by-default), so an agent
// that made a workspace from any branch had Orca run that branch's commands as the owner. A create
// with the repository's programs off (an agent's, a worker start's, an automation run's) now runs
// shared setup only when the project has Always trust or the host's own approvals hold its hash;
// upstream's mismatch check (checkCreatedWorktreeSetupTrust) then skips anything else.
import {
  approvedOrcaHookContentHashes,
  canUseRepoWideTrust
} from '../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import { readUnattendedSetupTrustContext } from '../../workspace-hooks/effective-hook-config'
import { forkTrustReplacedWarning } from '../repo-trust-identity/repo-trust-identity'
import type { SetupDecision } from '../../../shared/worktree/create-types'

type SetupRequest = {
  setupDecision?: SetupDecision
  forkRepoProgramsOff?: true
  approvedSetupHash?: string
  approvedSetupHashes?: string[]
}

type Marked = { forkSetupNeedsHostApproval?: true }

/** The request with the host's approved setup hashes when an unwatched create sent none. */
export function forkAgentSetupRequest<R extends SetupRequest>(
  request: R,
  runtime: {
    parts: {
      commands: Parameters<typeof readUnattendedSetupTrustContext>[0]
      catalog: Parameters<typeof readUnattendedSetupTrustContext>[1]
    }
  },
  repo: { id: string }
): R & Marked {
  if (
    request.forkRepoProgramsOff !== true ||
    request.approvedSetupHash !== undefined ||
    request.approvedSetupHashes !== undefined
  ) {
    return request
  }
  const trust = readUnattendedSetupTrustContext(runtime.parts.commands, runtime.parts.catalog)
  const hooks = trust?.trustedOrcaHooks
  if (hooks && canUseRepoWideTrust(hooks, trust.repos ?? [repo], repo.id)) {
    return request
  }
  return {
    ...request,
    // Empty when nothing is approved: the mismatch check then refuses any shared setup.
    approvedSetupHashes: hooks ? approvedOrcaHookContentHashes(hooks, repo.id, 'setup') : [],
    forkSetupNeedsHostApproval: true
  }
}

export const FORK_AGENT_SETUP_SKIPPED =
  "orca.yaml setup did not run: a workspace an agent, a worker or an automation creates runs the project's shared setup only when the project is trusted or a person approved this setup. A person can approve it by creating a workspace from the Orca window and allowing the setup, or by choosing Always trust for the project's hooks; later creates then run it."

/** The reply's line when the host's rule, not a client's stale approval, skipped the setup. */
export function forkAgentSetupSkipWarning(
  request: object,
  mismatch: unknown,
  warning: string | undefined
): string | undefined {
  return forkTrustReplacedWarning(request, mismatch, skipWarning(request, mismatch, warning))
}

function skipWarning(
  request: object,
  mismatch: unknown,
  warning: string | undefined
): string | undefined {
  if ((request as Marked).forkSetupNeedsHostApproval !== true || !mismatch) {
    return warning
  }
  return warning ? `${warning} Also ${FORK_AGENT_SETUP_SKIPPED}` : FORK_AGENT_SETUP_SKIPPED
}
