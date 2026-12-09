// BAD-1126 (FORK.md "Agent event feed"): a persisted ring of this host's agent finishes, questions
// and errors, fed by the agent-event source (agent-event-source.ts) whether or not any automation
// listens, read after a cursor by `fork.agent.events`. `fork-agent-event-feed.jsonl` beside the
// ledger, mode 0600: a header line (the feed's epoch and next sequence), then one line per entry,
// appended; rewritten whole when it grows past its bound or entries age out.
// BAD-1647: memory is the truth. The file is read once when the feed is made (at start, a baseline
// row), and every append or rewrite goes through one ordered async queue; quit waits for it.
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  AGENT_EVENTS_DEFAULT_LIMIT,
  type AgentEventFeedEntry,
  type ForkAgentEventsParams,
  type ForkAgentEventsResult
} from '../../../shared/fork/agent-event-feed'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import type { AgentOccurrence } from './agent-event-starts'
import { entryOf, storedEntry, type StoredEntry } from './agent-event-feed-entry'

export const AGENT_EVENT_FEED_FILE_NAME = 'fork-agent-event-feed.jsonl'
export const AGENT_EVENT_FEED_MAX_ENTRIES = 5_000
export const AGENT_EVENT_FEED_MAX_AGE_MS = 7 * 24 * 60 * 60_000
/** Appended lines past the bound before the file is rewritten. */
const COMPACT_SLACK = 500

type Header = { epoch: string; next: number }

export function agentEventFeedPath(): string | null {
  return hasAppEnvironment()
    ? join(getAppEnvironment().getPath('userData'), AGENT_EVENT_FEED_FILE_NAME)
    : null
}

type Read = ForkAgentEventsResult & { cursorSeq: number }

export class AgentEventFeed {
  private header: Header = { epoch: randomBytes(4).toString('hex'), next: 1 }
  private entries: StoredEntry[] = []
  private readonly keys = new Set<string>()
  private readonly listeners = new Set<() => void>()
  /** Lines in the file, header included, so it is rewritten once it holds too many. */
  private lines = 0
  private writing: Promise<void> = Promise.resolve()

  /** `path` null keeps it in memory only (no app data folder). */
  constructor(
    private readonly path: string | null,
    private readonly now: () => number = Date.now
  ) {
    this.load()
  }

  /** Records an occurrence once per key; false when it is already held. */
  append(occurrence: AgentOccurrence, key: string): boolean {
    if (this.keys.has(key)) {
      return false
    }
    const entry = entryOf(occurrence, key, this.header.next)
    this.header.next += 1
    this.entries.push(entry)
    this.keys.add(key)
    if (this.prune() || this.lines + 1 > AGENT_EVENT_FEED_MAX_ENTRIES + COMPACT_SLACK) {
      this.rewrite()
    } else {
      this.appendLine(entry)
    }
    for (const listener of this.listeners) {
      listener()
    }
    return true
  }

  read(params: Omit<ForkAgentEventsParams, 'waitSeconds'>): Read {
    const last = this.header.next - 1
    const floor = this.entries[0]?.seq ?? this.header.next
    const parsed = params.since === undefined ? null : this.parseCursor(params.since)
    const gap = params.since !== undefined && (parsed === null || parsed < floor - 1)
    // A cursor ahead of this feed (a reset ring with the same epoch cannot happen) reads as current.
    const after = parsed === null || parsed < floor - 1 ? floor - 1 : Math.min(parsed, last)
    const limit = params.limit ?? AGENT_EVENTS_DEFAULT_LIMIT
    const found: StoredEntry[] = []
    let next = after
    let more = false
    for (const entry of this.entries) {
      if (entry.seq <= after) {
        continue
      }
      const matches =
        (!params.kind || entry.kind === params.kind) &&
        (!params.agent || entry.agent === params.agent)
      if (matches && found.length === limit) {
        more = true
        break
      }
      next = entry.seq
      if (matches) {
        found.push(entry)
      }
    }
    return {
      entries: found.map((entry) => this.toEntry(entry)),
      next: this.cursorOf(next),
      gap,
      more,
      cursorSeq: next
    }
  }

