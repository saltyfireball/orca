// Token usage (FORK.md, BAD-1367): Claude Code's token counts per bot, chat and worker, read from
// the session logs on this machine and its paired servers. Each machine reports numbers and Orca's
// own names only (bot, item title, a name a person gave a chat), never message text.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export type ForkTokenCounts = {
  /** Assistant messages counted, each API message id once. */
  messages: number
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
}

export const FORK_NO_TOKENS: Readonly<ForkTokenCounts> = {
  messages: 0,
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0
}

export const FORK_TOKEN_FIELDS = ['messages', 'input', 'cacheRead', 'cacheWrite', 'output'] as const

export function addForkTokens(into: ForkTokenCounts, add: Readonly<ForkTokenCounts>): void {
  for (const field of FORK_TOKEN_FIELDS) {
    into[field] += add[field]
  }
}

/** Every token the counts hold: input, cache reads, cache writes and output. */
export function forkTokenSum(counts: Readonly<ForkTokenCounts>): number {
  return counts.input + counts.cacheRead + counts.cacheWrite + counts.output
}

export type ForkTokenModels = Record<string, ForkTokenCounts>

/** What one row's tokens came from: an Orca chat, a worker a Dispatch started, or a session Orca did not start. */
export type ForkTokenUsageKind = 'chat' | 'worker' | 'other'

/** One chat, worker or other session on one machine, in one window. */
export type ForkTokenUsageRow = {
  /** The chat's Orca session id, the worker's dispatch id, or `session:<Claude session id>`. */
  key: string
  kind: ForkTokenUsageKind
  /** The bot it belongs to (its home, or the bot whose chat started the worker); null for none. */
  bot: string | null
  orcaSessionId?: string
  dispatchId?: string
  taskId?: string
  item?: { number: number; title: string }
  /** Only a name a person gave the chat; an automatic name can quote its first message. */
  name?: string
  /** Claude session ids counted in this row. */
  sessions: number
  models: ForkTokenModels
}

export type ForkTokenUsageMachineWindow = {
  label: string
  sinceMs: number
  rows: ForkTokenUsageRow[]
}

export type ForkTokenUsageMachineAnswer = {
  now: number
  windows: ForkTokenUsageMachineWindow[]
  /** Session log files read for the widest window. */
  files: number
}

/**
 * A machine whose first read of its logs is still going answers `reading`; ask again shortly.
 * One whose read failed (its scan worker would not start, or a read threw) answers `failed` with
 * the reason, so a broken reader is never shown as still reading.
 */
export type ForkTokenUsageMachineReply =
  | ForkTokenUsageMachineAnswer
  | { now: number; reading: true }
  | { now: number; failed: string }

export type ForkTokenUsageMachineStatus = 'ok' | 'reading' | 'failed' | 'unreachable' | 'no-probe'

export type ForkTokenUsageMachine = {
  name: string
  status: ForkTokenUsageMachineStatus
  /** Why the read failed (status `failed` only). */
  error?: string
}

/** The longest failure reason a machine reports. */
export const FORK_TOKEN_USAGE_ERROR_MAX = 500

export type ForkTokenUsageGroup = { total: ForkTokenCounts; models: ForkTokenModels }

export type ForkTokenUsageTopRow = Omit<ForkTokenUsageRow, 'models'> & {
  host: string
  total: ForkTokenCounts
  models: ForkTokenModels
}

export type ForkTokenUsageWindowReport = {
  label: string
  sinceMs: number
  total: ForkTokenUsageGroup
  hosts: ({ name: string } & ForkTokenUsageGroup)[]
  /** Every bot with tokens, then `bot: null` for tokens no bot owns; together they make `total`. */
  bots: ({ bot: string | null } & ForkTokenUsageGroup)[]
  top: ForkTokenUsageTopRow[]
}

export type ForkTokenUsageReport = {
  now: number
  /** Only this bot's rows, when the caller asked for one. */
  bot: string | null
  machines: ForkTokenUsageMachine[]
  windows: ForkTokenUsageWindowReport[]
}

export const FORK_TOKEN_USAGE_DEFAULT_WINDOWS = ['24h', '7d'] as const
export const FORK_TOKEN_USAGE_MAX_DAYS = 30
export const FORK_TOKEN_USAGE_DEFAULT_TOP = 10

const HOUR_MS = 60 * 60 * 1000

/** `24h` or `7d` to milliseconds; null for anything else or past 30 days. */
export function forkTokenWindowMs(label: string): number | null {
  const match = /^(\d{1,4})([hd])$/.exec(label)
  if (!match) {
    return null
  }
  const hours = Number(match[1]) * (match[2] === 'd' ? 24 : 1)
  return hours >= 1 && hours <= FORK_TOKEN_USAGE_MAX_DAYS * 24 ? hours * HOUR_MS : null
}

const windowLabel = () =>
  z
    .string()
    .refine((label) => forkTokenWindowMs(label) !== null, 'A window is 1h to 30d, like 24h or 7d.')

export const ForkTokenUsageMachineParams = lazyZodSchema(() =>
  z.object({ windows: z.array(windowLabel()).min(1).max(4).optional() })
)

export const ForkTokenUsageReportParams = lazyZodSchema(() =>
  z.object({
    windows: z.array(windowLabel()).min(1).max(4).optional(),
    /** Only this bot's rows. */
    bot: z.string().min(1).max(200).optional(),
    /** Only this machine, without asking paired servers. */
    local: z.boolean().optional(),
    top: z.number().int().min(0).max(100).optional()
  })
)
