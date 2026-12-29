// BAD-679 (FORK.md "Spend caps for every agent"): the caps set per automation (`orca guards
// automation-cap`), in `fork-automation-caps.json` in the data folder (mode 0600). An automation
// with none follows the settings' defaults. BAD-1476: the file is kept with a latch
// (`guarded-state-file.ts`), so a moved, deleted or damaged file restores the last saved caps.
import { join } from 'node:path'
import {
  AGENT_GUARD_MAX_CAP_USD,
  AGENT_GUARD_MAX_MESSAGES_PER_HOUR,
  AGENT_GUARD_MAX_RUN_MINUTES
} from '../../../shared/fork/agent-guards'
import {
  AUTOMATION_CAPS_FILE,
  AUTOMATION_CAPS_LATCH_FILE
} from '../../../shared/fork/agent-guards-files'
import type { AutomationCapOverride } from './automation-caps'
import { GuardedStateFile, type GuardedStateNotice } from './guarded-state-file'

export { AUTOMATION_CAPS_FILE }
const MAX_AUTOMATIONS = 2000
const MAX_ID = 200
const KEYS = ['runUsd', 'dayUsd', 'weekUsd'] as const

export type AutomationCapOverrides = Map<string, AutomationCapOverride>

export function automationCapsPath(stateDirectory: string): string {
  return join(stateDirectory, AUTOMATION_CAPS_FILE)
}

function readOverride(value: unknown): AutomationCapOverride | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const raw = value as Record<string, unknown>
  const override: AutomationCapOverride = {}
  for (const key of KEYS) {
    const usd = raw[key]
    // 0 is a real value here: this automation has no cap of that kind.
    if (
      typeof usd === 'number' &&
      Number.isFinite(usd) &&
      usd >= 0 &&
      usd <= AGENT_GUARD_MAX_CAP_USD
    ) {
      override[key] = Math.round(usd * 100) / 100
    }
  }
  const minutes = raw.runMinutes
  if (
    typeof minutes === 'number' &&
    Number.isInteger(minutes) &&
    minutes > 0 &&
    minutes <= AGENT_GUARD_MAX_RUN_MINUTES
  ) {
    override.runMinutes = minutes
  }
  const messages = raw.messagesPerHour
  if (
    typeof messages === 'number' &&
    Number.isInteger(messages) &&
    messages >= 0 &&
    messages <= AGENT_GUARD_MAX_MESSAGES_PER_HOUR
  ) {
    override.messagesPerHour = messages
  }
  return Object.keys(override).length > 0 ? override : null
}

export function parseAutomationCapOverrides(text: string): AutomationCapOverrides {
  const overrides: AutomationCapOverrides = new Map()
  const parsed: unknown = JSON.parse(text)
  const automations =
    typeof parsed === 'object' && parsed !== null && 'automations' in parsed
      ? parsed.automations
      : null
  if (typeof automations !== 'object' || automations === null || Array.isArray(automations)) {
    return overrides
  }
  for (const [id, value] of Object.entries(automations)) {
    const override = readOverride(value)
    if (override && id && id.length <= MAX_ID && overrides.size < MAX_AUTOMATIONS) {
      overrides.set(id, override)
    }
  }
  return overrides
}

export function serializeAutomationCapOverrides(overrides: AutomationCapOverrides): string {
  return `${JSON.stringify({ version: 1, automations: Object.fromEntries(overrides) }, null, 2)}\n`
}

/** The caps file in a data folder, with its latch beside it. */
export function automationCapsFile(
  stateDirectory: string,
  notice: (notice: GuardedStateNotice) => void
): GuardedStateFile<AutomationCapOverrides> {
  return new GuardedStateFile({
    path: automationCapsPath(stateDirectory),
    latchPath: join(stateDirectory, AUTOMATION_CAPS_LATCH_FILE),
    parse: parseAutomationCapOverrides,
    empty: () => new Map(),
    notice
  })
}

/** Applies a change: a number sets that cap (0 is none), null follows the default again. */
export function applyAutomationCapChange(
  overrides: AutomationCapOverrides,
  id: string,
  change: {
    runUsd?: number | null
    dayUsd?: number | null
    weekUsd?: number | null
    runMinutes?: number | null
    messagesPerHour?: number | null
  }
): AutomationCapOverride | undefined {
  const next: AutomationCapOverride = { ...overrides.get(id) }
  for (const key of KEYS) {
    const value = change[key]
    if (value === null) {
      delete next[key]
    } else if (value !== undefined) {
      next[key] = Math.round(value * 100) / 100
    }
  }
  if (change.runMinutes) {
    next.runMinutes = change.runMinutes
  } else if (change.runMinutes !== undefined) {
    delete next.runMinutes
  }
  if (change.messagesPerHour === null) {
    delete next.messagesPerHour
  } else if (change.messagesPerHour !== undefined) {
    next.messagesPerHour = change.messagesPerHour
  }
  if (Object.keys(next).length === 0) {
    overrides.delete(id)
    return undefined
  }
  overrides.set(id, next)
  return next
}
