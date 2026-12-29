// Agent guards (FORK.md, SLRM-2385): the fork.guards.* RPC contract behind `orca guards`, and the
// desktop window's bridge for the status line. No call carries text to send: the guard's message
// is fixed, and an answer to a paused agent goes through the Decision inbox's own answer.
import { WAKE_LIMIT_MAX, type ForkWakeLimitList } from './wake-limit'
import { z } from 'zod'
import {
  AGENT_GUARD_MAX_CAP_USD,
  AGENT_GUARD_MAX_MESSAGES_PER_HOUR,
  AGENT_GUARD_MAX_RUN_MINUTES,
  type AgentGuardEntry
} from './agent-guards'
import { pairingCallerReportParams } from './pairing-caller-report-params'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

// Plain objects with no transforms or defaults: the mobile RPC fence refuses a schema whose parsed
// shape is wider than what a sender may send.
export const ForkGuardsListParams = lazyZodSchema(() => z.object({}))

/** An id as `orca guards list` prints it, or a unique prefix of 4+ characters. */
export const ForkGuardsTargetParams = lazyZodSchema(() =>
  z.object({
    id: z.string().trim().min(1).max(600),
    /** BAD-1443: who asked; an agent's resume waits for a person. */
    ...pairingCallerReportParams()
  })
)

/** A chat session id (or a unique prefix) and its own cap in USD; 0 drops the chat's own cap. */
export const ForkGuardsCapParams = lazyZodSchema(() =>
  z.object({
    id: z.string().trim().min(1).max(600),
    usd: z.number().min(0).max(AGENT_GUARD_MAX_CAP_USD),
    /** BAD-679: cap the whole Run the chat belongs to (its coordinator and workers together). */
    run: z.boolean().optional(),
    /** BAD-1443: who asked; an agent's change waits for a person. */
    ...pairingCallerReportParams()
  })
)

const AutomationCapValue = lazyZodSchema(() =>
  z.number().min(0).max(AGENT_GUARD_MAX_CAP_USD).nullable().optional()
)

/**
 * BAD-679: one automation's own caps in USD. A number sets that cap (0 is none), null follows the
 * default setting again, and a key left out is unchanged.
 */
export const ForkGuardsAutomationCapParams = lazyZodSchema(() =>
  z.object({
    id: z.string().trim().min(1).max(200),
    run: AutomationCapValue,
    day: AutomationCapValue,
    week: AutomationCapValue,
    /** BAD-2219: the time limit of one run in minutes; 0 or null is none. */
    minutes: z.number().int().min(0).max(AGENT_GUARD_MAX_RUN_MINUTES).nullable().optional(),
    /** BAD-2206: runs started by group messages in an hour; 0 is no limit, null the default. */
    messages: z.number().int().min(0).max(AGENT_GUARD_MAX_MESSAGES_PER_HOUR).nullable().optional(),
    /** BAD-1443: who asked; an agent's change waits for a person. */
    ...pairingCallerReportParams()
  })
)

/** BAD-2210: `orca guards wake-limit`; 0 is no limit, null follows the default again. */
export const ForkGuardsWakeLimitParams = lazyZodSchema(() =>
  z.object({
    target: z.string().trim().min(1).max(200),
    limit: z.number().int().min(0).max(WAKE_LIMIT_MAX).nullable(),
    ...pairingCallerReportParams()
  })
)

/** A Run (BAD-679): a coordinator and its workers, with a cap that covers them together. */
export type ForkGuardsRunRow = {
  rootId: string
  title: string
  agents: number
  /** BAD-766: agents of the Run with no usage record, so their spend is not in `spentUsd`. */
  uncounted?: number
  /** BAD-2135: `spentUsd` leaves out some of the Run's spend. */
  partial?: boolean
  spentUsd: number
  capUsd: number
}

/** An automation's caps and what its runs have spent (BAD-679); a cap of 0 is none. */
export type ForkGuardsAutomationRow = {
  id: string
  name: string
  runCapUsd: number
  dayCapUsd: number
  weekCapUsd: number
  /** BAD-2219: the time limit of one run; absent for none. */
  runMinutes?: number
  /** BAD-2206: its own hourly limit of runs started by group messages; absent for the default. */
  messagesPerHour?: number
  daySpentUsd: number
  weekSpentUsd: number
  /** BAD-2135: the spend of that window leaves out what has no price. */
  dayPartial?: boolean
  weekPartial?: boolean
  /** Further scheduled runs are skipped now. */
  skipping: boolean
}

export type ForkGuardsListResult = {
  now: number
  entries: AgentGuardEntry[]
  /** Runs with a cap, and automations with one (BAD-679); absent from an older host. */
  runs?: ForkGuardsRunRow[]
  automations?: ForkGuardsAutomationRow[]
  /** BAD-2210: chats held at the wake limit; absent from an older host. */
  wakes?: ForkWakeLimitList
}

export type ForkGuardsAutomationCapResult = {
  id: string
  runCapUsd: number
  dayCapUsd: number
  weekCapUsd: number
  runMinutes?: number
  /** BAD-2206; absent from an older host. */
  messagesPerHour?: number
}

/**
 * - resumed: the pause is lifted (a chat's spend counts again from now).
 * - not-paused: it was not paused.
 */
export type ForkGuardsResumeResult = {
  id: string
  outcome: 'resumed' | 'not-paused'
}

export type ForkGuardsCapResult = {
  id: string
  /** BAD-679: `run` when the cap covers the chat's whole Run (id is then its coordinator). */
  scope?: 'chat' | 'run'
  /** The chat's own cap now, or null when it follows the default again. */
  capUsd: number | null
  spentUsd: number
  /** BAD-2129: agents under this cap whose spend is not known, so the cap does not see it. */
  uncounted?: number
  /** BAD-2135: some of the spend under this cap has no price. */
  partial?: boolean
}

export const FORK_AGENT_GUARDS_CHANNELS = {
  list: 'fork-agent-guards:list',
  resume: 'fork-agent-guards:resume',
  changed: 'fork-agent-guards:changed'
} as const

export type ForkAgentGuardsApi = {
  list: () => Promise<AgentGuardEntry[]>
  resume: (id: string) => Promise<ForkGuardsResumeResult>
  onChanged: (callback: (entries: AgentGuardEntry[]) => void) => () => void
}
