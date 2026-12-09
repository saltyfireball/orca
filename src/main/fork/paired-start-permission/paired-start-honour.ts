// FORK.md "Paired start permission" (BAD-1568): the receiving side of a paired lineage start.
import type { CoordinatorChatPermission } from '../../runtime/rpc/methods/orchestration/worker/start/worker-chat-permission'

type HostPolicy = {
  agentPermissionDefault?: string
  agentPermissionOverrides?: Record<string, string | undefined>
}

type CarriedPermission = { agent?: string; mode: CoordinatorChatPermission['mode'] }

/** A paired requester's decision, never wider than this host's Settings: an agent set to Ask here
 *  stays Ask whatever the requester decided. Undefined when the start carries no decision. */
export function forkHonouredPairedPermission(start: {
  carried?: CarriedPermission
  agent?: string
  settings: () => HostPolicy
}): CoordinatorChatPermission | undefined {
  const { carried, agent, settings } = start
  if (!carried) {
    return undefined
  }
  const host = settings()
  const policy =
    (agent ? host.agentPermissionOverrides?.[agent] : undefined) ?? host.agentPermissionDefault
  // A decision with no agent named reads as another agent's, so its own settings do not carry over.
  const decided = { agent: carried.agent ?? '', mode: carried.mode }
  return policy === 'ask' ? { ...decided, mode: 'ask' } : decided
}
