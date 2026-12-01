// Automation limit hold (FORK.md, BAD-1332): what a scheduled or event run records when the account
// it would use is at a usage limit (held, fired once at the reset), signed out (skipped, and the
// automation switched off after a few), or stopped at its limit mid-run (limit-stopped, completed
// when the chat's limit resume finishes it). Pure: copy, codes and reads of run history.
import type { AutomationRun } from '../automations/history/automation-run'
import type { AutomationRunFailure } from '../automations/history/automation-run-failure-copy'

/** Run codes. Clients that do not know them show the run's `error` text as it is. */
export const AUTOMATION_HELD_CODE = 'forkUsageLimitHeld'
export const AUTOMATION_SIGNED_OUT_CODE = 'forkSignedOut'
export const AUTOMATION_LIMIT_STOPPED_CODE = 'forkLimitStopped'

/** Signed-out runs in a row after which the automation is switched off. */
export const AUTOMATION_SIGNED_OUT_SWITCH_OFF_AFTER = 3

/** A held run fires this long after the stated reset, so the next usage reading has caught up. */
export const AUTOMATION_HELD_FIRE_MARGIN_MS = 60_000

/** The account a run would start on, as this host's usage snapshot shows it. */
export type AutomationAccountState = {
  label: string
  signedOut: boolean
  /** When its spent windows reset: undefined when nothing is spent, null when the reset is unknown. */
  spentUntil: number | null | undefined
}

/** A fixed clock (never relative to now), so repeated held slots carry the same text and fold. */
export function automationHoldClock(at: number): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date(at))
}

export function automationHeldFailure(account: string, resetsAt: number): AutomationRunFailure {
  return {
    error: `Held: ${account} is at its usage limit until ${automationHoldClock(resetsAt)}. Orca fires this run once then.`,
    errorCode: AUTOMATION_HELD_CODE,
    errorParams: { resetsAt, account }
  }
}

export function automationSignedOutFailure(account: string): AutomationRunFailure {
  return {
    error: `Skipped: ${account} is signed out. Sign it in again; after ${AUTOMATION_SIGNED_OUT_SWITCH_OFF_AFTER} such runs in a row Orca switches this automation off.`,
    errorCode: AUTOMATION_SIGNED_OUT_CODE,
    errorParams: { account }
  }
}

/** The run's turn ended at a usage limit: it stays open until the chat's limit resume finishes it. */
export function automationLimitStoppedFailure(resetsAt: number | null): AutomationRunFailure {
  return {
    error: `Limit-stopped: its turn ended at a usage limit${
      resetsAt !== null ? ` that resets ${automationHoldClock(resetsAt)}` : ''
    }. This run completes when the chat's limit resume finishes it.`,
    errorCode: AUTOMATION_LIMIT_STOPPED_CODE,
    ...(resetsAt !== null ? { errorParams: { resetsAt } } : {})
  }
}

/** The run's turn ended at a usage limit and nothing continued it before Orca stopped waiting. */
export function automationLimitStoppedNotContinued(agent: string): string {
  return `${agent} stopped at its usage limit and the chat was not continued. Open the chat to continue it.`
}

export function automationSignedOutSwitchOffNotice(
  automationName: string,
  account: string
): { subject: string; body: string } {
  return {
    subject: `${automationName} switched off: its account is signed out`,
    body: [
      `${automationName} was skipped ${AUTOMATION_SIGNED_OUT_SWITCH_OFF_AFTER} times in a row because ${account} is signed out, so Orca switched it off.`,
      'Sign the account in again, then switch the automation back on.',
      'This is sent once.'
    ].join('\n')
  }
}

/** A turn that ended on a usage limit or a sign-in failure: never news an agent.error rule starts on. */
export function isLimitOrSignInFailure(failure: { kind: string } | null | undefined): boolean {
  return failure?.kind === 'usageLimitReached' || failure?.kind === 'notSignedIn'
}

function newestFirst(runs: readonly AutomationRun[]): AutomationRun[] {
  return [...runs].sort((a, b) => b.createdAt - a.createdAt)
}

/** The automation's latest run, when it is a held row: its reset. */
export function automationHeldRun(
  runs: readonly AutomationRun[]
): { run: AutomationRun; resetsAt: number } | null {
  const latest = newestFirst(runs)[0]
  const resetsAt = Number(latest?.errorParams?.resetsAt)
  return latest &&
    latest.status === 'skipped_unavailable' &&
    latest.errorCode === AUTOMATION_HELD_CODE &&
    Number.isFinite(resetsAt)
    ? { run: latest, resetsAt }
    : null
}

/** Signed-out runs at the end of the history, a folded row counting each occurrence. */
export function automationTrailingSignedOutRuns(runs: readonly AutomationRun[]): number {
  let count = 0
  for (const run of newestFirst(runs)) {
    if (run.errorCode !== AUTOMATION_SIGNED_OUT_CODE || run.status !== 'skipped_unavailable') {
      break
    }
    count += run.occurrenceCount ?? 1
  }
  return count
}
