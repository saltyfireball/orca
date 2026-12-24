// BAD-2016 (FORK.md "Build slots"): the slots and their queue. First in, first out; a holder or
// waiter that stops checking in for a lease frees its place, so a crashed caller never keeps one.
// BAD-2097: a ticket belongs to the process that asked for it, and no list shows it.
import { randomUUID } from 'node:crypto'
import {
  FORK_GATE_LEASE_MS,
  type ForkGateAcquireResult,
  type ForkGateEntry,
  type ForkGateSnapshot
} from '../../../shared/fork/gate'

/** The process that asked, as the host read it from the connection; null when it could not. */
export type ForkGateCaller = number | null

type Lease = ForkGateEntry & { ticket: string; seenAt: number; owner: Promise<ForkGateCaller> }

const UNKNOWN_CALLER: Promise<ForkGateCaller> = Promise.resolve(null)

export class ForkGateSlots {
  private readonly holders = new Map<string, Lease>()
  private readonly waiting = new Map<string, Lease>()

  constructor(
    private readonly readSlots: () => number,
    private readonly now: () => number = () => Date.now(),
    private readonly leaseMs = FORK_GATE_LEASE_MS
  ) {}

  /** Joins the queue, or checks in a ticket already in it; grants a free slot in queue order.
   *  `readCaller` runs only for a new ticket, and its place is taken before it answers. */
  acquire(
    input: { ticket?: string; label: string },
    readCaller: () => Promise<ForkGateCaller> = () => UNKNOWN_CALLER
  ): ForkGateAcquireResult {
    const at = this.now()
    this.sweep()
    const known = input.ticket
      ? (this.holders.get(input.ticket) ?? this.waiting.get(input.ticket))
      : undefined
    let ticket: string
    if (known) {
      known.seenAt = at
      ticket = known.ticket
    } else {
      // An unknown ticket expired (or the host restarted): it queues again at the back.
      ticket = randomUUID()
      const owner = readCaller()
      this.waiting.set(ticket, { ticket, label: input.label, since: at, seenAt: at, owner })
    }
    this.promote()
    const granted = this.holders.has(ticket)
    const position = granted ? undefined : [...this.waiting.keys()].indexOf(ticket) + 1
    return {
      ticket,
      granted,
      ...(position ? { position } : {}),
      slots: this.readSlots(),
      inUse: this.holders.size
    }
  }

  /** A holder checks in while its command runs; false once its lease is gone. */
  renew(ticket: string): boolean {
    this.sweep()
    const lease = this.holders.get(ticket)
    if (lease) {
      lease.seenAt = this.now()
    }
    return Boolean(lease)
  }

  /** The process a ticket went to; null when it is unknown or there is no such ticket. */
  ownerOf(ticket: string): Promise<ForkGateCaller> {
    return (this.holders.get(ticket) ?? this.waiting.get(ticket))?.owner ?? UNKNOWN_CALLER
  }

  release(ticket: string): boolean {
    const released = this.holders.delete(ticket) || this.waiting.delete(ticket)
    this.promote()
    return released
  }

  /** Drops leases that stopped checking in and fills the slots they held. True if anything moved. */
  sweep(): boolean {
    const before = this.holders.size + this.waiting.size
    const cutoff = this.now() - this.leaseMs
    for (const map of [this.holders, this.waiting]) {
      for (const [ticket, lease] of map) {
        if (lease.seenAt < cutoff) {
          map.delete(ticket)
        }
      }
    }
    const promoted = this.promote()
    return promoted || before !== this.holders.size + this.waiting.size
  }

  /** When the next lease runs out if nobody checks in, or null with nothing held or waiting. */
  nextExpiry(): number | null {
    const seen = [...this.holders.values(), ...this.waiting.values()].map((lease) => lease.seenAt)
    return seen.length > 0 ? Math.min(...seen) + this.leaseMs : null
  }

  clear(): void {
    this.holders.clear()
    this.waiting.clear()
  }

  get busy(): boolean {
    return this.holders.size + this.waiting.size > 0
  }

  snapshot(): ForkGateSnapshot {
    const entry = ({ label, since }: Lease): ForkGateEntry => ({ label, since })
    return {
      slots: this.readSlots(),
      holders: [...this.holders.values()].map(entry),
      waiting: [...this.waiting.values()].map(entry)
    }
  }

  /** Changes whenever a slot or place moves; for this process only, since it names the tickets. */
  shape(): string {
    return [this.readSlots(), [...this.holders.keys()], [...this.waiting.keys()]].join('|')
  }

  private promote(): boolean {
    let moved = false
    const slots = this.readSlots()
    for (const [ticket, lease] of this.waiting) {
      if (this.holders.size >= slots) {
        break
      }
      this.waiting.delete(ticket)
      // A full lease from the grant: the waiter learns of it on its next check-in.
      this.holders.set(ticket, { ...lease, since: this.now(), seenAt: this.now() })
      moved = true
    }
    return moved
  }
}
