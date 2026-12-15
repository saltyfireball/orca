// Automation makers (BAD-1129, BAD-1131, FORK.md): the maker an `automation.create`,
// `automation.update` or webhook edit call was proven to be, handed from the RPC handler to the
// store's write so it lands on the record.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Automation } from '../../../shared/automations/automation-definition'
import { automationCanonicalLaunchSetup } from '../../../shared/automations/launch/automation-canonical-launch-setup'
import { automationMakerOf, type AutomationMaker } from '../../../shared/fork/automation-maker'
import { stableJson } from '../../../shared/workspace-layout/persistence/workspace-layout-load-report'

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
 *  the missed-run grace and host-derived fields do not. */
const BEHAVIOUR: readonly (keyof Automation)[] = [
  'prompt',
  'bot',
  'on',
  'once',
  'rrule',
  'dtstart',
  'timezone',
  'enabled',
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

/** The merged record with its editor as the maker when the edit changed how it behaves; an edit
 *  outside a call (Orca's own upkeep) keeps the maker. An edit a person allowed for an agent keeps
 *  the maker and records the agent as `forkEditedBy`, whose words the runs then carry (BAD-1592). */
export function forkStampAutomationMaker(current: Automation, merged: Automation): Automation {
  const stamp = scope.getStore()
  if (!stamp || behaviour(merged) === behaviour(current)) {
    return merged
  }
  if (stamp.keepMaker) {
    return { ...merged, forkEditedBy: stamp.maker }
  }
  const { forkEditedBy: _editor, ...rest } = merged
  return { ...rest, forkMaker: stamp.maker }
}

/** BAD-1592: whose words a run carries: the agent whose edit a person allowed, else the maker. */
export function automationVoiceOf(
  automation: Pick<Automation, 'forkMaker' | 'forkEditedBy' | 'createdBy'>
): AutomationMaker {
  return automation.forkEditedBy ?? automationMakerOf(automation)
}
