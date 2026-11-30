// BAD-1126 (FORK.md "Agent event feed"): one feed entry as the ring stores it, from an occurrence of
// the agent-event source, and read back from the file.
import {
  AGENT_EVENT_FEED_AGENTS,
  AGENT_EVENT_FEED_KINDS,
  type AgentEventFeedEntry
} from '../../../shared/fork/agent-event-feed'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import type { AgentOccurrence } from './agent-event-starts'

const MAX_TEXT_CHARS = 2_000
const MAX_TITLE_CHARS = 200

export type StoredEntry = Omit<AgentEventFeedEntry, 'cursor'> & { seq: number; key: string }

const isText = (value: unknown): value is string => typeof value === 'string'
const isNullableText = (value: unknown): value is string | null => value === null || isText(value)

export function storedEntry(value: unknown): StoredEntry | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const row = value as Record<string, unknown>
  const ok =
    Number.isSafeInteger(row.seq) &&
    (row.seq as number) > 0 &&
    isText(row.key) &&
    AGENT_EVENT_FEED_KINDS.includes(row.kind as never) &&
    AGENT_EVENT_FEED_AGENTS.includes(row.agent as never) &&
    isText(row.occurrenceId) &&
    typeof row.occurredAt === 'number' &&
    isNullableText(row.orcaSessionId) &&
    isNullableText(row.title) &&
    isNullableText(row.text)
  return ok ? (row as unknown as StoredEntry) : null
}

/** What one occurrence of the source is as a feed entry, its text clipped. */
export function entryOf(occurrence: AgentOccurrence, key: string, seq: number): StoredEntry {
  const { detail, event } = occurrence
  const clipped = detail !== null && detail.length > MAX_TEXT_CHARS
  const text =
    detail === null || !clipped
      ? detail
      : // A finish's news is how its message ended; a question or error says it first.
        event === 'finished'
        ? detail.slice(-MAX_TEXT_CHARS)
        : detail.slice(0, MAX_TEXT_CHARS)
  return {
    seq,
    key,
    kind: event,
    agent: occurrence.kind,
    orcaSessionId:
      occurrence.kind === 'chat'
        ? `${ORCA_SESSION_ADDRESS_PREFIX}${occurrence.agentId}`
        : (occurrence.orcaSessionId ?? null),
    paneKey: occurrence.kind === 'terminal' ? occurrence.agentId : null,
    terminalHandle: occurrence.terminalHandle ?? null,
    turnId: occurrence.turnId ?? null,
    turnNumber: null,
    occurrenceId: occurrence.occurrenceId,
    occurredAt: occurrence.occurredAt,
    workspace: occurrence.workspaceId
      ? { id: occurrence.workspaceId, path: occurrence.workspacePath ?? null }
      : null,
    bot: occurrence.bot,
    title: occurrence.title?.slice(0, MAX_TITLE_CHARS) ?? null,
    text,
    textClipped: clipped
  }
}
