// Fleet view (BAD-1503, FORK.md): what the host adds to `orca fleet waiting`, which reads the rest
// through methods every host already has.
import * as z from 'zod'

/** Questions one bot sent another for the owner that no reply has answered yet, on this host. */
export const FORK_FLEET_OWNER_REQUESTS_METHOD = 'fork.fleet.ownerRequests'

/** How far back the fleet looks for open asks, by default and at most. */
export const FLEET_WINDOW_DAYS = 7
export const FLEET_WINDOW_MAX_DAYS = 90
export const FLEET_OWNER_REQUESTS_MAX = 100

export const ForkFleetOwnerRequestsParams = z.object({
  days: z.number().int().min(1).max(FLEET_WINDOW_MAX_DAYS).optional()
})

export type FleetOwnerRequest = {
  /** The question's message id: what `orca orchestration reply --id` takes. */
  id: string
  from: string
  to: string
  subject: string
  text: string
  /** Epoch ms. */
  at: number
  /** The receiving bot's chat it was mailed to, when it is one. */
  chat: string | null
}

export type ForkFleetOwnerRequestsResult = { requests: FleetOwnerRequest[] }
