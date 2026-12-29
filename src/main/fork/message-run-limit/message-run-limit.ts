// BAD-2206 (FORK.md "Message rules start a limited number of runs"): a rule on new group messages
// (Telegram, Feishu / Lark, Slack) starts one run for every message of anyone in the group. Each
// automation takes only so many of them an hour (10, or its own number); what comes above is kept as
// one skipped run that counts and names the messages. A rule that names its senders is not limited.
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { recordSkippedEventRun } from '../../automations/automation-skipped-event-run'
import type { AutomationRunWriter } from '../../automations/run-history/run-writer'
import { agentGuardAutomationMessageLimit } from '../agent-guards/agent-guards-scopes'
import { notifyForkInboxSourceChanged } from '../idle-recovery/idle-recovery-sources'

export const MESSAGE_LIMIT_WINDOW_MS = 60 * 60_000
export const MESSAGE_LIMIT_REASON = 'Message limit:'

type RuledAutomation = Pick<Automation, 'id' | 'on'>
type MessageRunLimitContext = {
  store: { listAutomationRuns(automationId: string): readonly AutomationRun[] }
  runs: Pick<AutomationRunWriter, 'createRun' | 'updateRun' | 'repeatSkip'>
}

/** When each automation's limited runs started: run history keeps too few rows for a high limit. */
const startedAt = new Map<string, number[]>()

export function isMessageLimitSkip(run: Pick<AutomationRun, 'status' | 'error'>): boolean {
  return (
    run.status === 'skipped_unavailable' && run.error?.startsWith(MESSAGE_LIMIT_REASON) === true
  )
}

/** A new group message, unless a rule of this automation names its sender. */
function isLimited(automation: RuledAutomation, event: AutomationRunEvent | undefined): boolean {
  if (event?.event !== 'message') {
    return false
  }
  return !automation.on?.some(
    (rule) =>
      rule.source === event.source &&
      'from' in rule &&
      rule.from?.length &&
      (rule.id === event.triggerId || rule.from.includes(event.actorId ?? ''))
  )
}

function startsInWindow(
  { store }: MessageRunLimitContext,
  automation: RuledAutomation,
  now: number
): number {
  const since = now - MESSAGE_LIMIT_WINDOW_MS
  const noted = (startedAt.get(automation.id) ?? []).filter((at) => at > since)
  startedAt.set(automation.id, noted)
  // After a restart only run history knows them.
  const kept = store
    .listAutomationRuns(automation.id)
    .filter(
      (run) =>
        run.trigger === 'event' &&
        run.createdAt > since &&
        !run.status.startsWith('skipped_') &&
        !run.handledInTurn &&
        isLimited(automation, run.event)
    )
  return Math.max(noted.length, kept.length)
}

/** The skipped run a message past the automation's hourly limit is kept as, or null when it may
 *  start one. Asked in the automation's lane, so messages that come together are counted in turn. */
export async function forkMessageRunSkip(
  ctx: MessageRunLimitContext,
  automation: Automation,
  event: AutomationRunEvent
): Promise<AutomationRun | null> {
  const limit = agentGuardAutomationMessageLimit(automation.id)
  if (
    limit === 0 ||
    !isLimited(automation, event) ||
    startsInWindow(ctx, automation, Date.now()) < limit
  ) {
    return null
  }
  // The same words each time, so skips in a row fold into one row and never push real runs out.
  const reason = `${MESSAGE_LIMIT_REASON} group messages started this automation ${limit} ${limit === 1 ? 'time' : 'times'} in the last hour, the most it takes, so this one started nothing.`
  const folded = await ctx.runs.repeatSkip(automation.id, reason, event.occurredAt, event)
  if (folded) {
    return folded
  }
  const skipped = await recordSkippedEventRun(ctx.runs, automation, event, reason)
  notifyForkInboxSourceChanged()
  return skipped
}

/** A run was made for this event: a limited one counts. */
export function forkMessageRunStarted(
  automation: RuledAutomation,
  event: AutomationRunEvent
): void {
  if (isLimited(automation, event)) {
    startedAt.set(automation.id, [...(startedAt.get(automation.id) ?? []), Date.now()])
  }
}

/** A restart, for tests: only run history is left. */
export function forgetMessageRunStartsForTests(): void {
  startedAt.clear()
}
