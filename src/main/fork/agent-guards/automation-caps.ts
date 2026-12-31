// BAD-679 (FORK.md "Spend caps for every agent"): spend caps of automations, per run, per local
// day and per 7 days. The run cap pauses the run's agent through the agent guards; the day and week
// caps skip further runs until the window moves on or the cap is raised, and pause a run in
// progress. Spend is what the usage ledger holds for each run's chat or terminal, else the cost the
// run recorded when it finished. Pure: the clock, the day key and the prices are passed in.
import type { AgentGuardSettings } from '../../../shared/fork/agent-guards'
import { localDayKey, totalTokens, type UsageChatRecord } from '../usage-ledger/usage-ledger-model'
import type { UsagePricer } from '../usage-ledger/usage-report'

export type AutomationCaps = {
  runUsd: number
  dayUsd: number
  weekUsd: number
  /** BAD-2219: minutes one run may take; absent is no limit. */
  runMinutes?: number
}

/** One automation's own caps, over the defaults; a key left out follows the default, 0 is off. */
export type AutomationCapOverride = Partial<AutomationCaps> & {
  /** BAD-2206: runs its rules on group messages may start in an hour. */
  messagesPerHour?: number
}

/** The part of a run the caps read. */
export type AutomationCapRun = {
  createdAt: number
  dispatchedAt: number | null
  chatSessionId: string | null
  terminalPaneKey?: string | null
  usage: {
    status: string
    estimatedCostUsd: number | null
    hasUnpricedModels?: boolean
    unavailableReason?: string | null
  } | null
}

/** Spend by local day, and the days on which some of it has no price (BAD-2135). */
export type AutomationSpend = { byDay: Map<string, number>; partialDays: Set<string> }

const DAY_MS = 86_400_000
/** Why a finished run's cost can never be known, so a cap does not see it (BAD-2135). */
const NEVER_COUNTED = new Set<unknown>(['provider_unsupported', 'remote_usage_unavailable'])
export const AUTOMATION_CAP_WEEK_DAYS = 7

export function effectiveAutomationCaps(
  settings: Pick<
    AgentGuardSettings,
    'automationRunCapUsd' | 'automationDayCapUsd' | 'automationWeekCapUsd'
  >,
  override: AutomationCapOverride | undefined
): AutomationCaps {
  return {
    runUsd: override?.runUsd ?? settings.automationRunCapUsd,
    dayUsd: override?.dayUsd ?? settings.automationDayCapUsd,
    weekUsd: override?.weekUsd ?? settings.automationWeekCapUsd,
    ...(override?.runMinutes ? { runMinutes: override.runMinutes } : {})
  }
}

export function anyAutomationCap(caps: AutomationCaps): boolean {
  return caps.runUsd > 0 || caps.dayUsd > 0 || caps.weekUsd > 0 || (caps.runMinutes ?? 0) > 0
}

/** A chat's estimated USD by local day, priced like the usage report. */
export function chatCostByDay(
  chat: Pick<UsageChatRecord, 'days'>,
  pricer: UsagePricer
): AutomationSpend {
  const byDay = new Map<string, number>()
  const partialDays = new Set<string>()
  for (const [day, models] of Object.entries(chat.days)) {
    let total = 0
    for (const [model, cell] of Object.entries(models)) {
      const cost = pricer(model, cell.tokens)
      total += cost ?? 0
      if (cost === null && totalTokens(cell.tokens) > 0) {
        partialDays.add(day)
      }
    }
    byDay.set(day, total)
  }
  return { byDay, partialDays }
}

/**
 * What an automation's runs spent, by local day. A run whose agent the ledger knows counts what the ledger
 * holds, day by day; any other run counts the cost it recorded, on the day it launched.
 */
export function automationSpend(
  runs: readonly AutomationCapRun[],
  chatOf: (agentKey: string) => Pick<UsageChatRecord, 'days' | 'uncounted'> | undefined,
  pricer: UsagePricer,
  dayKey: (ms: number) => string = localDayKey
): AutomationSpend {
  const byDay = new Map<string, number>()
  const partialDays = new Set<string>()
  const add = (day: string, usd: number): void => {
    byDay.set(day, (byDay.get(day) ?? 0) + usd)
  }
  const counted = new Set<string>()
  for (const run of runs) {
    const day = dayKey(run.dispatchedAt ?? run.createdAt)
    const key = run.chatSessionId ?? run.terminalPaneKey
    const chat = key ? chatOf(key) : undefined
    if (key && chat) {
      if (counted.has(key)) {
        // A reused session is one agent: its spend counts once.
        continue
      }
      counted.add(key)
      const cost = chatCostByDay(chat, pricer)
      for (const [spentOn, usd] of cost.byDay) {
        add(spentOn, usd)
      }
      for (const spentOn of cost.partialDays) {
        partialDays.add(spentOn)
      }
      if (chat.uncounted) {
        partialDays.add(day)
      }
    } else if (run.usage?.status === 'known') {
      add(day, Math.max(0, run.usage.estimatedCostUsd ?? 0))
      if (run.usage.hasUnpricedModels || run.usage.estimatedCostUsd === null) {
        partialDays.add(day)
      }
    } else if (NEVER_COUNTED.has(run.usage?.unavailableReason)) {
      partialDays.add(day)
    }
  }
  return { byDay, partialDays }
}

export type AutomationWindows = {
  dayUsd: number
  weekUsd: number
  dayPartial?: boolean
  weekPartial?: boolean
}

/** Spend today (local day) and over the last 7 local days, today included. */
export function automationWindows(
  { byDay, partialDays }: AutomationSpend,
  now: number,
  dayKey: (ms: number) => string = localDayKey
): AutomationWindows {
  let weekUsd = 0
  let weekPartial = false
  for (let back = 0; back < AUTOMATION_CAP_WEEK_DAYS; back += 1) {
    const day = dayKey(now - back * DAY_MS)
    weekUsd += byDay.get(day) ?? 0
    weekPartial ||= partialDays.has(day)
  }
  const today = dayKey(now)
  return {
    dayUsd: byDay.get(today) ?? 0,
    weekUsd,
    ...(partialDays.has(today) ? { dayPartial: true } : {}),
    ...(weekPartial ? { weekPartial } : {})
  }
}

const money = (usd: number): string => `$${usd.toFixed(2)}`

/** BAD-2321: a worker start refused as its Run spent its cap, in the words an automation's skip uses. */
export function runCapRefusal(cap: { capUsd: number; spentUsd: number }): string {
  return `Refused: this Run's agents spent ${money(cap.spentUsd)}, past its spend cap of ${money(cap.capUsd)}. Workers start again when the cap is raised.`
}

/** Why a new run must be skipped, or null when it may go. Fixed wording: no run content in it. */
export function automationCapRefusal(
  caps: AutomationCaps,
  windows: AutomationWindows
): string | null {
  if (caps.dayUsd > 0 && windows.dayUsd >= caps.dayUsd) {
    return `Skipped: this automation's runs spent ${money(windows.dayUsd)} today, past its daily spend cap of ${money(caps.dayUsd)}. Runs resume when the day changes or the cap is raised.`
  }
  if (caps.weekUsd > 0 && windows.weekUsd >= caps.weekUsd) {
    return `Skipped: this automation's runs spent ${money(windows.weekUsd)} over the last 7 days, past its weekly spend cap of ${money(caps.weekUsd)}. Runs resume when older spend ages out or the cap is raised.`
  }
  return null
}
