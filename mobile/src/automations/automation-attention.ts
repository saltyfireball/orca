// Fork (BAD-2242): the desktop list's Needs attention, on the phone: which run failed, and when.
import { ATTENTION_RUN_STATUSES } from '../../../src/shared/automation-last-run'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobileAutomationRow } from './automation-reply-schema'
import { automationDate, automationRunStatusLabel } from './automation-run-presentation'

/** An enabled automation whose last run failed or could not start; nothing runs while it is paused. */
export function automationNeedsAttention(row: MobileAutomationRow): boolean {
  const status = row.item.usageSummary?.lastRunStatus
  return (
    row.automation.enabled && !row.pausedBot && status != null && ATTENTION_RUN_STATUSES.has(status)
  )
}

export function automationAttentionText(
  row: MobileAutomationRow,
  t: Translate,
  intlLocale: string
): string | null {
  const summary = row.item.usageSummary
  if (!summary?.lastRunStatus || !automationNeedsAttention(row)) {
    return null
  }
  const label = automationRunStatusLabel(summary.lastRunStatus, t)
  const at = summary.lastRunListedAt ?? summary.lastRunAt
  return at == null ? label : `${label} · ${automationDate(at, t, intlLocale)}`
}
