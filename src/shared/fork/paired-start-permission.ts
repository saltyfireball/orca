// FORK.md "Paired start permission" (BAD-1568): the permission the requesting Orca decided for a
// chat-lineage start, sent along because the receiving Orca sees no coordinator chat of its own.
import { z } from 'zod'
import { AGENT_CHAT_PERMISSION_MODES } from '../agent-launch/permissions/agent-chat-permission-mode'

export const ForkPairedStartPermissionShape = {
  /** Fork (BAD-1568): what the requesting side's coordinator chat passes this worker. */
  forkCoordinatorPermission: z
    .object({
      agent: z.string().min(1).max(200).optional(),
      mode: z.enum(['own', ...AGENT_CHAT_PERMISSION_MODES]),
      ownerTurn: z.literal(true).optional()
    })
    .optional()
}
