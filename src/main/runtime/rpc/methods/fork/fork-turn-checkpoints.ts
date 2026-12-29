// BAD-678 (FORK.md "Turn checkpoints"): `orca checkpoint list|diff|restore|undo` ask the host that
// runs the workspace, since the shadow store lives in that host's data folder.
import { defineMethod, type RpcContext } from '../../core'
import {
  ForkTurnCheckpointsDiffParams,
  ForkTurnCheckpointsListParams,
  ForkTurnCheckpointsRestoreParams,
  ForkTurnCheckpointsUndoParams
} from '../../../../../shared/fork/turn-checkpoints'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  folderIdOfSelector,
  folderWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { forkTurnCheckpointService } from '../../../../fork/turn-checkpoints/turn-checkpoint-live'
import { forkLocalWorkspaceFolder } from '../../../../fork/workspace-folder/workspace-folder-path'

const ON_ANOTHER_HOST =
  'Checkpoints are kept on the machine that holds the files; this workspace is on another host.'

async function localWorkspacePath(ctx: RpcContext, selector: string) {
  const folderId = folderIdOfSelector(selector)
  const path = folderId
    ? forkLocalWorkspaceFolder(folderWorkspaceKey(folderId))
    : await localWorktreePath(ctx, selector)
  if (!path) {
    throw new Error(`${ON_ANOTHER_HOST} (Or this host does not know the folder workspace.)`)
  }
  const service = forkTurnCheckpointService()
  if (!service) {
    throw new Error('This Orca host has checkpoints switched off.')
  }
  return { path, service }
}

async function localWorktreePath(ctx: RpcContext, selector: string): Promise<string> {
  const worktree = await ctx.runtime.parts.catalog.showManagedWorktree(selector)
  if ((worktree.hostId ?? LOCAL_EXECUTION_HOST_ID) !== LOCAL_EXECUTION_HOST_ID) {
    throw new Error(ON_ANOTHER_HOST)
  }
  return worktree.path
}

export const FORK_TURN_CHECKPOINT_METHODS = [
  defineMethod({
    name: 'fork.turnCheckpoints.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkTurnCheckpointsListParams,
    handler: async (params, ctx) => {
      const { path, service } = await localWorkspacePath(ctx, params.worktree)
      return service.list(path)
    }
  }),
  defineMethod({
    name: 'fork.turnCheckpoints.diff',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkTurnCheckpointsDiffParams,
    handler: async (params, ctx) => {
      const { path, service } = await localWorkspacePath(ctx, params.worktree)
      return service.diff(path, params.id, { now: params.now, patch: params.patch })
    }
  }),
  defineMethod({
    name: 'fork.turnCheckpoints.restore',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkTurnCheckpointsRestoreParams,
    handler: async (params, ctx) => {
      const { path, service } = await localWorkspacePath(ctx, params.worktree)
      return service.restore(path, params.id, {
        force: params.force,
        deleteNew: params.deleteNew
      })
    }
  }),
  defineMethod({
    name: 'fork.turnCheckpoints.undo',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkTurnCheckpointsUndoParams,
    handler: async (params, ctx) => {
      const { path, service } = await localWorkspacePath(ctx, params.worktree)
      return service.undo(path, { force: params.force })
    }
  })
] as const
