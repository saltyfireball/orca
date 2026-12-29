// BAD-2210: the automation runs that count as wakes: a webhook's run into a chat its automation
// reuses, and a chat's own saved wait. At the limit a delivery is recorded as a skipped run with the
// reason and kept, payload too, until a person writes in the chat; a wait stays due and is asked
// again each tick. Schedules, other events and Run now are not counted.
import { randomUUID } from 'node:crypto'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { automationRunRecency } from '../../../shared/automations/history/automation-session-reuse'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { structuredSessionMailReach } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { forkWebhookDeliveryHeldFor } from '../webhooks/webhook-run-hold'
import { forkWakeLimits } from './wake-limit'

type WakeAutomation = Pick<Automation, 'id' | 'bot'> & { reuseSession?: boolean }
type WokenRun = Pick<AutomationRun, 'id' | 'event' | 'forkWebhookPayloadId'>

/** The delivery this run was made for, not a Rerun of one. */
const isWebhookRun = (run: WokenRun): boolean =>
  run.event?.source === 'webhook' || run.forkWebhookPayloadId === run.id

let runsOf: (automationId: string) => readonly AutomationRun[] = () => []

export function setForkWakeLimitRuns(read: typeof runsOf): void {
  runsOf = read
}

/** The chat that made this wait, or the one it went on in after a /clear. */
function waitChat(chat: string): string {
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(chat)
  const reach = store && record ? structuredSessionMailReach(store, record, null) : null
  return reach?.kind === 'reachable' ? reach.session.sessionId : chat
}

/** The chat this automation's next run goes into, when it reuses one. */
function reusedChat(automation: WakeAutomation): string | null {
  const reuses = automation.bot ? automation.bot.runsIn !== 'new' : automation.reuseSession
  const runs = reuses ? runsOf(automation.id).filter((run) => run.chatSessionId) : []
  return (
    runs.toSorted((a, b) => automationRunRecency(b) - automationRunRecency(a))[0]?.chatSessionId ??
    null
  )
}

/** Why a chat's wait does not wake it now, or null. The same words while it waits, so the tick's
 *  retries fold into one row. */
export function forkWakeWaitHeld(
  automation: Pick<Automation, 'id' | 'forkWakeChat'>
): { error: string } | null {
  const limits = forkWakeLimits()
  const chat = limits && automation.forkWakeChat ? waitChat(automation.forkWakeChat) : null
  if (!limits || !chat || !limits.atLimit(chat, automation.id)) {
    return null
  }
  limits.hold(chat)
  return { error: limits.reason(chat) }
}

/** The bot webhook calls being started from the kept list: a refusal leaves one where it is. */
const starting = new Set<string>()

const callKey = (automationId: string, event: AutomationRunEvent | undefined): string =>
  `${automationId}:${event?.key ?? ''}`

export async function asKeptDelivery<T>(
  automationId: string,
  event: AutomationRunEvent | undefined,
  run: () => Promise<T>
): Promise<T> {
  const key = callKey(automationId, event)
  starting.add(key)
  try {
    return await run()
  } finally {
    starting.delete(key)
  }
}

/** Dispatch hook: why this run may not wake its chat now, or null. */
export function forkWakeRunHeld(automation: Automation, run: WokenRun): string | null {
  if (automation.forkWakeChat) {
    return forkWakeWaitHeld(automation)?.error ?? null
  }
  const limits = forkWakeLimits()
  const chat = limits && isWebhookRun(run) ? reusedChat(automation) : null
  if (!limits || !chat || !limits.atLimit(chat, automation.id)) {
    return null
  }
  const reason = limits.reason(chat)
  if (run.event?.source !== 'webhook') {
    forkWebhookDeliveryHeldFor(automation.id, chat)
  } else if (!starting.has(callKey(automation.id, run.event))) {
    void limits.keep(chat, { id: randomUUID(), automationId: automation.id, event: run.event })
  }
  limits.hold(chat)
  return reason
}

/** The chat a delivery to this automation's hook would be held for now, or null. */
export function forkWakeDeliveryChat(automation: WakeAutomation | null): string | null {
  const limits = forkWakeLimits()
  const chat = limits && automation ? reusedChat(automation) : null
  return limits && automation && chat && limits.atLimit(chat, automation.id) ? chat : null
}

/** Launch hook: the run's agent has its prompt. */
export function forkNoteWakeRun(
  automation: Pick<Automation, 'id' | 'forkWakeChat'>,
  run: WokenRun,
  launched: { chatSessionId?: string | null }
): void {
  if (launched.chatSessionId && (automation.forkWakeChat || isWebhookRun(run))) {
    forkWakeLimits()?.note(launched.chatSessionId, automation.id)
  }
}
