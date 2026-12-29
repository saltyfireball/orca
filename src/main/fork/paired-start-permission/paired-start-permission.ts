// FORK.md "Paired start permission" (BAD-1568): the receiving Orca sees no coordinator chat of its
// own. The requesting Orca already decides its coordinator's permission (its saved mode, Ask while a
// switch is pending); it sends that decision with the start and the receiving Orca honours it, held
// to its own Settings.
import type { z } from 'zod'
import type { WorkerStartParams } from '../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { ORCHESTRATION_FORK_PAIRED_START_PERMISSION_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS } from '../../../shared/orchestration/orchestration-timing-budgets'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationWorkerServer } from '../../runtime/orchestration/federation/environment-transport'
import { getOrchestrationPeerCapabilityCache } from '../../runtime/orchestration/federation/orchestration-peer-capability-cache'
import type { OrchestrationEntryCaller } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { snapshotCoordinatorChatPermission } from '../../runtime/rpc/methods/orchestration/worker/start/worker-chat-permission'
import type { CoordinatorChatPermission } from '../../runtime/rpc/methods/orchestration/worker/start/worker-chat-permission'

/** The decision to send with a lineage start; nothing for a server too old to read it (it applies its own default)
 *  or a caller with no coordinator chat. */
export async function forkPairedStartPermissionCarry(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  caller: OrchestrationEntryCaller | undefined,
  _params: z.infer<typeof WorkerStartParams>,
  chatLineage: boolean
): Promise<{ forkCoordinatorPermission?: CoordinatorChatPermission }> {
  if (!chatLineage) {
    return {}
  }
  const decision = snapshotCoordinatorChatPermission(caller)
  if (!decision) {
    return {}
  }
  const supported = await getOrchestrationPeerCapabilityCache(runtime).resolve({
    peerFingerprint: server.peerFingerprint,
    expectedRuntimeEpoch: null,
    capability: ORCHESTRATION_FORK_PAIRED_START_PERMISSION_RUNTIME_CAPABILITY,
    probe: async () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get answers RuntimeStatus; the cache reads only its capabilities and runtime ID.
      (await runtime.parts.orchestration.callOrchestrationWorkerServer(
        server.environmentId,
        'status.get',
        undefined,
        ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
        undefined,
        { expectedEnvironmentPairingRevision: server.pairingRevision }
      )) as RuntimeStatus
  })
  return supported.supported ? { forkCoordinatorPermission: decision } : {}
}
