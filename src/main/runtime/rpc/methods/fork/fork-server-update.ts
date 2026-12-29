// Server updates (FORK.md, SLRM-2310). On a server: fork.serverUpdate.status (workspace, read-only)
// and .apply / .rollback (host-admin: they make this host download and run new code). On a
// desktop: fork.servers.list (workspace) and .update / .rollback (host-admin), which call those on
// each paired server in turn, and .run to follow one. Neither side takes an address or a checksum
// from the caller; the server reads its release address and signer pin from its own settings.
import { defineMethod, type RpcContext } from '../../core'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import {
  FORK_SERVER_UPDATE_DEFAULT_INSTALL_CAP_MINUTES,
  FORK_SERVER_UPDATE_DEFAULT_TURN_WAIT_MINUTES,
  isForkReleaseVersion,
  pickForkServerUpdateSettings,
  readForkServerUpdateConfig,
  type ForkServerUpdateSettings
} from '../../../../../shared/fork/server-update'
import {
  ForkServersListParams,
  ForkServersRollbackParams,
  ForkServersRunParams,
  ForkServersUpdateParams,
  ForkServerUpdateApplyParams,
  ForkServerUpdateInstallWaitParams,
  ForkServerUpdateRollbackParams,
  ForkServerUpdateStatusParams,
  ForkUpdateInstallWaitResolveParams,
  type ForkUpdateInstallWaitResolveResult,
  type ForkServersListResult,
  type ForkServersRunResult,
  type ForkServerInstallWaitResult,
  type ForkServerUpdateStartResult,
  type ForkServerUpdateStatus
} from '../../../../../shared/fork/server-update-wire'
import { resolveForkRemoteInstallWait } from '../../../../fork/restart-guard/restart-guard-hooks'
import { forkServerInstallWaitStep } from '../../../../fork/server-update/server-install-wait'
import {
  forkChatInToolCall,
  forkInstallDeferral,
  listForkInstallTurns,
  liveForkServerUpdater
} from '../../../../fork/server-update/server-update-live'
import { listForkServers } from '../../../../fork/server-update/servers-fleet'
import { forkServerUpdatePerson } from '../../../../fork/server-update/server-update-person'
import { forkByHandPerson } from '../../../../fork/pairing-person/rpc-by-hand-person'

const RESTART_NOW_DETAIL =
  'Restart this host now to install the update it holds for busy agents, cutting their turns (fork.updateInstallWait.resolve).'
import { forkServersDeps, liveForkServersRuns } from '../../../../fork/server-update/servers-live'

function settings(ctx: RpcContext): ForkServerUpdateSettings | null {
  try {
    return pickForkServerUpdateSettings(ctx.runtime.parts.host.requireStore().getSettings())
  } catch {
    return null
  }
}

export const FORK_SERVER_UPDATE_METHODS = [
  defineMethod({
    name: 'fork.serverUpdate.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServerUpdateStatusParams,
    handler: async (_params, ctx): Promise<ForkServerUpdateStatus> =>
      liveForkServerUpdater().status(settings(ctx))
  }),
  defineMethod({
    name: 'fork.serverUpdate.apply',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServerUpdateApplyParams,
    // BAD-1683: an agent's install on this server waits for a person.
    handler: async (params, ctx): Promise<ForkServerUpdateStartResult> => {
      await forkServerUpdatePerson(ctx, params, 'This server', params, 'fork.serverUpdate.apply')
      return liveForkServerUpdater().apply(settings(ctx), params)
    }
  }),
  defineMethod({
    name: 'fork.serverUpdate.rollback',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServerUpdateRollbackParams,
    handler: async (params, ctx): Promise<ForkServerUpdateStartResult> => {
      await forkServerUpdatePerson(ctx, params, 'This server', params, 'fork.serverUpdate.rollback')
      return liveForkServerUpdater().rollback(settings(ctx), params)
    }
  }),
  defineMethod({
    // BAD-1211: an outside install (dotfiles orca-server) asks before it restarts this server.
    // BAD-1261: only turns the restart cuts hold it, and past the cap only those in a tool call.
    name: 'fork.serverUpdate.installWait',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServerUpdateInstallWaitParams,
    handler: async (params, ctx): Promise<ForkServerInstallWaitResult> => {
      const conf = readForkServerUpdateConfig(settings(ctx))
      const failed = 'error' in conf
      return forkServerInstallWaitStep(params, {
        turns: listForkInstallTurns,
        inToolCall: forkChatInToolCall,
        waitMinutes: failed ? FORK_SERVER_UPDATE_DEFAULT_TURN_WAIT_MINUTES : conf.turnWaitMinutes,
        capMinutes: failed
          ? FORK_SERVER_UPDATE_DEFAULT_INSTALL_CAP_MINUTES
          : conf.installCapMinutes,
        deferral: forkInstallDeferral,
        now: Date.now
      })
    }
  }),
  defineMethod({
    // BAD-1335: Restart Now or Stop Waiting for an install updater.install left waiting on busy agents.
    name: 'fork.updateInstallWait.resolve',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ForkUpdateInstallWaitResolveParams,
    handler: async (params, ctx): Promise<ForkUpdateInstallWaitResolveResult> => {
      // BAD-1827: Restart Now from an agent waits for a person; Stop Waiting goes at once.
      if (params.choice === 'now') {
        await forkByHandPerson(ctx, 'host-update', 'fork.updateInstallWait', RESTART_NOW_DETAIL)
      }
      return { resolved: resolveForkRemoteInstallWait(params.choice) }
    }
  }),
  defineMethod({
    name: 'fork.servers.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServersListParams,
    handler: async (_params, ctx): Promise<ForkServersListResult> =>
      listForkServers(forkServersDeps(ctx.runtime))
  }),
  defineMethod({
    name: 'fork.servers.update',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServersUpdateParams,
    handler: async (params, ctx): Promise<ForkServersRunResult> => {
      const version = params.version ?? getAppEnvironment().getVersion()
      if (!params.all && !params.servers?.length) {
        throw new Error('name the servers to update, or ask for all of them')
      }
      if (!isForkReleaseVersion(version)) {
        throw new Error(
          `${version} is not a release version (this desktop may be a local build); name one to install`
        )
      }
      // BAD-1683: an agent's update of any server, to any version, waits for a person.
      await forkServerUpdatePerson(
        ctx,
        params,
        params.all ? 'Every paired server' : `Servers ${params.servers!.join(', ')}`,
        { ...params, version },
        'orca servers update'
      )
      return liveForkServersRuns(ctx.runtime).start(
        {
          kind: 'update',
          version,
          servers: params.all ? undefined : params.servers,
          allowDowngrade: params.allowDowngrade,
          now: params.now,
          waitMinutes: params.waitMinutes
        },
        version
      )
    }
  }),
  defineMethod({
    name: 'fork.servers.rollback',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServersRollbackParams,
    handler: async (params, ctx): Promise<ForkServersRunResult> => {
      await forkServerUpdatePerson(
        ctx,
        params,
        `Server ${params.server}`,
        { now: params.now },
        'orca servers rollback'
      )
      return liveForkServersRuns(ctx.runtime).start(
        {
          kind: 'rollback',
          servers: [params.server],
          now: params.now,
          waitMinutes: params.waitMinutes
        },
        ''
      )
    }
  }),
  defineMethod({
    name: 'fork.servers.run',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServersRunParams,
    handler: async (params, ctx): Promise<ForkServersRunResult> => {
      const run = liveForkServersRuns(ctx.runtime).get(params.runId)
      if (!run) {
        throw new Error(`no server update run ${params.runId} on this desktop`)
      }
      return run
    }
  })
] as const
