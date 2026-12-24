// BAD-2016 (FORK.md "Build slots"): this host's one set of slots, behind the `fork.gate.*` RPC
// methods and the workers panel's line. orcad installs no settings reader and keeps the default.
import {
  forkGateSlotsOf,
  type ForkGateAcquireResult,
  type ForkGateSnapshot
} from '../../../shared/fork/gate'
import { isProcessAlive } from '../../daemon/endpoint/identity/daemon-process-inspection'
import { ForkGateSlots, type ForkGateCaller } from './gate-slots'

let readSettings: () => { forkGateSlots?: number } | undefined = () => undefined
const slots = new ForkGateSlots(() => forkGateSlotsOf(readSettings() ?? {}))
const listeners = new Set<(snapshot: ForkGateSnapshot) => void>()
let timer: ReturnType<typeof setTimeout> | null = null
let lastShape = ''

function changed(): void {
  const shape = slots.shape()
  if (shape !== lastShape) {
    lastShape = shape
    const snapshot = slots.snapshot()
    for (const listener of listeners) {
      listener(snapshot)
    }
  }
  // Expired leases free only on a check: one wakes at the next lease end, and none while idle.
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  const expiry = slots.nextExpiry()
  if (expiry !== null) {
    timer = setTimeout(
      () => {
        timer = null
        slots.sweep()
        changed()
      },
      Math.max(0, expiry - Date.now()) + 50
    )
    timer.unref?.()
  }
}

export function installForkGateSettings(read: () => { forkGateSlots?: number } | undefined): void {
  readSettings = read
}

export function onForkGateChanged(listener: (snapshot: ForkGateSnapshot) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function forkGateSnapshot(): ForkGateSnapshot {
  slots.sweep()
  return slots.snapshot()
}

export async function forkGateAcquire(
  input: { ticket?: string; label: string },
  readCaller?: () => Promise<ForkGateCaller>
): Promise<ForkGateAcquireResult> {
  const result = slots.acquire(input, readCaller)
  changed()
  // Read before the answer goes: the connection it is read from closes after it.
  await slots.ownerOf(result.ticket)
  return result
}

export function forkGateRenew(ticket: string): { held: boolean } {
  const held = slots.renew(ticket)
  changed()
  return { held }
}

/** BAD-2097: false for a ticket another running process holds. Whoever knows the ticket may give it
 *  back once that process is gone (acquire and release as two commands), and so may a caller the
 *  host cannot name (a paired computer, a failed read). */
export async function forkGateRelease(
  ticket: string,
  readCaller?: () => Promise<ForkGateCaller>
): Promise<{ released: boolean }> {
  const [owner, caller] = await Promise.all([slots.ownerOf(ticket), readCaller?.() ?? null])
  if (owner !== null && caller !== null && owner !== caller && isProcessAlive(owner)) {
    return { released: false }
  }
  const released = slots.release(ticket)
  changed()
  return { released }
}

/** Tests: every slot and place empty again. */
export function resetForkGateForTests(): void {
  slots.clear()
  changed()
}
