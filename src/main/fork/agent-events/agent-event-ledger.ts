// Fork (BAD-1097, FORK.md "Agent event triggers"): what bounds agent-event starts, kept apart from
// run history so run retention can never lift a bound. `fork-agent-event-ledger.json` beside the
// automation store (orca-data.json) in the app's data folder, mode 0600, written atomically: the
// host's admitted start times (last two hours), each automation's agent-event streak, the
// occurrences already started or refused (last 24 hours), the refusals counted per automation, and
// when each automation's bot was last told a limit tripped (BAD-1126).
// BAD-1647: memory is the truth. The file is read once when the ledger is made (at start, a
// baseline row); every write goes through one ordered async queue, an admitted start's before its
// run is created, and quit waits for the last.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { AGENT_EVENT_HOST_RUNS_PER_HOUR } from './agent-event-limits'

export const AGENT_EVENT_LEDGER_FILE_NAME = 'fork-agent-event-ledger.json'
const VERSION = 1
const HOUR_MS = 60 * 60_000
const START_KEEP_MS = 2 * HOUR_MS
const KEY_KEEP_MS = 24 * HOUR_MS
/** Admitted keys are at most 60 an hour host-wide (1,440 a day); refused ones have their own cap. */
const MAX_ADMITTED_KEYS = 2_000
const MAX_REFUSED_KEYS = 2_000
const MAX_AUTOMATIONS = 1_000
/** Refusals only count up, so they are written a moment later in one write, not one per event. */
const REFUSAL_SAVE_DELAY_MS = 1_000

export type AgentEventRefusalKind = 'host' | 'streak' | 'depth'
const KINDS: readonly AgentEventRefusalKind[] = ['host', 'streak', 'depth']

type Refusals = Record<AgentEventRefusalKind, number>
type LedgerData = {
  version: typeof VERSION
  /** When each admitted agent-event start was, across every automation. */
  starts: number[]
  /** Agent-event starts admitted in a row per automation since a person last ran it. */
  streaks: Record<string, number>
  /** Hash of automation id and event key, to when it was admitted. */
  admitted: Record<string, number>
  /** The same for refused starts, kept apart so a refusal flood never evicts an admitted key. */
  refused: Record<string, number>
  /** Refusals counted per automation, ever. */
  refusals: Record<string, Refusals>
  /** When the automation's bot was told its streak, or the host cap, refused it (BAD-1126). */
  noticed: Record<string, TripNotices>
}

/** The limits whose trips the automation's bot is told of. */
export type AgentEventTripKind = Extract<AgentEventRefusalKind, 'host' | 'streak'>
type TripNotices = Partial<Record<AgentEventTripKind, number>>

const empty = (): LedgerData => ({
  version: VERSION,
  starts: [],
  streaks: {},
  admitted: {},
  refused: {},
  refusals: {},
  noticed: {}
})

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

function record<T>(value: unknown, keep: (entry: unknown) => entry is T, max: number) {
  const out: Record<string, T> = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return out
  }
  for (const [key, entry] of Object.entries(value).slice(-max)) {
    if (key.length <= 128 && keep(entry)) {
      out[key] = entry
    }
  }
  return out
}

const isTripNotices = (value: unknown): value is TripNotices =>
  typeof value === 'object' &&
  value !== null &&
  (['host', 'streak'] as const).every((kind) => {
    const at = (value as Record<string, unknown>)[kind]
    return at === undefined || isTime(at)
  })

const isRefusals = (value: unknown): value is Refusals =>
  typeof value === 'object' &&
  value !== null &&
  KINDS.every((kind) => isCount((value as Record<string, unknown>)[kind]))

