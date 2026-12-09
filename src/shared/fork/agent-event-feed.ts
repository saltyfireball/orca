// BAD-1126 (FORK.md "Agent event feed"): `orca agent events` and `fork.agent.events`, a read of
// this host's recent agent finishes, questions and errors after a cursor, for a reader outside Orca.
import * as z from 'zod'
import { inlineUntrusted, untrustedContent } from '../quoted-text-fence'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const FORK_AGENT_EVENTS_METHOD = 'fork.agent.events'
/** The longest `--wait`, in seconds. */
export const AGENT_EVENTS_MAX_WAIT_SECONDS = 300
export const AGENT_EVENTS_DEFAULT_LIMIT = 100
export const AGENT_EVENTS_MAX_LIMIT = 500

export const AGENT_EVENT_FEED_KINDS = ['finished', 'question', 'error'] as const
export const AGENT_EVENT_FEED_AGENTS = ['chat', 'terminal'] as const
export type AgentEventFeedKind = (typeof AGENT_EVENT_FEED_KINDS)[number]
export type AgentEventFeedAgent = (typeof AGENT_EVENT_FEED_AGENTS)[number]

export const ForkAgentEventsParams = lazyZodSchema(() =>
  z.object({
    /** A `cursor` or `next` this host gave; absent reads from the oldest entry it holds. */
    since: z.string().min(1).max(128).optional(),
    waitSeconds: z.number().int().min(0).max(AGENT_EVENTS_MAX_WAIT_SECONDS).optional(),
    kind: z.enum(AGENT_EVENT_FEED_KINDS).optional(),
    agent: z.enum(AGENT_EVENT_FEED_AGENTS).optional(),
    limit: z.number().int().min(1).max(AGENT_EVENTS_MAX_LIMIT).optional()
  })
)
export type ForkAgentEventsParams = z.infer<typeof ForkAgentEventsParams>

/** One finish, question or error of one agent on this host. Text fields are the agent's, not Orca's. */
export type AgentEventFeedEntry = {
  /** Read after this to get the entries that followed it. */
  cursor: string
  kind: AgentEventFeedKind
  agent: AgentEventFeedAgent
  /** `orca_session_id:` ID for `orca agent read`; null for a terminal agent not yet named. */
  orcaSessionId: string | null
  /** A terminal agent's pane key; null for a chat. */
  paneKey: string | null
  terminalHandle: string | null
  /** The chat turn, or terminal hook transition, that ended; null for a chat's question. */
  turnId: string | null
  /** Null: Orca keeps no turn count. */
  turnNumber: number | null
  /** With the agent and kind, names this occurrence once (the turn, prompt or transition). */
  occurrenceId: string
  occurredAt: number
  workspace: { id: string; path: string | null } | null
  bot: { id: string; name: string } | null
  title: string | null
  /** The question, the error, or the end of the agent's last message, clipped to `textClipped`. */
  text: string | null
  textClipped: boolean
}

export type ForkAgentEventsResult = {
  entries: AgentEventFeedEntry[]
  /** Pass as `--since` next time; unchanged when nothing new was read. */
  next: string
  /** The cursor was older than the oldest entry kept, or from another feed: some were missed. */
  gap: boolean
  /** More entries after `next` than `--limit` returned. */
  more: boolean
}

const when = (at: number): string => new Date(at).toISOString()

function entryLines(entry: AgentEventFeedEntry): string[] {
  const head = `${entry.cursor}  ${when(entry.occurredAt)}  ${entry.agent} ${entry.kind}`
  const lines = [
    head,
    `  agent: ${entry.orcaSessionId ?? entry.terminalHandle ?? entry.paneKey ?? 'unknown'}`
  ]
  if (entry.turnId) {
    lines.push(`  turn: ${entry.turnId}`)
  }
  if (entry.workspace) {
    lines.push(`  workspace: ${inlineUntrusted(entry.workspace.path ?? entry.workspace.id)}`)
  }
  if (entry.bot) {
    lines.push(`  bot: ${inlineUntrusted(entry.bot.name)}`)
  }
  if (entry.title) {
    lines.push(`  title (content): "${inlineUntrusted(entry.title)}"`)
  }
  if (entry.text) {
    const label = `${entry.kind === 'finished' ? 'last message' : entry.kind}${entry.textClipped ? ', clipped' : ''}`
    lines.push(
      ...untrustedContent(label, entry.text)
        .split('\n')
        .map((line) => `  ${line}`)
    )
  }
  return lines
}

export function formatAgentEvents(result: ForkAgentEventsResult): string {
  const lines: string[] = []
  if (result.gap) {
    lines.push(
      'Gap: that cursor is older than what this host keeps (or from another feed), so some events were missed.'
    )
  }
  if (result.entries.length === 0) {
    lines.push('No new agent events.')
  }
  for (const entry of result.entries) {
    lines.push(...entryLines(entry))
  }
  lines.push(`next: ${result.next}${result.more ? ' (more waiting)' : ''}`)
  return lines.join('\n')
}
