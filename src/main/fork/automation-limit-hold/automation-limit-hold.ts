// Automation limit hold (FORK.md, BAD-1332): at fire time a scheduled or event run asks the account
// it would start on. At a known usage limit the run is held (recorded skipped with the reset) and
// fired once at the reset, however many slots passed; signed out, it is skipped with that reason,
// and after a few in a row the automation is switched off and its owner told once. A person's own
// Run now is never held. Pause all and the spend cap are asked first, by the dispatch itself.
// Keep electron out of this file (the headless server bundles it).
import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  AutomationRun,
  AutomationRunTrigger
} from '../../../shared/automations/history/automation-run'
import type { AutomationRunFailure } from '../../../shared/automations/history/automation-run-failure-copy'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import {
  AUTOMATION_HELD_CODE,
  AUTOMATION_HELD_FIRE_MARGIN_MS,
  AUTOMATION_SIGNED_OUT_CODE,
  AUTOMATION_SIGNED_OUT_SWITCH_OFF_AFTER,
  automationHeldFailure,
  automationHeldRun,
  automationSignedOutFailure,
  automationSignedOutSwitchOffNotice,
  automationTrailingSignedOutRuns,
  type AutomationAccountState
} from '../../../shared/fork/automation-limit-hold'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'
import { forkAutomationCapRefusal } from '../agent-guards/agent-guards-scopes'

export type AutomationLimitProvider = 'claude' | 'codex'

export type AutomationLimitHoldPorts = {
  /** The agent a run would start on now, which a bot's Home pick (BAD-2253) or the chat it
   *  runs in (BAD-2359) can move off the saved one. */
  runAgent(automation: Pick<Automation, 'agentId' | 'bot'>): Promise<string>
  /** The account a new run of this provider starts on; null when the host cannot tell. */
  account(provider: AutomationLimitProvider): Promise<AutomationAccountState | null>
  /** Fires the held automation's one run now; it goes through every check a scheduled run does. */
  fire(automationId: string, event: AutomationRunEvent | undefined): Promise<unknown>
  /** Switches the automation off. */
  switchOff(automationId: string): void
  /** The owner hears of it once: the bot's Home chat, or the owner notice for another automation. */
  tellOwner(automation: Automation, notice: { subject: string; body: string }): void
  listAutomations(): readonly Automation[]
  listRuns(automationId: string): readonly AutomationRun[]
  now?: () => number
}

const PAUSED_RETRY_MS = 60_000

let ports: AutomationLimitHoldPorts | null = null
const timers = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>()

/** Wires the hold to this process's runtime; null unwires it and drops every timer. */
export function setForkAutomationLimitHoldPorts(next: AutomationLimitHoldPorts | null): void {
  for (const { timer } of timers.values()) {
    clearTimeout(timer)
  }
  timers.clear()
  ports = next
  if (next) {
    // A hold recorded before a restart fires at its reset (at once when that has passed).
    for (const automation of next.listAutomations()) {
      const held = automationHeldRun(next.listRuns(automation.id))
      if (held) {
        armHeldRun(automation.id, held.resetsAt)
      }
    }
  }
}

function nowOf(): number {
  return ports?.now?.() ?? Date.now()
}

function providerOf(agentId: string): AutomationLimitProvider | null {
  if (agentId === 'claude' || agentId === 'claude-agent-teams') {
    return 'claude'
  }
  return agentId === 'codex' ? 'codex' : null
}

/** Held or skipped for the account the run would start on; null starts it. Never throws. */
export async function forkAutomationAccountRefusal(
  automation: Pick<Automation, 'agentId' | 'once' | 'bot'>,
  trigger: AutomationRunTrigger
): Promise<AutomationRunFailure | null> {
  // A wait runs once at its own deadline, so it is never held for a later one.
  if (!ports || trigger === 'manual' || automation.once) {
    return null
  }
  let state: AutomationAccountState | null
  try {
    const provider = providerOf(await ports.runAgent(automation))
    if (!provider) {
      return null
    }
    state = await ports.account(provider)
    // An agent other than the saved one is named: the account alone would read as the saved agent's.
    if (state && provider !== providerOf(automation.agentId)) {
      state = { ...state, label: `${provider === 'codex' ? 'Codex' : 'Claude'} (${state.label})` }
    }
  } catch {
    return null
  }
  if (!state) {
    return null
  }
  if (state.signedOut) {
    return automationSignedOutFailure(state.label)
  }
  return typeof state.spentUntil === 'number' && state.spentUntil > nowOf()
    ? automationHeldFailure(state.label, state.spentUntil)
    : null
}

/**
 * A due slot of an automation whose latest run is held at the same reset folds into that row
 * instead of a new one. Never ahead of Pause all or the spend cap: those refuse through the
 * dispatch, as for any run. Signed-out runs never fold, so each is counted.
 */
export async function forkAutomationHeldSlot(
  automation: Automation,
  trigger: AutomationRunTrigger
): Promise<AutomationRunFailure | null> {
  if (!ports || trigger === 'manual') {
    return null
  }
  const held = automationHeldRun(ports.listRuns(automation.id))
  if (
    !held ||
    held.run.trigger !== trigger ||
    forkPauseAllRefusal() ||
    forkAutomationCapRefusal(automation.id, trigger)
  ) {
    return null
  }
  const failure = await forkAutomationAccountRefusal(automation, trigger)
  return failure?.errorCode === AUTOMATION_HELD_CODE && failure.error === held.run.error
    ? failure
    : null
}

