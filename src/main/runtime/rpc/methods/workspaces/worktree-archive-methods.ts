import {
  WorktreeArchive,
  WorktreeRestore
} from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import {
  queueWorkspaceArchive,
  queueWorkspaceRestore
} from '../../../workspaces/lifecycle/workspace-lifecycle-commands'
import { defineMethod } from '../../core'
import { forkPersonRestoreAnyway } from '../../../../fork/low-disk-create/restore-anyway'
import { forkAgentCreateProgramsOff } from '../../../../fork/repo-programs-off/agent-create-caller'
import { resolvePairedCallerHostId } from '../pairing/paired-caller-host-id'

// Not on the mobile allowlist or in the CLI until archive ships (WORKSPACE_ARCHIVE_SUPPORTED).
export const WORKTREE_ARCHIVE_METHODS = [
  defineMethod({
    name: 'worktree.archive',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeArchive,
    handler: async (params, { runtime }) => {
      const hostId = resolvePairedCallerHostId(
        () => runtime.parts.catalog.listRepos(),
        params.worktree,
        params.hostId
      )
      return queueWorkspaceArchive(
        runtime,
        params.worktree,
        hostId,
        () => runtime.parts.workspaces.resolveWorktreeRemovalTarget(params.worktree, hostId),
        (target, selectedHost) =>
          runtime.parts.workspaces.archiveManagedWorktree(`id:${target.id}`, {
            ...(selectedHost ? { hostId: selectedHost } : {}),
            resolvedTarget: target
          })
      )
    }
  }),
  defineMethod({
    name: 'worktree.restore',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeRestore,
    handler: async (params, context) => {
      const { runtime } = context
      const hostId = resolvePairedCallerHostId(
        () => runtime.parts.catalog.listRepos(),
        params.worktree,
        params.hostId
      )
      // Fork (BAD-1857): Restore anyway on a nearly full disk counts only from a person.
      const forkRestoreAnyway = await forkPersonRestoreAnyway(context, params)
      // Fork (BAD-2030): an agent's restore runs only setup the host has approved.
      const forkAgent = 'forkRepoProgramsOff' in (await forkAgentCreateProgramsOff(context, params))
      return queueWorkspaceRestore(runtime, params.worktree, hostId, () =>
        runtime.parts.workspaces.restoreArchivedWorktree(params.worktree, {
          ...(hostId ? { hostId } : {}),
          ...(params.setupDecision ? { setupDecision: params.setupDecision } : {}),
          ...(forkRestoreAnyway ? { forkRestoreAnyway } : {}),
          ...(forkAgent ? { forkRepoProgramsOff: true as const } : {})
        })
      )
    }
  })
]