/** The ledger in `raw`; null when it is not a JSON object (a corrupt file). */
export function parseAgentEventLedger(raw: string): LedgerData | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return null
  }
  const row = data as Record<string, unknown>
  return {
    version: VERSION,
    starts: Array.isArray(row.starts) ? row.starts.filter(isTime).slice(-10_000) : [],
    streaks: record(row.streaks, isCount, MAX_AUTOMATIONS),
    admitted: record(row.admitted, isTime, MAX_ADMITTED_KEYS),
    refused: record(row.refused, isTime, MAX_REFUSED_KEYS),
    refusals: record(row.refusals, isRefusals, MAX_AUTOMATIONS),
    noticed: record(row.noticed, isTripNotices, MAX_AUTOMATIONS)
  }
}

export function agentEventLedgerPath(): string | null {
  return hasAppEnvironment()
    ? join(getAppEnvironment().getPath('userData'), AGENT_EVENT_LEDGER_FILE_NAME)
    : null
}

const keyOf = (automationId: string, key: string): string =>
  createHash('sha256').update(automationId).update('\0').update(key).digest('hex')

function trim(entries: Record<string, number>, since: number, max: number): void {
  const keys = Object.keys(entries)
  for (const [index, key] of keys.entries()) {
    if ((entries[key] ?? 0) < since || index < keys.length - max) {
      delete entries[key]
    }
  }
}

export class AgentEventLedger {
  private readonly data: LedgerData
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private writing: Promise<void> = Promise.resolve()

  /** `path` null keeps it in memory only (no app data folder). */
  constructor(
    private readonly path: string | null,
    now: number = Date.now()
  ) {
    let raw: string | null = null
    let unreadable = false
    try {
      raw = path ? readFileSync(path, 'utf8') : null
    } catch (error) {
      unreadable = (error as NodeJS.ErrnoException).code !== 'ENOENT'
    }
    const parsed = raw === null ? null : parseAgentEventLedger(raw)
    if (parsed) {
      this.data = parsed
      return
    }
    this.data = empty()
    if (raw !== null || unreadable) {
      this.failClosed(now, raw !== null)
    }
  }

  /**
   * BAD-1112: a ledger that cannot be read must not lift the bounds it held. The file is moved
   * aside and the host window starts full, so no agent-event start is admitted for an hour.
   */
  private failClosed(now: number, corrupt: boolean): void {
    const path = this.path
    const aside = corrupt && path ? `${path}.corrupt-${now}` : null
    console.error(
      `[automations] the agent event ledger ${path} is ${corrupt ? 'corrupt' : 'unreadable'}${aside ? `; moving it to ${aside}` : ''}. Refusing every agent-event start for the next hour (host cap filled) so its streaks and counts cannot be skipped.`
    )
    this.data.starts = Array.from({ length: AGENT_EVENT_HOST_RUNS_PER_HOUR }, () => now)
    if (path && aside) {
      // Why one task: the new ledger is written only once the corrupt one is aside.
      this.writing = this.writing.then(() =>
        rename(path, aside).then(
          () => this.write(path, JSON.stringify(this.data)),
          (error: unknown) =>
            console.error(
              '[automations] could not move the corrupt agent event ledger aside:',
              error
            )
        )
      )
    }
  }

  /** Admitted agent-event starts across the host in the hour before `now`. */
  hostStarts(now: number): number {
    return this.data.starts.filter((at) => at <= now && now - at < HOUR_MS).length
  }

  streak(automationId: string): number {
    return this.data.streaks[automationId] ?? 0
  }

  /** Whether this automation already started, or refused, this occurrence. */
  seen(automationId: string, key: string): boolean {
    const hashed = keyOf(automationId, key)
    return hashed in this.data.admitted || hashed in this.data.refused
  }

  refusals(automationId: string): Refusals {
    const counts = this.data.refusals[automationId]
    return counts ? { ...counts } : { host: 0, streak: 0, depth: 0 }
  }

