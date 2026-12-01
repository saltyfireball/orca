// Worker archive (FORK.md, BAD-669): `orca orchestration worker-cleanup`, the "Clean up finished
// workers" actions and the sidebar's held reasons. `run` removes (or, as a dry run, lists) the
// finished workers' own workspaces on this host; with includeRemote it asks every paired server
// for its own part, since each server owns and archives its own workspaces.
import { defineMethod, type RpcContext } from '../../core'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { listEnvironments } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
  FORK_WORKER_CLEANUP_RUN_METHOD,
  ForkPairedBotHomes,
  ForkWorkerArchiveFocusParams,
  ForkWorkerArchiveStatusParams,
  ForkWorkerCleanupRunParams,
  type ForkWorkerCleanupResult
} from '../../../../../shared/fork/worker-archive'
import { boundedForkPairedCall } from '../../../../fork/paired-server-call/paired-server-call'
import { cleanUpPairedServers } from '../../../../fork/worker-archive/worker-archive-remote'
import { forkRemoteBotWorktrees } from '../../../../fork/worker-archive/worker-archive-remote-live'
import { noteForkWorkspaceFocus } from '../../../../fork/worker-archive/worker-archive-activity'
import { readLocalBotHomes } from '../../../../fork/worker-archive/worker-archive-bot-homes-announce'
import {
  forkBotHomesAnnouncer,
  forkRecordPairedBotHomes
} from '../../../../fork/worker-archive/worker-archive-parent-bot'
import {
  readForkWorkerArchiveStatus,
  runForkWorkerCleanupLocal
} from '../../../../fork/worker-archive/worker-archive-service'

async function withServers(
  local: ForkWorkerCleanupResult,
  params: ForkWorkerCleanupRunParams,
  ctx: RpcContext
): Promise<ForkWorkerCleanupResult> {
  const call = boundedForkPairedCall((environmentId, method, callParams, timeoutMs) =>
    ctx.runtime.callOrchestrationWorkerServer(environmentId, method, callParams, timeoutMs)
  )
  const botHomes = await readLocalBotHomes(ctx.runtime)
  const servers = await cleanUpPairedServers(
    {
      listEnvironments: () => listEnvironments(getAppEnvironment().getPath('userData')),
      callEnvironment: call,
      ...(botHomes ? { botHomes } : {}),
      ...(params.bot !== undefined
        ? { botWorktreesOn: forkRemoteBotWorktrees(ctx.runtime, params.bot) }
        : {})
    },
    params
  )
  return { ...local, servers }
}

export const FORK_WORKER_CLEANUP_METHODS = [
  defineMethod({
    name: FORK_WORKER_CLEANUP_RUN_METHOD,
    permission: 'workspace',
    params: ForkWorkerCleanupRunParams,
    handler: async (params, ctx): Promise<ForkWorkerCleanupResult> => {
      // BAD-1303: the calling machine's bot homes name workspaces nested under them here. Only a
      // paired computer sends them, and only for the installation its pairing first announced.
      if (params.botHomes) {
        forkRecordPairedBotHomes(
          ctx.runtime.getOrchestrationDb(),
          params.botHomes,
          forkBotHomesAnnouncer(ctx)
        )
      }
      // BAD-1031: one named server only: this host's own workspaces are not part of it.
      const local =
        params.includeRemote && params.environment !== undefined
          ? { dryRun: params.dryRun === true, enabled: true, rows: [], servers: [] }
          : await runForkWorkerCleanupLocal(ctx.runtime, {
              dryRun: params.dryRun === true,
              ...(params.bot !== undefined ? { bot: params.bot } : {}),
              ...(params.force ? { force: params.force } : {}),
              ...(params.only ? { only: params.only } : {}),
              ...(params.botWorktrees ? { botWorktrees: params.botWorktrees } : {})
            })
      return params.includeRemote ? withServers(local, params, ctx) : local
    }
  }),
  defineMethod({
    name: FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
    permission: 'workspace',
    params: ForkPairedBotHomes,
    handler: (params, ctx) => {
      forkRecordPairedBotHomes(ctx.runtime.getOrchestrationDb(), params, forkBotHomesAnnouncer(ctx))
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'fork.workerCleanup.status',
    permission: 'workspace',
    params: ForkWorkerArchiveStatusParams,
    handler: () => ({ status: readForkWorkerArchiveStatus() })
  }),
  defineMethod({
    name: 'fork.workerCleanup.focus',
    permission: 'workspace',
    params: ForkWorkerArchiveFocusParams,
    handler: (params) => {
      noteForkWorkspaceFocus(params.clientId, params.worktreeId)
      return { ok: true }
    }
  })
] as const
