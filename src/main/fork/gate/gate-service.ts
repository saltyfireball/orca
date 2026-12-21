// BAD-2016 (FORK.md "Build slots"): this host's one set of slots, behind the `fork.gate.*` RPC
// methods and the workers panel's line. orcad installs no settings reader and keeps the default.
import {
  forkGateSlotsOf,
  type ForkGateAcquireResult,
  type ForkGateSnapshot
} from '../../../shared/fork/gate'
import { ForkGateSlots } from './gate-slots'

let readSettings: () => { forkGateSlots?: number } | undefined = () => undefined
const slots = new ForkGateSlots(() => forkGateSlotsOf(readSettings() ?? {}))
const listeners = new Set<(snapshot: ForkGateSnapshot) => void>()
let timer: ReturnType<typeof setTimeout> | null = null
let lastShape = ''

function shapeOf(snapshot: ForkGateSnapshot): string {
  const ids = (entries: { ticket: string }[]) => entries.map((entry) => entry.ticket).join(',')
  return `${snapshot.slots}|${ids(snapshot.holders)}|${ids(snapshot.waiting)}`
}

function changed(): void {
  const snapshot = slots.snapshot()
  const shape = shapeOf(snapshot)
  if (shape !== lastShape) {
    lastShape = shape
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

export function forkGateAcquire(input: { ticket?: string; label: string }): ForkGateAcquireResult {
  const result = slots.acquire(input)
  changed()
  return result
}

export function forkGateRenew(ticket: string): { held: boolean } {
  const held = slots.renew(ticket)
  changed()
  return { held }
}

export function forkGateRelease(ticket: string): { released: boolean } {
  const released = slots.release(ticket)
  changed()
  return { released }
}
