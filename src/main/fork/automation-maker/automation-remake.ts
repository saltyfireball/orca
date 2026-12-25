// BAD-2114 (FORK.md "A person's off switch holds"): an agent that removes its own automation while a
// person's off holds, then makes it again, would undo the off with no question. The removal is
// remembered, and the same maker's create of the same work waits for a person. So does a copy made
// beside the one still off. A person's own removal, or their yes to the new one, clears the record.
import type {
  Automation,
  AutomationCreateInput
} from '../../../shared/automations/automation-definition'
import { canonicalAutomationSchedule } from '../../../shared/automations/scheduling/automation-schedule-canonical-form'
import {
  automationMakerOf,
  AutomationMakerSchema,
  type AutomationMaker
} from '../../../shared/fork/automation-maker'
import { isObjectValue } from '../../../shared/fork/unknown-field'
import { stableJson } from '../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import { KeptRecords } from '../kept-records/kept-records'
import { isPersonSwitchOff } from './automation-maker-scope'

export const REMOVED_WHILE_OFF_FILE_NAME = 'fork-removed-switched-off-automations.json'
export const REMOVED_WHILE_OFF_KEEP_MS = 90 * 24 * 60 * 60 * 1000
const MAX_REMOVED_WHILE_OFF = 200
// Long enough to tell two prompts apart; it bounds the file.
const PROMPT_KEPT = 8_000
/** Shared words, as a share of both prompts' words, from which two prompts read as one task. */
const NEAR_EQUAL = 0.8

type AgentMaker = Extract<AutomationMaker, { kind: 'agent' }>
type Trigger = Pick<Automation, 'on' | 'rrule'> & { once?: unknown }
type RemovedWhileOff = {
  id: string
  name: string
  prompt: string
  trigger: string
  maker: AutomationMaker
  offBy: AutomationMaker
  at: number
}
/** The automation a create would make again. */
export type AutomationRemakeOf = Pick<RemovedWhileOff, 'id' | 'name' | 'offBy'>

function isRemovedWhileOff(value: unknown): value is RemovedWhileOff {
  if (!isObjectValue(value)) {
    return false
  }
  return (
    typeof value.at === 'number' &&
    [value.id, value.name, value.prompt, value.trigger].every(
      (field) => typeof field === 'string'
    ) &&
    AutomationMakerSchema.safeParse(value.maker).success &&
    AutomationMakerSchema.safeParse(value.offBy).success
  )
}

export const removedWhileOff = new KeptRecords<RemovedWhileOff>({
  fileName: REMOVED_WHILE_OFF_FILE_NAME,
  keepMs: REMOVED_WHILE_OFF_KEEP_MS,
  max: MAX_REMOVED_WHILE_OFF,
  valid: isRemovedWhileOff
})

/** The calling agent's own: its bot made it, or (no bot) its own chat did. */
export function ownAutomation(caller: AgentMaker, made: AutomationMaker): boolean {
  if (made.kind !== 'agent') {
    return false
  }
  if (caller.botId) {
    return made.botId === caller.botId
  }
  return !made.botId && made.session !== undefined && made.session === caller.session
}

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

type Work = Pick<RemovedWhileOff, 'prompt' | 'trigger'>

function workOf(automation: Trigger & { prompt: string }): Work {
  return { prompt: promptOf(automation.prompt), trigger: triggerOf(automation) }
}

function sameWork(a: Work, b: Work): boolean {
  return (
    (a.prompt !== '' && a.prompt === b.prompt) ||
    (a.trigger === b.trigger && nearEqualPrompts(a.prompt, b.prompt))
  )
}

function whileOff(automation: Automation): RemovedWhileOff | null {
  const offBy = automation.forkSwitchedOffBy
  return !automation.enabled && isPersonSwitchOff(offBy)
    ? {
        id: automation.id,
        name: automation.name.slice(0, 200),
        ...workOf(automation),
        maker: automationMakerOf(automation),
        offBy,
        at: Date.now()
      }
    : null
}

/** The automation a person switched off that this agent's create would make again, or null. An agent
 *  the host cannot name (it cleared its environment) may be the maker, so it is asked about too. */
export async function forkAutomationRemakeOf(
  caller: AgentMaker,
  input: Pick<AutomationCreateInput, 'prompt' | 'on' | 'rrule' | 'once'>,
  listed: () => readonly Automation[]
): Promise<AutomationRemakeOf | null> {
  const work = workOf(input)
  const unnamed = !caller.botId && !caller.session
  // The list is read after the records: a removal under way is in one or the other.
  const removed = await removedWhileOff.list()
  const off = listed().flatMap((automation) => whileOff(automation) ?? [])
  return (
    [...off, ...removed].find(
      (entry) =>
        entry.maker.kind === 'agent' &&
        (unnamed || ownAutomation(caller, entry.maker)) &&
        sameWork(entry, work)
    ) ?? null
  )
}

/** A person allowed the new one: the removed one no longer holds anything. */
export function forkForgetRemovedWhileOff(id: string): Promise<void> {
  return removedWhileOff.update((records) => records.filter((entry) => entry.id !== id))
}

/** Runs a removal. An agent's of its own automation, off by a person, is remembered from before it is
 *  gone (and forgotten again when it stays); a person's clears what was remembered of the same work. */
export async function forkRemoveAutomationAs<T>(
  by: 'its-agent' | 'person',
  read: () => Automation | null,
  run: () => T
): Promise<Awaited<T>> {
  const automation = read()
  const off = by === 'its-agent' && automation ? whileOff(automation) : null
  if (off) {
    await removedWhileOff.update((records) => [
      ...records.filter((entry) => entry.id !== off.id),
      off
    ])
  }
  try {
    return await run()
  } finally {
    const gone = automation !== null && read() === null
    if (off && !gone) {
      await forkForgetRemovedWhileOff(off.id)
    } else if (by === 'person' && automation && gone) {
      const work = workOf(automation)
      const maker = automationMakerOf(automation)
      await removedWhileOff.update((records) =>
        records.filter(
          (entry) =>
            !(maker.kind === 'agent' && ownAutomation(maker, entry.maker) && sameWork(entry, work))
        )
      )
    }
  }
}