  /** Reads; with `waitSeconds`, waits until a matching entry lands, the time is up or the caller leaves. */
  async wait(params: ForkAgentEventsParams, signal?: AbortSignal): Promise<ForkAgentEventsResult> {
    let result = this.read(params)
    const deadline = this.now() + (params.waitSeconds ?? 0) * 1000
    const gap = result.gap
    while (result.entries.length === 0 && !result.gap && !signal?.aborted) {
      const left = deadline - this.now()
      if (left <= 0) {
        break
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          this.listeners.delete(done)
          signal?.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, left)
        this.listeners.add(done)
        signal?.addEventListener('abort', done)
      })
      // Past what did not match, so a filtered wait does not read it again.
      result = this.read({ ...params, since: result.next })
    }
    const { cursorSeq: _seq, ...answer } = result
    return { ...answer, gap }
  }

  /** Resolves once every append and rewrite queued so far has landed or failed. */
  settled(): Promise<void> {
    return this.writing
  }

  private queue(task: (path: string) => Promise<void>): void {
    const path = this.path
    if (!path) {
      return
    }
    this.writing = this.writing.then(() => task(path))
  }

  /** The last turn this feed saw a chat or terminal agent end, by its Orca session ID or address. */
  lastTurnOf(id: string): { id: string; number: number | null; endedAt: number } | null {
    const orcaSessionId = id.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
      ? id
      : `${ORCA_SESSION_ADDRESS_PREFIX}${id}`
    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      const entry = this.entries[index]!
      if (entry.orcaSessionId === orcaSessionId && entry.kind !== 'question') {
        return {
          id: entry.turnId ?? entry.occurrenceId,
          number: entry.turnNumber,
          endedAt: entry.occurredAt
        }
      }
    }
    return null
  }

  private cursorOf(seq: number): string {
    return `${this.header.epoch}.${seq}`
  }

  private parseCursor(cursor: string): number | null {
    const [epoch, seq, ...rest] = cursor.split('.')
    const value = Number(seq)
    return epoch === this.header.epoch &&
      rest.length === 0 &&
      Number.isSafeInteger(value) &&
      value >= 0
      ? value
      : null
  }

  private toEntry({ seq, key: _key, ...entry }: StoredEntry): AgentEventFeedEntry {
    return { cursor: this.cursorOf(seq), ...entry }
  }

  /** Drops entries past the count or age bound; true when any went. */
  private prune(): boolean {
    const oldest = this.now() - AGENT_EVENT_FEED_MAX_AGE_MS
    const before = this.entries.length
    let drop = Math.max(0, before - AGENT_EVENT_FEED_MAX_ENTRIES)
    while (drop < before && this.entries[drop]!.occurredAt < oldest) {
      drop += 1
    }
    for (const entry of this.entries.slice(0, drop)) {
      this.keys.delete(entry.key)
    }
    this.entries = this.entries.slice(drop)
    return drop > 0
  }

  private load(): void {
    let raw: string | null = null
    try {
      raw = this.path ? readFileSync(this.path, 'utf8') : null
    } catch {
      raw = null
    }
    if (raw === null) {
      return
    }
    const lines = raw.split('\n').filter(Boolean)
    let header: Header | null = null
    for (const line of lines) {
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        continue
      }
      const row = value as Partial<Header> | null
      if (!header && typeof row?.epoch === 'string' && Number.isSafeInteger(row.next)) {
        header = { epoch: row.epoch.slice(0, 32), next: row.next! }
        continue
      }
      const entry = storedEntry(value)
      // Sequences only rise; a line out of order or a repeat key is a torn write's leftover.
      if (entry && entry.seq > (this.entries.at(-1)?.seq ?? 0) && !this.keys.has(entry.key)) {
        this.entries.push(entry)
        this.keys.add(entry.key)
      }
    }
    // A file with no readable header starts a new feed: its old cursors read as a gap.
    if (header) {
      this.header = {
        epoch: header.epoch,
        next: Math.max(header.next, (this.entries.at(-1)?.seq ?? 0) + 1)
      }
    } else {
      this.entries = []
      this.keys.clear()
    }
    this.lines = lines.length
    if (this.prune() || !header || this.lines !== this.entries.length + 1) {
      this.rewrite()
    }
  }

  private appendLine(entry: StoredEntry): void {
    if (!this.path) {
      return
    }
    if (this.lines === 0) {
      this.rewrite()
      return
    }
    this.lines += 1
    const line = `${JSON.stringify(entry)}\n`
    this.queue(async (path) => {
      try {
        await appendFile(path, line, { mode: 0o600 })
      } catch (error) {
        // The next entry rewrites the whole file.
        this.lines = 0
        console.warn('[agent-events] could not append to the agent event feed:', error)
      }
    })
  }

  private rewrite(): void {
    if (!this.path) {
      return
    }
    const body = [this.header, ...this.entries].map((row) => JSON.stringify(row)).join('\n')
    const lines = this.entries.length + 1
    this.lines = lines
    this.queue(async (path) => {
      const temp = `${path}.${randomUUID()}.tmp`
      try {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(temp, `${body}\n`, { mode: 0o600 })
        await rename(temp, path)
      } catch (error) {
        this.lines = 0
        await rm(temp, { force: true }).catch(() => {})
        console.warn('[agent-events] could not save the agent event feed:', error)
      }
    })
  }
}

let active: AgentEventFeed | null = null
/** The feed last set, kept after the service stops so quit can wait for its writes. */
let last: AgentEventFeed | null = null

export function setActiveAgentEventFeed(feed: AgentEventFeed | null): void {
  active = feed
  last = feed ?? last
}

/** BAD-1647: quit waits until the feed's appends and rewrites have landed. */
export function agentEventFeedSettled(): Promise<void> {
  return last?.settled() ?? Promise.resolve()
}

export function activeAgentEventFeed(): AgentEventFeed | null {
  return active
}
