// BAD-1136: every guard decision lands in the trace log (main.trace.ndjson, a crash.breadcrumb span
// named restart_guard_decision), so a live check can read whether a quit, restart or update
// install was asked about, waited or let through, and why. Keep electron out of this file.
import type { CrashReportBreadcrumbData } from '../../../shared/crash-reporting/crash-reporting'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import type { RestartGuardDecision } from './restart-guard-machine'

export const RESTART_GUARD_DECISION_TRACE = 'restart_guard_decision'

export function restartGuardDecisionData(
  decision: RestartGuardDecision
): CrashReportBreadcrumbData {
  const schedules = decision.busy.filter((chat) => chat.schedules?.length).length
  const terminals = decision.busy.filter((chat) => chat.terminal).length
  return {
    kind: decision.kind,
    outcome: decision.outcome,
    reason: decision.reason,
    busy: decision.busy.length,
    chats: decision.busy.length - terminals,
    terminals,
    questions: decision.busy.filter((chat) => chat.activity.kind === 'question').length,
    ...(schedules ? { schedules } : {}),
    ...(decision.source ? { source: decision.source } : {}),
    ...(decision.capMinutes ? { cap_minutes: decision.capMinutes } : {})
  }
}

export function recordRestartGuardDecision(decision: RestartGuardDecision): void {
  const data = restartGuardDecisionData(decision)
  recordDurableCrashBreadcrumb(RESTART_GUARD_DECISION_TRACE, data)
  console.info(`[restart-guard] ${RESTART_GUARD_DECISION_TRACE} ${JSON.stringify(data)}`)
}
