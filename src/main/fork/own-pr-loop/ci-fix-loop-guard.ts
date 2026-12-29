// CI fix loop limit (BAD-2052, FORK.md "Own pull request loop limit"). BAD-2031 counts a ci_failed
// rule's starts on one workflow and commit for dispatched runs; an agent that answers each failure by
// pushing a new commit makes a new commit each time and was never counted. A pushed failure on a
// branch whose commit an agent's run made is one more in a row: the rule's previous run there, or
// (BAD-2136) any other run on this host, so two rules cannot keep each other's CI loop alive. Past
// CI_LOOP_STARTS in a row the next is held. A failure on a commit no run made (a person's), a
// passing run of the workflow on the branch, running the automation by hand and Dismiss start the
// count again. BAD-2098: a commit whose maker cannot be told neither counts nor starts it again.
// BAD-2118: past CI_LOOP_UNKNOWN_STARTS in a row with no person's commit among them, one whose maker
// cannot be told is held too, so a rule Orca can never read still stops.
import { randomUUID } from 'node:crypto'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { ConnectorDelivery } from '../../../shared/connectors/connector-cloud-contract'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import type { EventStartGate } from '../../automations/automation-trigger-runs'

type TriggerDelivery = Extract<ConnectorDelivery, { kind: 'trigger' }>

export const CI_FIX_LOOP_REASON = 'CI fix loop limit:'
// A slow worktree or GitHub read never holds the delivery: an unknown maker leaves the count as it
// is, an unknown pass is none.
const CI_FIX_READ_TIMEOUT_MS = 5_000

export type CiBranchFailure = {
  repoId: string
  workflowId: string
  headSha: string
  headBranch: string
}

export type CiFixLoopDeps = {
  store: { listAutomationRuns(automationId: string): readonly AutomationRun[] }
  runForEvent(
    automationId: string,
    event: AutomationRunEvent,
    gate?: EventStartGate
  ): Promise<AutomationRun | null>
  stopped(): void
  releasedAt?(automationId: string): Promise<number>
  /** Whether this run's own work made the commit on that branch; null when it cannot tell. */
  runMadeCommit?(run: AutomationRun, failure: CiBranchFailure): Promise<boolean | null>
  /** BAD-2136: whether another run on this host, of any automation, is known to have made it. */
  otherRunMadeCommit?(failure: CiBranchFailure, previous: AutomationRun | null): Promise<boolean>
  /** When the workflow last passed on the branch (ms; 0 when never or unknown). */
  lastPassAt?(failure: CiBranchFailure): Promise<number>
  now?: () => number
}

/** A pushed (not dispatched) failed CI run the delivery reports with its branch, or null. */
export function ciBranchFailureOf(
  event: AutomationRunEvent,
  delivery: Pick<TriggerDelivery, 'event'>
): CiBranchFailure | null {
  const ci = delivery.event.ci
  if (event.source !== 'github' || event.event !== 'ci_failed' || !ci || ci.dispatched) {
    return null
  }
  return ci.headBranch
    ? {
        repoId: ci.repoId,
        workflowId: ci.workflowId,
        headSha: ci.headSha,
        headBranch: ci.headBranch
      }
    : null
}

export function ciBranchKey(failure: CiBranchFailure): string {
  return `${failure.repoId}:${failure.workflowId}:${failure.headBranch}`
}

function startedOnBranch(run: AutomationRun, key: string): boolean {
  return (
    run.trigger === 'event' && !run.status.startsWith('skipped_') && run.event?.ciBranch === key
  )
}

function newestRuns(deps: CiFixLoopDeps, automationId: string, since: number): AutomationRun[] {
  return deps.store
    .listAutomationRuns(automationId)
    .filter((run) => run.createdAt >= since)
    .toSorted((a, b) => b.createdAt - a.createdAt)
}

/** How many of this automation's latest starts on the branch, newest first and since `since`, were
 *  failures of commits an agent's run made; a person's commit or a run by hand ends the count, and
 *  one whose maker is unknown is passed over. */
function agentStreak(
  deps: CiFixLoopDeps,
  automationId: string,
  key: string,
  since: number
): number {
  let streak = 0
  for (const run of newestRuns(deps, automationId, since)) {
    if (run.trigger === 'manual') {
      break
    }
    if (!startedOnBranch(run, key)) {
      continue
    }
    if (run.event?.ciCommitUnknown) {
      continue
    }
    if (run.event?.ciAgentCommit !== true) {
      break
    }
    streak++
  }
  return streak
}

/** BAD-2118: how many of this automation's latest starts on the branch, newest first and since
 *  `since`, were on no commit known to be a person's: its agent's or one whose maker is unknown. */
