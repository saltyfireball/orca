// BAD-2159 (FORK.md "Automation run triggers"): since upstream v1.4.324 a scheduled run whose agent
// failed to start is tried again up to four times, and each failed try is a run of its own. Its
// `automation.run_failed` rules hear of the slot once: when a try fails with none to follow, or on the
// scheduler pass that finds the tries given up (the next slot came, grace passed, the automation was
// switched off, or a person's Run now did the job). What is owed is kept in a file, so a restart
// between two tries loses nothing. A one-time wait's tries follow the same rule.
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import { onceStartRetryState } from '../../../shared/automation-once'
import {
  isRetryableStartFailure,
  scheduledStartRetryDue
} from '../../../shared/automations/scheduling/automation-start-retry'
import { isObjectValue } from '../../../shared/fork/unknown-field'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { startChainedRuns } from '../../automations/automation-chain-start'
import type { AutomationTriggerRunContext } from '../../automations/automation-trigger-runs'
import { missedBeyondGrace } from '../../automations/dispatch/dispatch-refusal'
import { KeptRecords } from '../kept-records/kept-records'

/** `raised`: its rules have heard; kept so a slot tried again after that tells them nothing more. */
type SlotFailure = { automationId: string; scheduledFor: number; raised: boolean; at: number }

export const slotFailures = new KeptRecords<SlotFailure>({
  fileName: 'fork-automation-slot-failures.json',
  keepMs: 90 * 24 * 60 * 60 * 1000,
  max: 500,
  valid: (value): value is SlotFailure =>
    isObjectValue(value) &&
    typeof value.automationId === 'string' &&
    typeof value.scheduledFor === 'number' &&
    typeof value.raised === 'boolean' &&
    typeof value.at === 'number'
})

type Slot = Pick<SlotFailure, 'automationId' | 'scheduledFor'>

const sameSlot = (a: Slot, b: Slot): boolean =>
  a.automationId === b.automationId && a.scheduledFor === b.scheduledFor

/** Whether this run is a try the scheduler may repeat: a wait's own, else a schedule's. */
function isTry(automation: Automation, run: AutomationRun): boolean {
  return automation.once ? run.trigger !== 'manual' : run.trigger === 'scheduled'
}

function triesOf(
  automation: Automation,
  runs: readonly AutomationRun[],
  scheduledFor: number
): AutomationRun[] {
  return runs.filter((run) => isTry(automation, run) && run.scheduledFor === scheduledFor)
}

/** Whether the scheduler will try the slot again, by its own rules, however long from now. */
function triedAgain(
  ctx: AutomationTriggerRunContext,
  automation: Automation,
  runs: readonly AutomationRun[],
  scheduledFor: number,
  now: number
): boolean {
  if (!automation.enabled) {
    return false
  }
  if (automation.once) {
    return onceStartRetryState(runs, Infinity).kind === 'retry'
  }
  const { automations } = ctx.store.parts
  return (
    scheduledStartRetryDue(runs, Infinity) === scheduledFor &&
    automations.getLatestAutomationOccurrence(automation, now) === scheduledFor &&
    !missedBeyondGrace({
      automation,
      scheduledFor,
      now,
      wakeGateDelayMs: ctx.wakeGateDelayMs,
      spreadMs: automations.getAutomationScheduleSpreadMs(automation, scheduledFor)
    })
  )
}

async function keep(slot: Slot, raised: boolean): Promise<void> {
  const { automationId, scheduledFor } = slot
  await slotFailures.update((records) => [
    ...records.filter((record) => !sameSlot(record, slot)),
    { automationId, scheduledFor, raised, at: Date.now() }
  ])
}

/** Tells the rules, then notes it: after a crash in between they are told again of the same run, which
 *  starts nothing twice (the event's key holds the run id). */
async function raise(
  ctx: AutomationTriggerRunContext,
  settings: Readonly<GlobalSettings>,
  run: AutomationRun
): Promise<void> {
  // Not waited for: it lasts as long as the started agent's launch.
  void startChainedRuns(ctx, settings, run)
  await keep(run, true)
}

/** A finished run's chained starts, a failed try's only when no other follows. Never throws. */
export async function forkChainEndedRun(
  ctx: AutomationTriggerRunContext,
  settings: Readonly<GlobalSettings>,
  run: AutomationRun
): Promise<void> {
  const automation = ctx.store.listAutomations().find((entry) => entry.id === run.automationId)
  const runs = automation ? ctx.store.listAutomationRuns(automation.id) : []
  if (
    !automation ||
    run.status !== 'dispatch_failed' ||
    !isTry(automation, run) ||
    (!isRetryableStartFailure(run) && triesOf(automation, runs, run.scheduledFor).length < 2)
  ) {
    return startChainedRuns(ctx, settings, run)
  }
  try {
    const known = (await slotFailures.list()).find((record) => sameSlot(record, run))
    if (triedAgain(ctx, automation, runs, run.scheduledFor, Date.now())) {
      if (!known) {
        await keep(run, false)
      }
    } else if (!known?.raised) {
      await raise(ctx, settings, run)
    }
  } catch (error) {
    console.warn('[automations] could not settle a failed start for its rules:', error)
  }
}

/** A try, or a Run now that would end the tries, is still under way. */
function underWay(
  automation: Automation,
  runs: readonly AutomationRun[],
  tries: readonly AutomationRun[]
): boolean {
  const first = Math.min(...tries.map((run) => run.createdAt))
  return [
    ...tries,
    ...(automation.once
      ? []
      : runs.filter((run) => run.trigger === 'manual' && run.createdAt >= first))
  ].some((run) => !isFinalAutomationRunStatus(run.status))
}

/** On each scheduler pass: tells the rules of each slot whose tries were given up with none left to
 *  fail. Never throws. */
export async function forkRaiseGivenUpSlots(
  ctx: AutomationTriggerRunContext,
  settings: Readonly<GlobalSettings>,
  now: number
): Promise<void> {
  const owed = (await slotFailures.list()).filter((record) => !record.raised)
  for (const slot of owed) {
    try {
      const automation = ctx.store.listAutomations().find(({ id }) => id === slot.automationId)
      const runs = automation ? ctx.store.listAutomationRuns(automation.id) : []
      const tries = automation ? triesOf(automation, runs, slot.scheduledFor) : []
      const failed = tries
        .filter((run) => run.status === 'dispatch_failed')
        .toSorted((a, b) => b.createdAt - a.createdAt)[0]
      if (!automation || !failed || tries.some((run) => run.status === 'completed')) {
        await slotFailures.update((records) => records.filter((record) => !sameSlot(record, slot)))
      } else if (
        !underWay(automation, runs, tries) &&
        !triedAgain(ctx, automation, runs, slot.scheduledFor, now)
      ) {
        await raise(ctx, settings, failed)
      }
    } catch (error) {
      console.warn('[automations] could not settle a failed start for its rules:', error)
    }
  }
}
