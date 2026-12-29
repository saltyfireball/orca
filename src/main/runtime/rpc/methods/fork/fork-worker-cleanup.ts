// Worker archive (FORK.md, BAD-669): `orca orchestration worker-cleanup`, the "Clean up finished
// workers" actions and the sidebar's held reasons. `run` removes (or, as a dry run, lists) the
// finished workers' own workspaces on this host; with includeRemote it asks every paired server
// for its own part, since each server owns and archives its own workspaces.
import { defineMethod, type RpcContext } from '../../core'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { listEnvironments } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  FORK_WORKER_CLEANUP_BOT_HOMES_CLAIMS_METHOD,
  FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
  FORK_WORKER_CLEANUP_BOT_HOMES_RESET_METHOD,
  FORK_WORKER_CLEANUP_RUN_METHOD,
  ForkBotHomesResetParams,
  ForkPairedBotHomes,
  ForkWorkerArchiveFocusParams,
  ForkWorkerArchiveStatusParams,
  ForkWorkerCleanupRunParams,
  type ForkWorkerCleanupResult
} from '../../../../../shared/fork/worker-archive'
import { boundedForkPairedCall } from '../../../../fork/paired-server-call/paired-server-call'
import { forkRequireOwnerPerson } from '../../../../fork/pairing-person/pairing-person-rpc'
import { cleanUpPairedServers } from '../../../../fork/worker-archive/worker-archive-remote'
import { forkRemoteBotWorktrees } from '../../../../fork/worker-archive/worker-archive-remote-live'
import { noteForkWorkspaceFocus } from '../../../../fork/worker-archive/worker-archive-activity'
import {
  noteForkBotHomesRefusal,
  readForkBotHomesRefusals,
  readLocalBotHomes
} from '../../../../fork/worker-archive/worker-archive-bot-homes-announce'
import {
  ForkBotHomesClaimedError,
  forkBotHomesAnnouncer,
  forkReadBotHomesClaims,
  forkRecordPairedBotHomes,
  forkResetBotHomesClaim,
  openForkBotHomesDatabase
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
    ctx.runtime.parts.orchestration.callOrchestrationWorkerServer(
      environmentId,
      method,
      callParams,
      timeoutMs
    )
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
  for (const server of servers) {
    if (server.environmentId && server.ok) {
      noteForkBotHomesRefusal(server.environmentId, server.name, server.botHomesRefused)
    }
  }
  return { ...local, servers }
}

/** Installations whose claim refused another device's announce; no device ids, status is open to workspaces. */
function refusedClaims(): { installationId: string; refusedAt: string }[] {
  try {
    return forkReadBotHomesClaims().flatMap((claim) =>
      claim.refusedAt ? [{ installationId: claim.installationId, refusedAt: claim.refusedAt }] : []
    )
  } catch {
    return []
  }
}

export const FORK_WORKER_CLEANUP_METHODS = [
  defineMethod({
    name: FORK_WORKER_CLEANUP_RUN_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWorkerCleanupRunParams,
    handler: async (params, ctx): Promise<ForkWorkerCleanupResult> => {
      // BAD-1303: the calling machine's bot homes name workspaces nested under them here. Only a
      // paired computer sends them, and only for the installation its pairing first announced.
      // BAD-1375: a claim another device holds does not fail the cleanup: what the stored homes
      // prove is cleaned and the refusal is named in the answer. A local caller or phone still fails.
      let botHomesRefused: string | undefined
      if (params.botHomes) {
        const announcer = forkBotHomesAnnouncer(ctx)
        try {
          await openForkBotHomesDatabase(ctx.runtime)
          await forkRecordPairedBotHomes(params.botHomes, announcer)
        } catch (error) {
          if (!(error instanceof ForkBotHomesClaimedError)) {
            throw error
          }
          botHomesRefused = error.message
        }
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
      const answered = params.includeRemote ? await withServers(local, params, ctx) : local
      return botHomesRefused ? { ...answered, botHomesRefused } : answered
    }
  }),
  defineMethod({
    name: FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkPairedBotHomes,
    handler: async (params, ctx) => {
      const announcer = forkBotHomesAnnouncer(ctx)
      await openForkBotHomesDatabase(ctx.runtime)
      await forkRecordPairedBotHomes(params, announcer)
      return { ok: true }
    }
  }),
  // BAD-1375: the claims on this server and the announces they refused (read), and the owner's reset.
  defineMethod({
    name: FORK_WORKER_CLEANUP_BOT_HOMES_CLAIMS_METHOD,
    permission: 'pairing-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWorkerArchiveStatusParams,
    handler: () => ({
      claims: forkReadBotHomesClaims()
    })
  }),
  defineMethod({
    name: FORK_WORKER_CLEANUP_BOT_HOMES_RESET_METHOD,
    // pairing-admin is never granted to a paired computer: only this host's owner resets a claim,
    // so a paired device cannot clear the claim of another and take the installation over.
    permission: 'pairing-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkBotHomesResetParams,
    handler: async (params, ctx) => {
      // BAD-1393: an agent's reset waits for a person.
      await forkRequireOwnerPerson(
        ctx,
        'reset-bot-homes',
        params,
        `Installation: ${params.installationId}.`
      )
      await openForkBotHomesDatabase(ctx.runtime)
      return forkResetBotHomesClaim(params.installationId)
    }
  }),
  defineMethod({
    name: 'fork.workerCleanup.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWorkerArchiveStatusParams,
    handler: () => {
      return {
        status: readForkWorkerArchiveStatus(),
        // This computer's announces a server refused, and the claims here that refused one.
        botHomesRefusals: readForkBotHomesRefusals(),
        botHomesRefused: refusedClaims()
      }
    }
  }),
  defineMethod({
    name: 'fork.workerCleanup.focus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWorkerArchiveFocusParams,
    handler: (params) => {
      noteForkWorkspaceFocus(params.clientId, params.worktreeId)
      return { ok: true }
    }
  })
] as const
