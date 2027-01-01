// Goal loop (BAD-2121, FORK.md "Goal loop"): an unmet goal waits, instead of sending a message,
// while its pull request's checks run or its review is due, or while its own check says "not yet".
// One wait belongs to one state of the workspace and ends after `forkGoalLoopWaitMinutes`; then the
// goal goes on, and that same state is never waited on again.
import { describeGoalWait, type GoalRecord, type GoalWait } from '../../../shared/fork/goal-loop'
import type { ForkGoalWaiting } from '../../../shared/fork/goal-loop-wire'

export type GoalPullRequestQuestion = {
  worktreeId: string | null
  /** The turn end judged: only a read made after it speaks for what the agent left. */
  idleSince: number
  /** When the wait began, or now for a new one. */
  since: number
  prior: GoalWait | null
}

/** What the workspace's pull request makes the goal wait for; null when it does not. */
export type GoalPullRequestWait = Pick<GoalWait, 'pr' | 'confirmed'> & {
  kind: 'checks' | 'review'
}

export type GoalPullRequestRead = (
  question: GoalPullRequestQuestion
) => Promise<GoalPullRequestWait | null>

type Target = { worktreeId: string | null; idleSince: number }

/** Whether the goal, just found unmet, waits. Starts, keeps or ends its wait. */
export async function holdGoal(
  goal: GoalRecord,
  target: Target,
  input: { fingerprint: string; saysWaiting: boolean; now: number; waitMs: number },
  pullRequest: GoalPullRequestRead
): Promise<boolean> {
  const { now, fingerprint, idleSince } = { ...input, idleSince: target.idleSince }
  const prior =
    goal.wait && (goal.wait.key === fingerprint || goal.wait.idleSince === idleSince)
      ? goal.wait
      : null
  if (input.waitMs <= 0 || prior?.over) {
    return false
  }
  const since = prior?.since ?? now
  const due = await pullRequest({ ...target, since, prior })
  const found = due ?? (input.saysWaiting ? { kind: 'command' as const } : null)
  if (!found) {
    delete goal.wait
    return false
  }
  goal.wait = { ...found, since, key: fingerprint, idleSince }
  if (now - since >= input.waitMs) {
    goal.wait.over = true
    return false
  }
  return true
}

/** Whether a goal already waiting at this turn end still does, so its check need not run again. */
export async function stillHeld(
  goal: GoalRecord,
  target: Target,
  input: { now: number; waitMs: number; overBudget: boolean },
  pullRequest: GoalPullRequestRead
): Promise<boolean> {
  const wait = goal.wait
  if (
    !wait ||
    wait.over ||
    wait.kind === 'command' ||
    wait.idleSince !== target.idleSince ||
    input.overBudget ||
    input.now - wait.since >= input.waitMs
  ) {
    return false
  }
  const due = await pullRequest({ ...target, since: wait.since, prior: wait })
  if (due?.confirmed) {
    wait.confirmed = true
  }
  return due?.kind === wait.kind
}

/** BAD-2140: goals looked at while their chat sleeps: one that waits, whose message was refused, or
 *  that goes on after a Stop (BAD-2373). */
export function goalsWatchedAsleep(goals: readonly GoalRecord[]): ReadonlySet<string> {
  return new Set(
    goals
      .filter((goal) => goal.wait || goal.sendFailures > 0 || goal.resumedAt !== undefined)
      .map((goal) => goal.id)
  )
}

/** Why the goal goes on after this turn end though what it waited for did not come; else null. */
export function goalWaitEnded(goal: GoalRecord, idleSince: number, waitMs: number): string | null {
  const wait = goal.wait
  return wait?.over && wait.idleSince === idleSince
    ? `Orca stopped ${describeGoalWait({ kind: wait.kind, prNumber: wait.pr?.number })} after ${Math.round(waitMs / 60_000)} minutes.`
    : null
}

/** The wait as `orca goal list` and the desktop show it. */
export function goalWaiting(goal: GoalRecord, waitMs: number): ForkGoalWaiting | null {
  const wait = goal.wait
  return goal.status === 'active' && wait && !wait.over
    ? {
        kind: wait.kind,
        since: wait.since,
        until: wait.since + waitMs,
        ...(wait.pr ? { prNumber: wait.pr.number, prUrl: wait.pr.url } : {})
      }
    : null
}
