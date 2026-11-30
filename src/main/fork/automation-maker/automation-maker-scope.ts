// Automation makers (BAD-1129, BAD-1131, FORK.md): the maker an `automation.create`,
// `automation.update` or webhook edit call was proven to be, handed from the RPC handler to the
// store's write so it lands on the record.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Automation } from '../../../shared/automations/automation-definition'
import { automationCanonicalLaunchSetup } from '../../../shared/automations/launch/automation-canonical-launch-setup'
import type { AutomationMaker } from '../../../shared/fork/automation-maker'
import { stableJson } from '../../../shared/workspace-layout/persistence/workspace-layout-load-report'

const scope = new AsyncLocalStorage<AutomationMaker>()

export function runAsForkAutomationMaker<T>(maker: AutomationMaker, run: () => T): T {
  return scope.run(maker, run)
}

const ORCA: AutomationMaker = { kind: 'orca' }
const UNKNOWN: AutomationMaker = { kind: 'unknown' }

/** Orca's own create (a shared bot's schedule, the Composio events automation), even inside a call. */
export function runAsOrcaAutomationMaker<T>(run: () => T): T {
  return scope.run(ORCA, run)
}

/** Spread into a new automation: who the create call came from; one no call or Orca vouches for is unknown. */
export function forkAutomationCreateMaker(): { forkMaker: AutomationMaker } {
  return { forkMaker: scope.getStore() ?? UNKNOWN }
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
  'reuseSession'
]

function behaviour(automation: Automation): string {
  const fields = Object.fromEntries(BEHAVIOUR.map((key) => [key, automation[key] ?? null]))
  // Extra arguments and launch preferences live in the launch setup, however the edit sent them.
  return stableJson({ ...fields, launchSetup: automationCanonicalLaunchSetup(automation) })
}

/** The merged record with its editor as the maker when the edit changed how it behaves; an edit
 *  outside a call (Orca's own upkeep) keeps the maker. */
export function forkStampAutomationMaker(current: Automation, merged: Automation): Automation {
  const maker = scope.getStore()
  return maker && behaviour(merged) !== behaviour(current)
    ? { ...merged, forkMaker: maker }
    : merged
}
