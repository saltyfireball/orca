// Automation makers (BAD-1129, BAD-1131, FORK.md): the maker an `automation.create`,
// `automation.update` or webhook edit call was proven to be, handed from the RPC handler to the
// store's write so it lands on the record.
import { AsyncLocalStorage } from 'node:async_hooks'
import type {
  Automation,
  AutomationUpdateInput,
  ForkAutomationWork
} from '../../../shared/automations/automation-definition'
import { automationCanonicalLaunchSetup } from '../../../shared/automations/launch/automation-canonical-launch-setup'
import type { AutomationMaker } from '../../../shared/fork/automation-maker'
import {
  automationVoiceOf,
  isPersonAutomationMaker
} from '../../../shared/fork/automation-setup-pin'
import { stableJson } from '../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import { automationWorkOf } from './automation-work'

/** `keepMaker`: a person allowed this agent's change of another maker's automation (BAD-1592). */
type MakerScope = { maker: AutomationMaker; keepMaker?: true }

const scope = new AsyncLocalStorage<MakerScope>()

export function runAsForkAutomationMaker<T>(maker: AutomationMaker, run: () => T): T {
  return scope.run({ maker }, run)
}

/** BAD-1592: an edit a person allowed keeps the automation's maker and records `editor` beside it,
 *  so one allowed edit never makes the editor the owner of every later change. */
export function runAsForkAutomationEditor<T>(editor: AutomationMaker, run: () => T): T {
  return scope.run({ maker: editor, keepMaker: true }, run)
}

const ORCA: AutomationMaker = { kind: 'orca' }
const UNKNOWN: AutomationMaker = { kind: 'unknown' }

/** Orca's own create (a shared bot's schedule, the Composio events automation), even inside a call. */
export function runAsOrcaAutomationMaker<T>(run: () => T): T {
  return scope.run({ maker: ORCA }, run)
}

/** Spread into a new automation: who the create call came from; one no call or Orca vouches for is unknown. */
export function forkAutomationCreateMaker(): { forkMaker: AutomationMaker } {
  return { forkMaker: scope.getStore()?.maker ?? UNKNOWN }
}

/** What a run does, when and where: an edit of any of it makes its editor the maker. A rename,
 *  the missed-run grace and host-derived fields do not, nor (BAD-2072) switching it on or off. */
const BEHAVIOUR: readonly (keyof Automation)[] = [
  'prompt',
  'bot',
  'on',
  'once',
  'rrule',
  'dtstart',
  'timezone',
  'agentId',
  'precheck',
  'projectId',
  'workspaceMode',
  'workspaceId',
  'baseBranch',
  'setupDecision',
  'setupTrustHash',
  'reuseSession',
  'forkBusyChat'
]

function behaviour(automation: Automation): string {
  const fields = Object.fromEntries(BEHAVIOUR.map((key) => [key, automation[key] ?? null]))
  // Extra arguments and launch preferences live in the launch setup, however the edit sent them.
  return stableJson({ ...fields, launchSetup: automationCanonicalLaunchSetup(automation) })
}

/** BAD-2103: a switch-off that means off for agents: anyone's but an agent's own, a plugin's or
 *  Orca's. A teammate is a person (BAD-2323), the owner's deputy acts for the owner, and a plain
 *  shell (`service`) reads as a person. */
export function isPersonSwitchOff(by: AutomationMaker | undefined): by is AutomationMaker {
  return (
    by !== undefined &&
    (isPersonAutomationMaker(by) ||
      by.kind === 'service' ||
      by.kind === 'teammate' ||
      (by.kind === 'agent' && by.deputy !== undefined))
  )
}

/** BAD-2103: who switched it off, kept beside the maker, which a switch does not change. An off by a
 *  person replaces an agent's; an agent's never replaces a person's. */
function switchedOffBy(
  current: Automation,
  merged: Automation,
  updates: Pick<AutomationUpdateInput, 'enabled'>
): AutomationMaker | undefined {
  const stamp = scope.getStore()
  if (merged.enabled) {
    // The change right asked before this write; a person may have switched it off since.
    if (
      !current.enabled &&
      stamp?.maker.kind === 'agent' &&
      !stamp.maker.deputy &&
      !stamp.keepMaker &&
      isPersonSwitchOff(current.forkSwitchedOffBy)
    ) {
      throw new Error('A person switched this automation off, so an agent cannot switch it on.')
    }
    return undefined
  }
  const by = stamp?.maker ?? ORCA
  if (current.enabled) {
    return by
  }
  return updates.enabled === false && isPersonSwitchOff(by) ? by : current.forkSwitchedOffBy
}

/** BAD-2114: what it did when a person's off began; an edit while it stays off keeps that. */
function workWhenOff(current: Automation, merged: Automation): ForkAutomationWork {
  const stillOff = !current.enabled && isPersonSwitchOff(current.forkSwitchedOffBy)
  // One switched off before this was saved is known only as it was before this edit.
  return stillOff
    ? (current.forkSwitchedOffWork ?? automationWorkOf(current))
    : automationWorkOf(merged)
}

/** The record an edit writes: who switched it off, then who made it. */
export function forkStampAutomationMaker(
  current: Automation,
  merged: Automation,
  updates: Pick<AutomationUpdateInput, 'setupTrustHash' | 'enabled'>
): Automation {
  const by = switchedOffBy(current, merged, updates)
  const { forkSwitchedOffBy: _off, forkSwitchedOffWork: _work, ...rest } = merged
  const off = by && {
    ...rest,
    forkSwitchedOffBy: by,
    ...(isPersonSwitchOff(by) ? { forkSwitchedOffWork: workWhenOff(current, merged) } : {})
  }
  return stampMaker(current, off ?? rest, updates)
}

/** The merged record with its editor as the maker when the edit changed how it behaves; an edit
 *  outside a call (Orca's own upkeep) keeps the maker. An edit a person allowed for an agent keeps
 *  the maker and records the agent as `forkEditedBy`, whose words the runs then carry (BAD-1592).
 *  BAD-2072: a person who takes over someone else's automation keeps its setup hash only when this
 *  write carries one, which the window and the phone send only for setup they showed or the host
 *  approved; that approval alone, even of the same hash, makes the person the maker. */
function stampMaker(
  current: Automation,
  merged: Automation,
  updates: Pick<AutomationUpdateInput, 'setupTrustHash'>
): Automation {
  const stamp = scope.getStore()
  if (!stamp) {
    return merged
  }
  const takesOver =
    !stamp.keepMaker &&
    isPersonAutomationMaker(stamp.maker) &&
    !isPersonAutomationMaker(automationVoiceOf(current))
  const approves = takesOver && Boolean(updates.setupTrustHash && merged.setupTrustHash)
  if (!approves && behaviour(merged) === behaviour(current)) {
    return merged
  }
  if (stamp.keepMaker) {
    return { ...merged, forkEditedBy: stamp.maker }
  }
  const { forkEditedBy: _editor, ...rest } = merged
  if (takesOver && !approves) {
    delete rest.setupTrustHash
  }
  return { ...rest, forkMaker: stamp.maker }
}

export { automationVoiceOf }