/**
 * Hook (automation-trigger-runs.ts retryScheduledStart, upstream v1.4.324): a slot whose agent failed
 * to start waits, recording nothing, while its row is held or its account is signed out; several
 * tries of one slot must not count as several signed-out runs. A new hold is the dispatch's to record.
 */
export async function forkAutomationRetryWaits(automation: Automation): Promise<boolean> {
  if (await forkAutomationHeldSlot(automation, 'scheduled')) {
    return true
  }
  const refusal = await forkAutomationAccountRefusal(automation, 'scheduled')
  return refusal?.errorCode === AUTOMATION_SIGNED_OUT_CODE
}

/** After a run was recorded held or signed out: arm its one fire, or count it toward the switch-off. */
export function forkAutomationAccountRecorded(automation: Automation, run: AutomationRun): void {
  if (!ports) {
    return
  }
  if (run.errorCode === AUTOMATION_HELD_CODE) {
    const resetsAt = Number(run.errorParams?.resetsAt)
    if (Number.isFinite(resetsAt)) {
      armHeldRun(automation.id, resetsAt)
    }
    return
  }
  if (run.errorCode === AUTOMATION_SIGNED_OUT_CODE) {
    forkAutomationSignedOutCheck(automation.id)
  }
}

/** Hook (automation-service.ts markDispatchResult): a run that settled signed out is counted. */
export function forkAutomationRunSettled(run: AutomationRun): void {
  if (run.errorCode === AUTOMATION_SIGNED_OUT_CODE) {
    forkAutomationSignedOutCheck(run.automationId)
  }
}

/** Switches the automation off once its signed-out runs in a row reach the limit; tells its owner once. */
export function forkAutomationSignedOutCheck(automationId: string): void {
  const current = ports?.listAutomations().find((entry) => entry.id === automationId)
  if (!ports || !current?.enabled) {
    return
  }
  const runs = ports.listRuns(automationId)
  if (automationTrailingSignedOutRuns(runs) < AUTOMATION_SIGNED_OUT_SWITCH_OFF_AFTER) {
    return
  }
  const latest = [...runs].sort((a, b) => b.createdAt - a.createdAt)[0]
  const account = String(latest?.errorParams?.account ?? 'its account')
  try {
    ports.switchOff(automationId)
  } catch (error) {
    console.warn('[fork automation limit hold] could not switch off', automationId, error)
    return
  }
  console.info(
    `[fork automation limit hold] ${automationId} switched off after ${AUTOMATION_SIGNED_OUT_SWITCH_OFF_AFTER} signed-out runs`
  )
  try {
    ports.tellOwner(current, automationSignedOutSwitchOffNotice(current.name, account))
  } catch (error) {
    console.warn('[fork automation limit hold] could not tell the owner', automationId, error)
  }
}

/** One timer per automation: a later hold replaces an earlier one. */
function armHeldRun(automationId: string, resetsAt: number): void {
  const existing = timers.get(automationId)
  if (existing?.at === resetsAt) {
    return
  }
  if (existing) {
    clearTimeout(existing.timer)
  }
  const delay = Math.max(0, resetsAt + AUTOMATION_HELD_FIRE_MARGIN_MS - nowOf())
  // setTimeout caps at about 24.8 days; a longer wait re-arms when it wakes.
  const timer = setTimeout(
    () => void fireHeldRun(automationId, resetsAt),
    Math.min(delay, 2 ** 31 - 1)
  )
  timer.unref?.()
  timers.set(automationId, { at: resetsAt, timer })
}

/** Fires once, only while the held row is still the automation's latest run (nothing ran since). */
export async function fireHeldRun(automationId: string, resetsAt: number): Promise<void> {
  if (timers.get(automationId)?.at === resetsAt) {
    timers.delete(automationId)
  }
  if (!ports) {
    return
  }
  if (nowOf() < resetsAt + AUTOMATION_HELD_FIRE_MARGIN_MS) {
    armHeldRun(automationId, resetsAt)
    return
  }
  const automation = ports.listAutomations().find((entry) => entry.id === automationId)
  const held = automationHeldRun(ports.listRuns(automationId))
  if (!automation?.enabled || !held || held.resetsAt !== resetsAt) {
    return
  }
  // Pause all keeps the held run held: asked again each minute, fired once it is lifted.
  if (forkPauseAllRefusal()) {
    const timer = setTimeout(() => void fireHeldRun(automationId, resetsAt), PAUSED_RETRY_MS)
    timer.unref?.()
    timers.set(automationId, { at: resetsAt, timer })
    return
  }
  try {
    await ports.fire(automationId, held.run.event)
  } catch (error) {
    console.warn('[fork automation limit hold] the held run did not fire', automationId, error)
  }
}

export function forkAutomationHeldTimersForTest(): ReadonlyMap<string, { at: number }> {
  return timers
}
