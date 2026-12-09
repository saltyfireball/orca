// Fork hooks for remote-owned-start.ts, a worker-start --on a server that owns its workers. That
// upstream file sits at max-lines, so its retry-launch and run-link imports come through here with
// the fork's hooks, one namespace import, and each hook is one call in the order it ran there
// (BAD-1640).
import type { z } from 'zod'
import type { WorkerStartParams } from '../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrchestrationWorkerServer } from '../runtime/orchestration/federation/environment-transport'
import type { RpcContext } from '../runtime/rpc/core'
import { resolveDispatchCallerWorktreeId } from '../runtime/rpc/methods/orchestration/orchestration-caller-workspace'
import { forkAgentProfileRemoteOwnedCarry } from './agent-profiles/agent-profile-remote-carry'
import {
  forkRemoteOwnedContractPreflight,
  forkRemoteOwnedContractWire
} from './completion-contract/contract-carry-start'
import { forkPairedStartPermissionCarry } from './paired-start-permission/paired-start-permission'
import { forkStartedByBotCarry } from './worker-archive/worker-started-by-bot-carry'

export {
  callRemoteStartWithRetryLaunchFallback,
  prepareRemoteOwnedRetryLaunch,
  withRemoteStartWarning
} from '../runtime/rpc/methods/orchestration/worker/start/worker-retry-launch-defaults'
export { openRemoteRunLink } from '../runtime/orchestration/db/remote-owned/remote-run-links'
export { forkRemoteOwnedContractWire }

type Params = z.infer<typeof WorkerStartParams>
type Caller = RpcContext['orchestrationCaller']
type Supports = (
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  capability: string
) => Promise<boolean>

/** BAD-798: a server that cannot gate the Task's checks or review is refused here. */
export function forkContractPreflight(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  params: Params,
  taskId: string | undefined,
  server: OrchestrationWorkerServer,
  supports: Supports
): Promise<void> {
  return forkRemoteOwnedContractPreflight(runtime, db, params, taskId, server.name, (capability) =>
    supports(runtime, server, capability)
  )
}

/** Adds the fork's carries to the lineage a start sends, as the spreads after upstream's did:
 *  BAD-1568, the coordinator's permission decision for a lineage start, for the server to honour;
 *  BAD-741, a --profile start's mode, account and preamble (refuses an older server). */
export async function forkLineageCarries(
  lineage: { chatLineage?: true },
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  caller: Caller,
  params: Params
): Promise<void> {
  const chatLineage = lineage.chatLineage === true
  Object.assign(
    lineage,
    await forkPairedStartPermissionCarry(runtime, server, caller, params, chatLineage)
  )
  Object.assign(lineage, await forkAgentProfileRemoteOwnedCarry(runtime, server))
}

/** BAD-763, BAD-798: the Task's checks and review; BAD-1038, BAD-1222: the bot and chat that started it. */
export async function forkStartCarry(
  contractWire: ReturnType<typeof forkRemoteOwnedContractWire>,
  runtime: OrcaRuntimeService,
  coordinator: Parameters<typeof forkStartedByBotCarry>[1],
  params: Params,
  ctx: { orchestrationCaller?: Caller }
) {
  return {
    ...contractWire,
    ...(await forkStartedByBotCarry(runtime, coordinator, () =>
      resolveDispatchCallerWorktreeId(runtime, params.from, ctx.orchestrationCaller)
    ))
  }
}
