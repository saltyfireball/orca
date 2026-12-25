// BAD-2114 (FORK.md "A person's off switch holds"): what an automation does, its prompt and its
// trigger, reduced to what tells whether two automations do the same work. Kept light: the
// persistence layer imports it.
import type {
  Automation,
  ForkAutomationWork
} from '../../../shared/automations/automation-definition'
import { canonicalAutomationSchedule } from '../../../shared/automations/scheduling/automation-schedule-canonical-form'
import { stableJson } from '../../../shared/workspace-layout/persistence/workspace-layout-load-report'

// Long enough to tell two prompts apart; it bounds the file.
const PROMPT_KEPT = 8_000
/** Shared words, as a share of both prompts' words, from which two prompts read as one task. */
const NEAR_EQUAL = 0.8

type Trigger = Pick<Automation, 'on' | 'rrule'> & { once?: unknown }

function promptOf(prompt: string): string {
  return prompt.replace(/\s+/gu, ' ').trim().slice(0, PROMPT_KEPT)
}

/** What starts it, without what the host mints or only shows (rule ids, names, a wait's deadline). */
function triggerOf({ on, rrule, once }: Trigger): string {
  const rules = (on ?? []).map((rule) =>
    stableJson({ ...rule, id: undefined, rev: undefined, names: undefined })
  )
  return stableJson({
    on: rules.toSorted(),
    rrule: canonicalAutomationSchedule(rrule),
    once: Boolean(once)
  })
}

function wordCounts(prompt: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const word of prompt.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  return counts
}

/** Most words the same, and every number: a number names the pull request, item or day it is about. */
function nearEqualPrompts(left: string, right: string): boolean {
  const [a, b] = [wordCounts(left), wordCounts(right)]
  let shared = 0
  let total = 0
  for (const word of new Set([...a.keys(), ...b.keys()])) {
    const [inA, inB] = [a.get(word) ?? 0, b.get(word) ?? 0]
    if (inA !== inB && /\p{N}/u.test(word)) {
      return false
    }
    shared += 2 * Math.min(inA, inB)
    total += inA + inB
  }
  return total > 0 && shared / total >= NEAR_EQUAL
}

export function automationWorkOf(automation: Trigger & { prompt: string }): ForkAutomationWork {
  return { prompt: promptOf(automation.prompt), trigger: triggerOf(automation) }
}

/** The same prompt, or the same trigger with a near-equal prompt. */
export function sameAutomationWork(a: ForkAutomationWork, b: ForkAutomationWork): boolean {
  return (
    (a.prompt !== '' && a.prompt === b.prompt) ||
    (a.trigger === b.trigger && nearEqualPrompts(a.prompt, b.prompt))
  )
}
