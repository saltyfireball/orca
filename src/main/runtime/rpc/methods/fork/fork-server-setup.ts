// Set up on a server (FORK.md, SLRM-2312): fork.serverSetup.plan and .readiness answer for this
// machine as the server a project is being set up on; fork.serverSetup.run sets a project up on
// one of this machine's paired servers, for the CLI.
import { defineMethod, type RpcContext } from '../../core'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { listEnvironments } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  FORK_SERVER_SETUP_PLAN_METHOD,
  FORK_SERVER_SETUP_READINESS_METHOD,
  FORK_SERVER_SETUP_RUN_METHOD,
  ForkServerSetupPlanParams,
  ForkServerSetupReadinessParams,
  ForkServerSetupRunParams,
  type ForkServerSetupPlan,
  type ForkServerSetupReadinessResult,
  type ForkServerSetupRunResult
} from '../../../../../shared/fork/server-setup-wire'
import type { ForkServerSetupSettings } from '../../../../../shared/fork/server-setup'
import {
  createForkServerSetupHostDeps,
  planForkServerSetup,
  readForkServerSetupReadiness
} from '../../../../fork/server-setup/server-setup-host'
import {
  runForkServerSetupOnEnvironment,
  type ForkServerSetupRunDeps
} from '../../../../fork/server-setup/server-setup-run'

// The environment doctor loads on first use, so it stays out of the startup chunks every CLI
// entry and worker loads (the main chunk budgets, BAD-1581).
async function loadDoctor() {
  const [{ runEnvironmentDoctor }, { createHostEnvironmentDoctorDeps }] = await Promise.all([
    import('../../../../environment-doctor/environment-doctor'),
    import('../../../../environment-doctor/environment-doctor-host')
  ])
  const doctor = createHostEnvironmentDoctorDeps({ refreshShellPath: true })
  return {
    run: (path: string) => runEnvironmentDoctor({ worktreePath: path }, doctor),
    find: (commands: readonly string[]) => doctor.findCommands(commands)
  }
}

function hostDeps() {
  let loaded: ReturnType<typeof loadDoctor> | undefined
  const doctor = () => (loaded ??= loadDoctor())
  return createForkServerSetupHostDeps({
    runDoctor: async (path) => (await doctor()).run(path),
    findCommands: async (commands) => (await doctor()).find(commands)
  })
}

function settings(ctx: RpcContext): ForkServerSetupSettings | null {
  try {
    return ctx.runtime.parts.host.requireStore().getSettings() as ForkServerSetupSettings
  } catch {
    // A host without a settings store uses the defaults.
    return null
  }
}

/** This host's wiring for fork.serverSetup.run; batch start (SLRM-2406) sets servers up through it. */
export function forkServerSetupRunDeps(ctx: RpcContext): ForkServerSetupRunDeps {
  return {
    settings: () => settings(ctx),
    listEnvironments: () => listEnvironments(getAppEnvironment().getPath('userData')),
    listProjects: () => ctx.runtime.listProjects(),
    listRepos: () => ctx.runtime.parts.catalog.listRepos(),
    callEnvironment: (environmentId, method, callParams, timeoutMs) =>
      ctx.runtime.parts.orchestration.callOrchestrationWorkerServer(
        environmentId,
        method,
        callParams,
        timeoutMs
      )
  }
}

export const FORK_SERVER_SETUP_METHODS = [
  defineMethod({
    name: FORK_SERVER_SETUP_PLAN_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServerSetupPlanParams,
    handler: async (params): Promise<ForkServerSetupPlan> => planForkServerSetup(params, hostDeps())
  }),
  defineMethod({
    name: FORK_SERVER_SETUP_READINESS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServerSetupReadinessParams,
    handler: async (params): Promise<ForkServerSetupReadinessResult> =>
      readForkServerSetupReadiness(params.path, hostDeps())
  }),
  defineMethod({
    name: FORK_SERVER_SETUP_RUN_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkServerSetupRunParams,
    handler: async (params, ctx): Promise<ForkServerSetupRunResult> =>
      runForkServerSetupOnEnvironment(forkServerSetupRunDeps(ctx), params)
  })
] as const
