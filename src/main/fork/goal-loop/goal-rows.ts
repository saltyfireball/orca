// Goal loop (BAD-682, FORK.md): the goals as the CLI and the desktop see them, and which running
// agent an id names. Nothing here reads a chat or runs a command.
import {
  goalSpentUsd,
  type GoalLoopSettings,
  type GoalRecord
} from '../../../shared/fork/goal-loop'
import type { ForkGoalRow, ForkWaitingGoal } from '../../../shared/fork/goal-loop-wire'
import { goalWaiting } from './goal-wait'

export type GoalAgent = Pick<GoalRecord, 'id' | 'kind' | 'agent' | 'title' | 'worktreeId'>

export type GoalSpend = {
  spentTotalUsd: (id: string) => number | null
  /** BAD-2129: what this agent spends is not known. */
  spendUncounted?: (id: string) => boolean
  /** BAD-2135: some of what this agent spent has no price. */
  spendPartial?: (id: string) => boolean
}

/** A goal as `orca goal list` gets it. `atWork`: its agent runs, so a kept wait is not shown. */
export function goalRow(
  goal: GoalRecord,
  settings: GoalLoopSettings,
  spend: GoalSpend,
  atWork = false
): ForkGoalRow {
  const paused = goal.status === 'active' && goal.stoppedAt !== undefined
  const waiting = atWork || paused ? null : goalWaiting(goal, settings.waitMs)
  return {
    id: goal.id,
    kind: goal.kind,
    agent: goal.agent,
    title: goal.title,
    until: goal.until,
    status: goal.status,
    rounds: goal.rounds,
    maxRounds: goal.maxRounds,
    roundLimit: goal.maxRounds > 0 ? goal.maxRounds : settings.maxRounds,
    budgetUsd: goal.budgetUsd,
    spentUsd: goalSpentUsd(goal, spend.spentTotalUsd(goal.id)),
    ...(spend.spendUncounted?.(goal.id) ? { uncounted: true } : {}),
    ...(spend.spendPartial?.(goal.id) ? { partial: true } : {}),
    createdAt: goal.createdAt,
    lastFailure: goal.lastFailure,
    ...(goal.stop ? { stop: goal.stop } : {}),
    ...(waiting ? { waiting } : {}),
    ...(paused ? { stoppedAt: goal.stoppedAt } : {})
  }
}

/** BAD-2121: the goals that wait now for a pull request or their own check. */
export function waitingRows(
  goals: readonly GoalRecord[],
  { enabled, waitMs }: GoalLoopSettings,
  atWork: ReadonlySet<string>
): ForkWaitingGoal[] {
  return goals.flatMap((goal) => {
    const waiting =
      enabled && !atWork.has(goal.id) && goal.stoppedAt === undefined
        ? goalWaiting(goal, waitMs)
        : null
    return waiting ? [{ id: goal.id, kind: goal.kind, waiting }] : []
  })
}

/** The one running agent an id, or a unique prefix of 4+ characters, names. */
export function matchGoalAgent(live: readonly GoalAgent[], query: string): GoalAgent {
  const exact = live.filter((agent) => agent.id === query)
  const matches =
    exact.length > 0
      ? exact
      : query.length >= 4
        ? live.filter((agent) => agent.id.startsWith(query))
        : []
  if (matches.length !== 1) {
    throw new Error(
      matches.length === 0
        ? `No running agent matches "${query}". Use a chat session id or a terminal pane key.`
        : `"${query}" matches more than one agent; use more of its id.`
    )
  }
  return matches[0]
}
