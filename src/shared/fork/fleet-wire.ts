// Fleet view (BAD-1503, FORK.md): what the host adds to `orca fleet waiting`, which reads items through
// methods every host already has.
import * as z from 'zod'
import type { ForkWorkerCoordinator } from './agent-worker-line'

/** The asks on this host that may wait on the owner: workers' open asks to a Run, with what the host
 *  knows of its coordinator, and questions one bot sent another for the owner that no reply answered. */
export const FORK_FLEET_OWNER_ASKS_METHOD = 'fork.fleet.ownerAsks'

/** How far back the fleet looks for open asks, by default and at most. */
export const FLEET_WINDOW_DAYS = 7
export const FLEET_WINDOW_MAX_DAYS = 90
export const FLEET_OWNER_REQUESTS_MAX = 100

export const ForkFleetOwnerAsksParams = z.object({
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

/** A worker's question or escalation to a Run that nothing answered. */
export type FleetRunAsk = {
  id: string
  type: string
  from: string
  to: string
  subject: string
  text: string
  at: number
  coordinator: ForkWorkerCoordinator
}

export type ForkFleetOwnerAsksResult = { runAsks: FleetRunAsk[]; requests: FleetOwnerRequest[] }