function unprovenStreak(
  deps: CiFixLoopDeps,
  automationId: string,
  key: string,
  since: number
): number {
  let streak = 0
  for (const run of newestRuns(deps, automationId, since)) {
    if (run.trigger === 'manual') {
      break
    }
    if (!startedOnBranch(run, key)) {
      continue
    }
    if (!run.event?.ciAgentCommit && !run.event?.ciCommitUnknown) {
      break
    }
    streak++
  }
  return streak
}

/** The newest start on each branch: the run whose commits the next failure there is compared with. */
export function latestCiStarts(runs: readonly AutomationRun[]): AutomationRun[] {
  const latest = new Map<string, AutomationRun>()
  for (const run of runs) {
    const key = run.event?.ciBranch
    if (key && startedOnBranch(run, key) && run.createdAt > (latest.get(key)?.createdAt ?? -1)) {
      latest.set(key, run)
    }
  }
  return [...latest.values()]
}

/** The latest start of this automation on the branch: the run whose agent would have pushed. */
function previousStart(
  deps: CiFixLoopDeps,
  automationId: string,
  key: string
): AutomationRun | null {
  return (
    latestCiStarts(deps.store.listAutomationRuns(automationId)).find(
      (run) => run.event?.ciBranch === key
    ) ?? null
  )
}

function agentRefusal(streak: number, limit: number, branch: string): string | null {
  return streak >= limit
    ? `${CI_FIX_LOOP_REASON} ${streak} failed runs of this workflow on ${branch}, each on a commit an agent's run pushed, started it in a row, the most it takes, so this one started nothing. A commit a person pushes, a run of the workflow that passes, running the automation yourself, or Dismiss on its inbox row starts the count again.`
    : null
}

function unknownRefusal(streak: number, limit: number, branch: string): string | null {
  return streak >= limit
    ? `${CI_FIX_LOOP_REASON} ${streak} failed runs of this workflow on ${branch} started this automation in a row and Orca could not tell who made this commit (the run's worktree is gone or could not be read), the most it takes, so this one started nothing. A commit Orca can tell someone else pushed, a run of the workflow that passes, running the automation yourself, or Dismiss on its inbox row starts the count again.`
    : null
}

export async function runCiFixLoopGuarded(
  deps: CiFixLoopDeps,
  automationId: string,
  event: AutomationRunEvent,
  failure: CiBranchFailure,
  windowMs: number,
  limits: { agent: number; unknown: number }
): Promise<AutomationRun | null> {
  const key = ciBranchKey(failure)
  const releasedAt = (await deps.releasedAt?.(automationId).catch(() => 0)) ?? 0
  const previous = previousStart(deps, automationId, key)
  const [ownMade, otherMade] = await Promise.all([
    previous && deps.runMadeCommit
      ? withTimeout(
          deps.runMadeCommit(previous, failure).catch(() => null),
          CI_FIX_READ_TIMEOUT_MS,
          null
        )
      : false,
    deps.otherRunMadeCommit
      ? withTimeout(
          deps.otherRunMadeCommit(failure, previous).catch(() => false),
          CI_FIX_READ_TIMEOUT_MS,
          false
        )
      : false
  ])
  const made = otherMade || ownMade
  const agentCommit = made === true
  const passedAt =
    made !== false && deps.lastPassAt
      ? await withTimeout(
          deps.lastPassAt(failure).catch(() => 0),
          CI_FIX_READ_TIMEOUT_MS,
          0
        )
      : 0
  const { chain: _untrusted, ...own } = event
  const gate: EventStartGate = {
    reserve: async (automation) => {
      const since = Math.max((deps.now?.() ?? Date.now()) - windowMs, releasedAt + 1, passedAt + 1)
      const skipped =
        made === null
          ? unknownRefusal(
              unprovenStreak(deps, automation.id, key, since),
              limits.unknown,
              failure.headBranch
            )
          : agentCommit
            ? agentRefusal(
                agentStreak(deps, automation.id, key, since),
                limits.agent,
                failure.headBranch
              )
            : null
      if (skipped) {
        console.info(`[fork ci loop] a pushed CI failure started nothing: ${skipped}`)
        return { refused: true, skipped }
      }
      return {
        event: {
          ...own,
          ciBranch: key,
          ...(agentCommit ? { ciAgentCommit: true } : {}),
          ...(made === null ? { ciCommitUnknown: true } : {})
        },
        runId: randomUUID()
      }
    },
    created: () => {}
  }
  const run = await deps.runForEvent(automationId, own, gate)
  if (run?.status === 'skipped_unavailable' && run.error?.startsWith(CI_FIX_LOOP_REASON)) {
    deps.stopped()
  }
  return run
}
