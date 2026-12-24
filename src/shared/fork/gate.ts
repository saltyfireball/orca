// BAD-2016 (FORK.md "Build slots"): a machine-wide count of heavy slots (builds, test suites)
// that `orca gate run -- CMD` waits for, so parallel agents take turns. Shared by main, preload,
// the renderer and the CLI.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const FORK_GATE_DEFAULT_SLOTS = 2
export const FORK_GATE_MAX_SLOTS = 64
/** A holder or waiter that has not checked in for this long has crashed; its place frees. */
export const FORK_GATE_LEASE_MS = 15_000
/** How often `orca gate run` checks in while it waits and while its command runs. */
export const FORK_GATE_POLL_MS = 1_000
export const FORK_GATE_RENEW_MS = 4_000

export function forkGateSlotsOf(settings: { forkGateSlots?: number }): number {
  const value = settings.forkGateSlots
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(FORK_GATE_MAX_SLOTS, Math.max(1, Math.round(value)))
    : FORK_GATE_DEFAULT_SLOTS
}

/** BAD-2097: carries no ticket. The ticket gives the slot back, so only the caller it went to has it. */
export type ForkGateEntry = {
  /** What the caller runs, as it named it (`--label`, else the command line). */
  label: string
  /** When it took its slot (holders) or joined the queue (waiters). */
  since: number
}

export type ForkGateSnapshot = {
  slots: number
  holders: ForkGateEntry[]
  /** In the order they will get a slot. */
  waiting: ForkGateEntry[]
}

export type ForkGateAcquireResult = {
  ticket: string
  granted: boolean
  /** 1-based place in the queue while not granted. */
  position?: number
  slots: number
  inUse: number
}

export type ForkGateApi = {
  get: () => Promise<ForkGateSnapshot>
  onChanged: (callback: (snapshot: ForkGateSnapshot) => void) => () => void
}

export const FORK_GATE_CHANNELS = {
  /** main -> renderer: the slots or the queue changed. */
  changed: 'fork:gate:changed',
  get: 'fork:gate:get'
} as const

const Ticket = lazyZodSchema(() => z.string().trim().min(1).max(128))

// A plain empty object, like the fork's other no-argument methods (the mobile RPC fence).
export const ForkGateListParams = lazyZodSchema(() => z.object({}))

/** A first call takes no ticket; later calls pass the one it returned, which also checks in. */
export const ForkGateAcquireParams = lazyZodSchema(() =>
  z.object({ ticket: Ticket.optional(), label: z.string().trim().min(1).max(200) })
)

export const ForkGateTicketParams = lazyZodSchema(() => z.object({ ticket: Ticket }))
