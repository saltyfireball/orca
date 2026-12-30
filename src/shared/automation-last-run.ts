// Run facts both the desktop and the phone page list automations by; each side words them.
import type { AutomationRun, AutomationRunStatus } from './automations/history/automation-run'

export type AutomationLastRunTone =
  | 'failed'
  | 'succeeded'
  | 'running'
  | 'skipped'
  | 'never'
  | 'unknown'

export function indexLatestAutomationRuns<
  Run extends Pick<AutomationRun, 'automationId' | 'createdAt'>
>(runs: readonly Run[]): ReadonlyMap<string, Run> {
  const latest = new Map<string, Run>()
  for (const run of runs) {
    const existing = latest.get(run.automationId)
    if (!existing || run.createdAt > existing.createdAt) {
      latest.set(run.automationId, run)
    }
  }
  return latest
}

/** Last-run outcomes that need a person: the run failed, or could not start without help. */
export const ATTENTION_RUN_STATUSES: ReadonlySet<string> = new Set<AutomationRunStatus>([
  'dispatch_failed',
  'skipped_needs_interactive_auth',
  'skipped_unavailable'
])

/** Fork (BAD-2242): the run the list speaks for. A check that found nothing to do, or a missed time,
 *  says nothing about the work, so a failure of the newest run that started stands behind it. */
export function automationRunToList<Run extends Pick<AutomationRun, 'status' | 'createdAt'>>(
  runs: readonly Run[]
): Run | null {
  let latest: Run | null = null
  let started: Run | null = null
  for (const run of runs) {
    if (!latest || run.createdAt > latest.createdAt) {
      latest = run
    }
    if (!run.status.startsWith('skipped_') && (!started || run.createdAt > started.createdAt)) {
      started = run
    }
  }
  const quiet = latest?.status === 'skipped_precheck' || latest?.status === 'skipped_missed'
  return quiet && started?.status === 'dispatch_failed' ? started : latest
}

export function getToneForAutomationRunStatus(status: AutomationRunStatus): AutomationLastRunTone {
  if (status === 'dispatch_failed') {
    return 'failed'
  }
  if (status === 'completed') {
    return 'succeeded'
  }
  if (status === 'pending' || status === 'dispatching' || status === 'dispatched') {
    return 'running'
  }
  if (status.startsWith('skipped')) {
    return 'skipped'
  }
  return 'unknown'
}
