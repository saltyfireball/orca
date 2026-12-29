// BAD-677 (FORK.md "Worktree snapshots"): `orca worktree snapshots|restore|prune` ask the host that
// owns the projects, since the snapshot refs live in its repositories.
import { defineMethod } from '../../core'
import { forkPersonRestoreAnyway } from '../../../../fork/low-disk-create/restore-anyway'
import { forkAgentCreateProgramsOff } from '../../../../fork/repo-programs-off/agent-create-caller'
import { forkProjectWorktreeRestore } from '../../../../fork/repo-programs-off/workspace-creation-hooks'
import {
  ForkWorktreeSnapshotsListParams,
  ForkWorktreeSnapshotsPruneParams,
  ForkWorktreeSnapshotsRestoreParams
} from '../../../../../shared/fork/worktree-snapshots'
import {
  listForkWorktreeSnapshots,
  pruneForkWorktreeSnapshots,
  restoreForkWorktreeSnapshot
} from '../../../../fork/worktree-snapshots/worktree-snapshot-service'

export const FORK_WORKTREE_SNAPSHOT_METHODS = [
  defineMethod({
    name: 'fork.worktreeSnapshots.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWorktreeSnapshotsListParams,
    handler: async (params, { runtime }) =>
      listForkWorktreeSnapshots(runtime.parts.host.requireStore(), params.repo)
  }),
  defineMethod({
    name: 'fork.worktreeSnapshots.restore',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWorktreeSnapshotsRestoreParams,
    handler: async (params, context) => {
      const { runtime } = context
      const store = runtime.parts.host.requireStore()
      // BAD-2231: an agent's checkout in an untrusted project runs no repository program.
      const caller = await forkAgentCreateProgramsOff(context, params)
      return restoreForkWorktreeSnapshot(
        store,
        {
          id: params.id,
          ...(params.repo ? { repo: params.repo } : {}),
          ...(params.path ? { path: params.path } : {}),
          restoreAnyway: await forkPersonRestoreAnyway(context, params)
        },
        (repo, restore) => forkProjectWorktreeRestore(caller, runtime, store, repo, restore)
      )
    }
  }),
  defineMethod({
    name: 'fork.worktreeSnapshots.prune',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWorktreeSnapshotsPruneParams,
    handler: async (params, { runtime }) =>
      pruneForkWorktreeSnapshots(runtime.parts.host.requireStore(), params.repo)
  })
] as const
