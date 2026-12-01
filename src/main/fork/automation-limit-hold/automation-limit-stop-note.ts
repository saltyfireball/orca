// Automation limit hold (FORK.md, BAD-1332): a chat run whose turn a usage limit ended is not failed.
// Its row stays open and says limit-stopped with the reset, and the run observer follows the chat's
// limit resume: the next turn that succeeds completes the run. Keep electron out of this file.
import type { AgentJournalSnapshot } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionUsageLimit } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { automationLimitStoppedFailure } from '../../../shared/fork/automation-limit-hold'
import { nativeChatUsageLimitOfRow } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { findInNativeChatTurn } from '../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'

/** A limit stop is followed this long past its reset before the run is called not continued. */
export const AUTOMATION_LIMIT_FOLLOW_MS = 6 * 60 * 60 * 1000

type NoteWriter = (run: AutomationRun, resetsAt: number | null) => Promise<unknown>

let writer: NoteWriter | null = null

export function setForkAutomationLimitStopNote(next: NoteWriter | null): void {
  writer = next
}

/** The usage limit that ended this turn; null when it ended another way. */
export function forkRunTurnUsageLimit(
  snapshot: Pick<AgentJournalSnapshot, 'items'>,
  turnItemId: string
): AgentSessionUsageLimit | null {
  return findInNativeChatTurn(snapshot.items, turnItemId, nativeChatUsageLimitOfRow)
}

/** Records the run as limit-stopped, still open; never throws. */
export function forkNoteAutomationRunLimitStopped(
  run: AutomationRun,
  resetsAt: number | null
): void {
  void writer?.(run, resetsAt).catch((error: unknown) =>
    console.warn('[fork automation limit hold] could not record a limit stop:', error)
  )
}

/** The fields a limit-stopped run is written with: still dispatched, the reset in its text. */
export function automationLimitStoppedResult(run: AutomationRun, resetsAt: number | null) {
  return {
    runId: run.id,
    status: 'dispatched' as const,
    ...(run.dispatchedAt !== null ? { dispatchedAt: run.dispatchedAt } : {}),
    ...automationLimitStoppedFailure(resetsAt)
  }
}
