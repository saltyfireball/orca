// Goal loop (BAD-682, FORK.md): the fork.goal.* RPC contract behind `orca goal`. Plain objects
// with no transforms or defaults, as the mobile RPC fence requires.
import { z } from 'zod'
import {
  GOAL_LOOP_MAX_BUDGET_USD,
  GOAL_LOOP_MAX_COMMAND_CHARS,
  GOAL_LOOP_MAX_CRITERIA_CHARS,
  type GoalRecord,
  type GoalWait
} from './goal-loop'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const ForkGoalSetParams = lazyZodSchema(() =>
  z.object({
    /** A chat session id or terminal pane key, or a unique prefix of 4+ characters. */
    id: z.string().trim().min(1).max(600),
    untilCmd: z.string().trim().min(1).max(GOAL_LOOP_MAX_COMMAND_CHARS).optional(),
    untilJudge: z.string().trim().min(1).max(GOAL_LOOP_MAX_CRITERIA_CHARS).optional(),
    maxRounds: z.number().int().min(1).max(200).optional(),
    budgetUsd: z.number().min(0).max(GOAL_LOOP_MAX_BUDGET_USD).optional()
  })
)

export const ForkGoalTargetParams = lazyZodSchema(() =>
  z.object({
    id: z.string().trim().min(1).max(600)
  })
)
export const ForkGoalListParams = lazyZodSchema(() => z.object({}))

export type ForkGoalRow = Pick<
  GoalRecord,
  | 'id'
  | 'kind'
  | 'agent'
  | 'title'
  | 'until'
  | 'status'
  | 'rounds'
  | 'maxRounds'
  | 'budgetUsd'
  | 'createdAt'
  | 'lastFailure'
  | 'stop'
> & {
  /** The round limit that applies (the goal's own, else the setting). */
  roundLimit: number
  /** USD spent since the goal was set, from the usage ledger. */
  spentUsd: number
  /** BAD-2129: what the agent spends is not known, so the budget never stops it. */
  uncounted?: boolean
  /** BAD-2135: some of the spend has no price, so the budget may stop it late or never. */
  partial?: boolean
  /** BAD-2121: set while the goal waits instead of sending; an older host never sends it. */
  waiting?: ForkGoalWaiting
  /** BAD-2373: when a person's Stop paused the goal; an older host never sends it. */
  stoppedAt?: number
}

export type ForkGoalWaiting = {
  kind: GoalWait['kind']
  since: number
  /** When the wait ends by its limit. */
  until: number
  prNumber?: number
  prUrl?: string
}

/** BAD-2121: the desktop window's bridge: the goals of this computer that wait now. */
export type ForkWaitingGoal = Pick<GoalRecord, 'id' | 'kind'> & { waiting: ForkGoalWaiting }

export const FORK_GOAL_WAIT_CHANNELS = {
  list: 'fork-goal-waits:list',
  changed: 'fork-goal-waits:changed'
} as const

export type ForkGoalWaitsApi = {
  list: () => Promise<ForkWaitingGoal[]>
  onChanged: (callback: (goals: ForkWaitingGoal[]) => void) => () => void
}

export type ForkGoalListResult = { goals: ForkGoalRow[]; enabled: boolean }
export type ForkGoalSetResult = { goal: ForkGoalRow }
export type ForkGoalClearResult = { id: string; cleared: boolean }
/** BAD-2373: `not-paused`: the goal is not held by a Stop, so nothing changed. */
export type ForkGoalResumeResult =
  | { id: string; resumed: true }
  | { id: string; resumed: false; reason: 'no-goal' | 'not-paused' }

export type ForkGoalSetRequest = z.infer<typeof ForkGoalSetParams>
