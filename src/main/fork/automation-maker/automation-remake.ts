// BAD-2114 (FORK.md "A person's off switch holds"): an agent that removes its own automation while a
// person's off holds, then makes it again, would undo the off with no question. The removal is
// remembered, and the same maker's create of the same work waits for a person. So does a copy made
// beside the one still off, and (BAD-2134) an edit of another of its automations into that work. A
// person's own removal, or their yes to the new one, clears the record.
import type {
  Automation,
  AutomationCreateInput,
  ForkAutomationWork
} from '../../../shared/automations/automation-definition'
import {
  automationMakerOf,
  AutomationMakerSchema,
  type AutomationMaker
} from '../../../shared/fork/automation-maker'
import { isObjectValue, unknownField } from '../../../shared/fork/unknown-field'
import { KeptRecords } from '../kept-records/kept-records'
import { isPersonSwitchOff } from './automation-maker-scope'
import { automationWorkOf, sameAutomationWork } from './automation-work'

export const REMOVED_WHILE_OFF_FILE_NAME = 'fork-removed-switched-off-automations.json'
export const REMOVED_WHILE_OFF_KEEP_MS = 90 * 24 * 60 * 60 * 1000
const MAX_REMOVED_WHILE_OFF = 200

type AgentMaker = Extract<AutomationMaker, { kind: 'agent' }>
type RemovedWhileOff = {
  id: string
  name: string
  prompt: string
  trigger: string
  /** What it did when the person switched it off: its agent may have edited it since. */
  whenOff?: ForkAutomationWork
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
    (value.whenOff === undefined ||
      (typeof unknownField(value.whenOff, 'prompt') === 'string' &&
        typeof unknownField(value.whenOff, 'trigger') === 'string')) &&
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

/** Whether the entry does this work now, or did when it was switched off. */
function didWork(entry: RemovedWhileOff, work: ForkAutomationWork): boolean {
  return (
    sameAutomationWork(entry, work) ||
    (entry.whenOff !== undefined && sameAutomationWork(entry.whenOff, work))
  )
}

function whileOff(automation: Automation): RemovedWhileOff | null {
  const offBy = automation.forkSwitchedOffBy
  return !automation.enabled && isPersonSwitchOff(offBy)
    ? {
        id: automation.id,
        name: automation.name.slice(0, 200),
        ...automationWorkOf(automation),
        ...(automation.forkSwitchedOffWork ? { whenOff: automation.forkSwitchedOffWork } : {}),
        maker: automationMakerOf(automation),
        offBy,
        at: Date.now()
      }
    : null
}

type WorkInput = Pick<AutomationCreateInput, 'prompt' | 'on' | 'rrule' | 'once'>

/** BAD-2134: what the edited automation would do, or null when its prompt and trigger stay. */
export function forkEditedWork(
  current: Automation,
  { prompt, on, rrule, once }: Partial<WorkInput>
): WorkInput | null {
  const edited = {
    prompt: prompt ?? current.prompt,
    on: on ?? current.on,
    rrule: rrule ?? current.rrule,
    once: once ?? current.once
  }
  const [was, will] = [automationWorkOf(current), automationWorkOf(edited)]
  return was.prompt === will.prompt && was.trigger === will.trigger ? null : edited
}

/** The automation a person switched off that this agent's create, or its edit of `editedId`, would
 *  make again, or null. An agent the host cannot name (it cleared its environment) may be the maker,
 *  so it is asked about too. */
export async function forkAutomationRemakeOf(
  caller: AgentMaker,
  input: WorkInput,
  listed: () => readonly Automation[],
  editedId?: string
): Promise<AutomationRemakeOf | null> {
  const work = automationWorkOf(input)
  const unnamed = !caller.botId && !caller.session
  // The list is read after the records: a removal under way is in one or the other.
  const removed = await removedWhileOff.list()
  const off = listed().flatMap((automation) => whileOff(automation) ?? [])
  return (
    [...off, ...removed].find(
      (entry) =>
        entry.id !== editedId &&
        entry.maker.kind === 'agent' &&
        (unnamed || ownAutomation(caller, entry.maker)) &&
        didWork(entry, work)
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
      const work = automationWorkOf(automation)
      const maker = automationMakerOf(automation)
      await removedWhileOff.update((records) =>
        records.filter(
          (entry) =>
            !(maker.kind === 'agent' && ownAutomation(maker, entry.maker) && didWork(entry, work))
        )
      )
    }
  }
}