  /** One more agent-event start of this automation, counted here at once; resolves once it is
   *  written, which the start awaits before its run is created. */
  admit(automationId: string, key: string, now: number): Promise<void> {
    this.prune(now)
    this.data.starts.push(now)
    this.data.streaks[automationId] = this.streak(automationId) + 1
    this.data.admitted[keyOf(automationId, key)] = now
    return this.saveNow()
  }

  refuse(automationId: string, key: string, kind: AgentEventRefusalKind, now: number): void {
    this.prune(now)
    this.data.refused[keyOf(automationId, key)] = now
    const counts = this.refusals(automationId)
    counts[kind] += 1
    this.data.refusals[automationId] = counts
    this.saveSoon()
  }

  /**
   * Whether this refusal starts a new trip the automation's bot has not been told of: a streak
   * trip lasts until a person resets the streak; a host trip until any start is admitted again.
   */
  tripNoticeDue(automationId: string, kind: AgentEventTripKind): boolean {
    const at = this.data.noticed[automationId]?.[kind]
    if (at === undefined) {
      return true
    }
    return kind === 'host' && this.data.starts.some((start) => start > at)
  }

  noteTripNotice(automationId: string, kind: AgentEventTripKind, now: number): void {
    this.data.noticed[automationId] = { ...this.data.noticed[automationId], [kind]: now }
    void this.saveNow()
  }

  /** A person ran the automation from their window or phone: count again. */
  resetStreak(automationId: string): boolean {
    const noticed = this.data.noticed[automationId]
    if (noticed?.streak !== undefined) {
      delete noticed.streak
    }
    if (!this.streak(automationId)) {
      return false
    }
    delete this.data.streaks[automationId]
    void this.saveNow()
    return true
  }

  /** Writes any pending refusal counts now; resolves once every write so far has landed or failed. */
  flush(): Promise<void> {
    if (this.saveTimer) {
      void this.saveNow()
    }
    return this.writing
  }

  private prune(now: number): void {
    this.data.starts = this.data.starts.filter((at) => now - at < START_KEEP_MS)
    trim(this.data.admitted, now - KEY_KEEP_MS, MAX_ADMITTED_KEYS - 1)
    trim(this.data.refused, now - KEY_KEEP_MS, MAX_REFUSED_KEYS - 1)
    for (const map of [this.data.streaks, this.data.refusals, this.data.noticed]) {
      const keys = Object.keys(map)
      for (const key of keys.slice(0, Math.max(0, keys.length - MAX_AUTOMATIONS))) {
        delete map[key]
      }
    }
  }

  private saveSoon(): void {
    if (this.saveTimer || !this.path) {
      return
    }
    this.saveTimer = setTimeout(() => this.saveNow(), REFUSAL_SAVE_DELAY_MS)
    this.saveTimer.unref?.()
  }

  private saveNow(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    const path = this.path
    if (!path) {
      return this.writing
    }
    const text = JSON.stringify(this.data)
    this.writing = this.writing.then(() => this.write(path, text))
    return this.writing
  }

  private async write(path: string, text: string): Promise<void> {
    const temp = `${path}.${randomUUID()}.tmp`
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(temp, text, { mode: 0o600 })
      await rename(temp, path)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      console.warn('[automations] could not save the agent event ledger:', error)
    }
  }
}

let active: AgentEventLedger | null = null

/** BAD-1647: quit waits until the active ledger's writes have landed. */
export function agentEventLedgerSettled(): Promise<void> {
  return active?.flush() ?? Promise.resolve()
}

export function setActiveAgentEventLedger(ledger: AgentEventLedger | null): void {
  active = ledger
}

/**
 * A manual run a verified person started from their window or phone: the automation's agent-event
 * streak counts from zero again. No event does (BAD-1112): an agent with the owner's token posts as
 * the owner.
 */
export function noteAgentEventPersonRun(automationId: string): void {
  if (active?.resetStreak(automationId)) {
    console.warn(
      `[automations] agent event streak of automation ${automationId} reset by a person's run`
    )
  }
}
