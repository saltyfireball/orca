// Fleet view (BAD-1503, FORK.md): what the host adds to `orca fleet waiting`, which reads items through
// methods every host already has.
import * as z from 'zod'
import type { ForkWorkerCoordinator } from './agent-worker-line'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** The asks on this host that may wait on the owner: workers' open asks to a Run, with what the host
 *  knows of its coordinator, and questions one bot sent another for the owner that no reply answered. */
export const FORK_FLEET_OWNER_ASKS_METHOD = 'fork.fleet.ownerAsks'

/** How far back the fleet looks for open asks, by default and at most. */
export const FLEET_WINDOW_DAYS = 7
export const FLEET_WINDOW_MAX_DAYS = 90
export const FLEET_OWNER_REQUESTS_MAX = 100
/** Workers' open asks a host lists. Larger than the requests' cap so the asks of ended Runs, which
 *  `fleet waiting` only counts, do not crowd out a live one (BAD-1503 follow-up). */
export const FLEET_RUN_ASKS_MAX = 500

export const ForkFleetOwnerAsksParams = lazyZodSchema(() =>
  z.object({
    days: z.number().int().min(1).max(FLEET_WINDOW_MAX_DAYS).optional()
  })
)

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

/** A worker's question or escalation to a Run that nothing answered, from a worker whose task has not
 *  finished (its Dispatch and task are neither completed nor failed). */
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
