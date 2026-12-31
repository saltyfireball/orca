// Automation limit hold (FORK.md, BAD-1332): the chat run observer's limit follow. A run whose turn a
// usage limit ended is recorded limit-stopped (still open, the reset in its text) instead of failed;
// the next turn its chat ends decides it: a success (the limit resume's continue) completes the run,
// another limit stop keeps following with the new reset, anything else fails it. Nothing continued
// within AUTOMATION_LIMIT_FOLLOW_MS of the reset fails it as not continued.
import type { AgentJournalSnapshot } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionTurnCompletionEvent } from '../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { automationLimitStoppedNotContinued } from '../../../shared/fork/automation-limit-hold'
import type { AutomationRunCompletionObservation } from '../../automations/observation/run-completion-watcher'
import {
  AUTOMATION_LIMIT_FOLLOW_MS,
  forkNoteAutomationRunLimitStopped,
  forkRunTurnUsageLimit
} from './automation-limit-stop-note'

export type AutomationLimitFollowHost = {
  subscribeTurnCompletions(subscriber: {
    id: string
    emit: (event: AgentSessionTurnCompletionEvent) => void
  }): () => void
}

export type AutomationLimitFollowInput = {
  host: AutomationLimitFollowHost
  run: AutomationRun
  sessionId: string
  agent: string
  snapshot: Pick<AgentJournalSnapshot, 'items'>
  turnItemId: string | null
  /** What the run's own turn would record without the follow. */
  observation: AutomationRunCompletionObservation
  /** The observer already follows this run: nothing new is subscribed. */
  following: boolean
  finish(result: AutomationRunCompletionObservation): void
  /** Moves the observer's deadline to `at`, settling with `result` then. */
  rearm(deadline: { at: number; result: AutomationRunCompletionObservation }): void
  now?: () => number
}

/** Null when the run's turn did not end at a usage limit; else the follow, with its stop. */
export function followForkAutomationRunLimit(
  input: AutomationLimitFollowInput
): { stop: () => void } | null {
  if (input.observation.status !== 'dispatch_failed' || !input.turnItemId) {
    return null
  }
  const limit = forkRunTurnUsageLimit(input.snapshot, input.turnItemId)
  if (!limit) {
    return null
  }
  if (input.following) {
    return { stop: () => undefined }
  }
  const now = input.now ?? Date.now
  const output = input.observation.outputSnapshot ?? null
  const note = (resetsAt: number | null): void => {
    forkNoteAutomationRunLimitStopped(input.run, resetsAt)
    input.rearm({
      at: Math.max(resetsAt ?? 0, now()) + AUTOMATION_LIMIT_FOLLOW_MS,
      result: {
        status: 'dispatch_failed',
        outputSnapshot: output,
        error: automationLimitStoppedNotContinued(input.agent)
      }
    })
  }
  note(limit.resetsAt ?? null)
  const stop = input.host.subscribeTurnCompletions({
    id: `automation-run-limit:${input.run.id}`,
    emit: (event) => {
      if (event.type !== 'completion' || event.completion.sessionId !== input.sessionId) {
        return
      }
      const completion = event.completion
      if (completion.turnId === input.turnItemId) {
        return
      }
      if (completion.outcome === 'success') {
        input.finish({ status: 'completed', outputSnapshot: output, error: null })
        return
      }
      if (completion.failure?.kind === 'usageLimitReached') {
        note(completion.failure.usageLimit?.resetsAt ?? null)
        return
      }
      input.finish({
        status: 'dispatch_failed',
        outputSnapshot: output,
        error: `${input.agent} did not complete this run after its usage limit. Open the chat and try again.`
      })
    }
  })
  return { stop }
}

/** The chat run observer's limit follow for one run (its file sits at max-lines, so this keeps the
 *  follow's state): `follows` starts or keeps the follow for a run's ended turn and takes over the
 *  observer's `deadline` with its own; `stop` ends it when the observer settles. */
export function forkRunLimitFollower(
  host: AutomationLimitFollowHost,
  run: AutomationRun,
  sessionId: string,
  agent: string
): {
  follows(
    snapshot: AutomationLimitFollowInput['snapshot'],
    turnItemId: string | null,
    observation: AutomationRunCompletionObservation,
    finish: (result: AutomationRunCompletionObservation) => void,
    deadline: ReturnType<typeof setTimeout>
  ): boolean
  /** The observer found the continuing message and reads its answer itself; the deadline stays. */
  continued(): void
  stop(): void
} {
  let stopFollow: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    follows(snapshot, turnItemId, observation, finish, deadline) {
      const follow = followForkAutomationRunLimit({
        host,
        run,
        sessionId,
        agent,
        snapshot,
        turnItemId,
        observation,
        following: stopFollow !== undefined,
        finish,
        rearm: (at) => {
          clearTimeout(deadline)
          clearTimeout(timer)
          timer = setTimeout(() => finish(at.result), Math.max(1, at.at - Date.now()))
        }
      })
      if (!follow) {
        return false
      }
      stopFollow ??= follow.stop
      return true
    },
    continued() {
      stopFollow?.()
      stopFollow = undefined
    },
    stop() {
      stopFollow?.()
      clearTimeout(timer)
    }
  }
}
