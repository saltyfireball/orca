// FORK.md "A skipped setup runs later only with a person's approval" (BAD-2058): BAD-2030 makes an
// agent's create skip unapproved shared orca.yaml setup, but worktree.runApprovedSetup runs a skipped
// setup whenever the caller's hash matches the content (runApprovedCreatedWorktreeSetup). That hash is
// the sha256 of text the agent can read, and the create's own reply names it, so the approval was the
// agent's. For anyone but a person's window or phone the hash must now be one the host approved for
// the project, or the project trusted; otherwise a person is asked, and a host with no window refuses.
import { projectGroupIdFromRepoId } from '../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  approvedOrcaHookContentHashes,
  canUseRepoWideTrust
} from '../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import { projectGroupHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { RpcContext } from '../../runtime/rpc/core'
import { runApprovedCreatedWorktreeSetup } from '../../runtime/workspaces/creation/created-worktree-approved-setup'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { readUnattendedSetupTrustContext } from '../../workspace-hooks/effective-hook-config'
import { forkSettleRepoTrust } from '../repo-trust-identity/repo-trust-identity'
import { forkRequirePairingPerson } from '../pairing-person/pairing-person-gate'

type Params = { worktree: string; approvedSetupHash: string }

function callerLabel(ctx: RpcContext): string {
  const where =
    ctx.caller?.kind === 'local-cli'
      ? 'the orca CLI on this host'
      : ctx.caller?.kind === 'paired-device'
        ? 'a paired client that is not a window or a phone'
        : "a caller that is not a person's window or phone"
  return `${where}, calling worktree.runApprovedSetup directly`
}

/** The project's hook trust key: the repo, or a project group's shared folder. */
function hookOwnerId(ctx: RpcContext, repoId: string): string | undefined {
  const groupId = projectGroupIdFromRepoId(repoId)
  if (!groupId) {
    return repoId
  }
  const group = ctx.runtime.parts.host
    .requireStore()
    .getProjectGroups?.()
    .find((entry) => entry.id === groupId)
  return group ? projectGroupHookOwner(group)?.id : undefined
}

/** Returns at once for a person, a trusted project or a hash the host approved; else asks a person. */
export async function forkRunApprovedSetupPerson(ctx: RpcContext, params: Params): Promise<void> {
  if (isPersonCaller(ctx) && !ctx.plugin) {
    return
  }
  const worktree = await ctx.runtime.parts.catalog.showManagedWorktree(params.worktree, undefined, {
    matchFolders: true
  })
  const ownerId = hookOwnerId(ctx, worktree.repoId)
  const store = ctx.runtime.parts.host.requireStore()
  const repo = store.getRepo(worktree.repoId)
  if (repo) {
    // BAD-2173: another repository at the project's path is not the one the person trusted.
    await forkSettleRepoTrust(store, repo)
  }
  const trust = readUnattendedSetupTrustContext(
    ctx.runtime.parts.commands,
    ctx.runtime.parts.catalog
  )
  const hooks = trust?.trustedOrcaHooks
  if (
    ownerId &&
    hooks &&
    (canUseRepoWideTrust(hooks, trust?.repos ?? [{ id: ownerId }], ownerId) ||
      approvedOrcaHookContentHashes(hooks, ownerId, 'setup').includes(params.approvedSetupHash))
  ) {
    return
  }
  const name = (worktree.displayName || worktree.id).slice(0, 120)
  await forkRequirePairingPerson(
    ctx,
    'run-approved-setup',
    { transportAgent: callerLabel(ctx) },
    `Workspace: ${name}. Its orca.yaml setup runs as you, outside the agent's sandbox and guards.`
  )
}

/** worktree.runApprovedSetup's handler: upstream's run, after the check above. */
export async function forkRunApprovedSetup(ctx: RpcContext, params: Params) {
  await forkRunApprovedSetupPerson(ctx, params)
  return runApprovedCreatedWorktreeSetup(
    ctx.runtime,
    ctx.runtime.parts.workspaceCreation,
    params.worktree,
    params.approvedSetupHash,
    { wslUserAct: true }
  )
}
