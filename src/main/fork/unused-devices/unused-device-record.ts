// BAD-2374 (FORK.md "A device nobody uses loses its access"): when each paired device was last used and
// where its end stands, kept in fork-unused-devices.json. The device row's own last-seen time cannot
// say it: a refused device moves it by knocking.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { UNUSED_DEVICES_FILE } from '#shared/fork/pairing-files'
import {
  UNUSED_DEVICE_DAYS,
  UNUSED_DEVICE_WARNING_DAYS,
  type ForkUnusedDeviceAccess
} from '#shared/fork/unused-device-access'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeForkSecureJson } from '../secure-write/fork-secure-write'

const DAY = 24 * 60 * 60_000
const UNUSED_MS = UNUSED_DEVICE_DAYS * DAY
const WARN_AFTER_MS = UNUSED_MS - UNUSED_DEVICE_WARNING_DAYS * DAY

const EntrySchema = lazyZodSchema(() =>
  z.object({
    usedAt: z.number(),
    /** Set once the owner was told; `days` counts the days since on which this host ran. */
    warning: z.object({ days: z.number(), countedAt: z.number() }).optional(),
    endedAt: z.number().optional(),
    /** The owner's choice; without one a server is kept. */
    keep: z.boolean().optional(),
    server: z.literal(true).optional()
  })
)
type Entry = z.infer<typeof EntrySchema>

const FileSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), devices: z.record(z.string(), EntrySchema) })
)

/** A device this host tracks: `lastSeenAt` from its row, `connected` while a socket of it is open. */
type TrackedDevice = { deviceId: string; lastSeenAt: number; connected: boolean }

function isKept(entry: Entry): boolean {
  return entry.keep ?? entry.server === true
}

export class UnusedDeviceRecord {
  private readonly path: string
  private readonly entries: Map<string, Entry>
  private writing: Promise<unknown> = Promise.resolve()
  /** A write that has not begun yet; it takes every change made until it does. */
  private queued: Promise<boolean> | null = null

  constructor(userDataPath: string) {
    this.path = join(userDataPath, UNUSED_DEVICES_FILE)
    this.entries = this.read()
  }

  hasEnded(deviceId: string): boolean {
    return this.entries.get(deviceId)?.endedAt !== undefined
  }

  /** A device first met here counts from now, so none ends at the update. */
  used(deviceId: string, now: number, server = false): void {
    const entry = this.entries.get(deviceId)
    if (entry?.endedAt !== undefined) {
      return
    }
    const { warning, ...rest } = entry ?? { usedAt: now }
    const marksServer = server && rest.server !== true
    this.entries.set(deviceId, { ...rest, usedAt: now, ...(server ? { server } : {}) })
    if (!entry || warning || marksServer) {
      void this.save()
    }
  }

  /** Moves every count on; returns the devices to warn of and those that ended now. */
  sweep(devices: readonly TrackedDevice[], now: number): { warned: string[]; ended: string[] } {
    const warned: string[] = []
    const ended: string[] = []
    for (const { deviceId, lastSeenAt, connected } of devices) {
      const entry = this.entries.get(deviceId)
      if (!entry || connected) {
        this.used(deviceId, now)
        continue
      }
      if (entry.endedAt !== undefined) {
        continue
      }
      // A clock that was ahead left a time still to come; the row's own time may be newer than ours.
      entry.usedAt = Math.min(entry.usedAt, now)
      if (lastSeenAt <= now) {
        entry.usedAt = Math.max(entry.usedAt, lastSeenAt)
      }
      const unusedMs = now - entry.usedAt
      if (isKept(entry) || unusedMs < WARN_AFTER_MS) {
        delete entry.warning
      } else if (!entry.warning) {
        entry.warning = { days: 0, countedAt: now }
        warned.push(deviceId)
      } else if (now < entry.warning.countedAt) {
        entry.warning.countedAt = now
      } else if (now - entry.warning.countedAt >= DAY) {
        // One day at most each time: a clock that jumps, or a host that was off, uses up no warning.
        entry.warning = { days: entry.warning.days + 1, countedAt: now }
      }
      if (
        unusedMs >= UNUSED_MS &&
        entry.warning !== undefined &&
        entry.warning.days >= UNUSED_DEVICE_WARNING_DAYS
      ) {
        entry.endedAt = now
        delete entry.warning
        ended.push(deviceId)
      }
    }
    return { warned, ended }
  }

  keep(deviceId: string, keep: boolean, now: number): void {
    const { warning: _told, ...entry } = this.entries.get(deviceId) ?? { usedAt: now }
    // Given up, the count starts again: the days it was kept are not held against it.
    this.entries.set(deviceId, { ...entry, usedAt: now, keep })
  }

  letBackIn(deviceId: string, now: number): void {
    const entry = this.entries.get(deviceId)
    if (entry?.endedAt !== undefined) {
      const { endedAt: _ended, ...rest } = entry
      this.entries.set(deviceId, { ...rest, usedAt: now })
    }
  }

  accessOf(deviceId: string, now: number): ForkUnusedDeviceAccess | null {
    const entry = this.entries.get(deviceId)
    if (!entry) {
      return null
    }
    if (entry.endedAt !== undefined) {
      return { state: 'ended', endedAt: entry.endedAt, lastUsedAt: entry.usedAt }
    }
    if (isKept(entry)) {
      return { state: 'kept', by: entry.keep ? 'person' : 'server' }
    }
    const { warning } = entry
    const warningEnds = warning
      ? warning.countedAt + (UNUSED_DEVICE_WARNING_DAYS - warning.days) * DAY
      : now + UNUSED_DEVICE_WARNING_DAYS * DAY
    return {
      state: 'counting',
      endsAt: Math.max(entry.usedAt + UNUSED_MS, warningEnds),
      warned: warning !== undefined
    }
  }

  /** Forgets devices whose pairing is gone. */
  retain(deviceIds: ReadonlySet<string>): void {
    for (const id of this.entries.keys()) {
      if (!deviceIds.has(id)) {
        this.entries.delete(id)
      }
    }
  }

  /** Resolves whether the record as it is now landed. */
  save(): Promise<boolean> {
    this.queued ??= this.writing.then(() => {
      this.queued = null
      const write = writeForkSecureJson(this.path, {
        version: 1,
        devices: Object.fromEntries(this.entries)
      }).then(
        () => true,
        (error: unknown) => {
          console.error('[unused devices] Could not save when devices were last used:', error)
          return false
        }
      )
      this.writing = write
      return write
    })
    return this.queued
  }

  /** Without a readable record every count starts again: nothing ends that was not warned of. */
  private read(): Map<string, Entry> {
    try {
      return new Map(
        Object.entries(FileSchema.parse(JSON.parse(readFileSync(this.path, 'utf8'))).devices)
      )
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.error('[unused devices] Could not read when devices were last used:', error)
      }
      return new Map()
    }
  }
}
