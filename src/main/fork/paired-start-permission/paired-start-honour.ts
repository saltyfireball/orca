// FORK.md "Paired start permission" (BAD-1568): the receiving side of a paired lineage start.
import type { CoordinatorChatPermission } from '../../runtime/rpc/methods/orchestration/worker/start/worker-chat-permission'

type HostPolicy = {
  agentPermissionDefault?: string
  agentPermissionOverrides?: Record<string, string | undefined>
}

/** A paired requester's decision, or Ask without one. Never wider than this host's Settings: an
 *  agent set to Ask here stays Ask whatever the requester decided. */
export function forkHonouredPairedPermission(
  ask: CoordinatorChatPermission,
  start: { carried?: CoordinatorChatPermission; agent?: string; settings: () => HostPolicy }
): CoordinatorChatPermission {
  const { carried, agent, settings } = start
  if (!carried) {
    return ask
  }
  const host = settings()
  const policy =
    (agent ? host.agentPermissionOverrides?.[agent] : undefined) ?? host.agentPermissionDefault
  return policy === 'ask' ? ask : carried
}
