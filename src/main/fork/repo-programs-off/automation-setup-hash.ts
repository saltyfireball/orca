// FORK.md "An automation's saved setup approval is a person's" (BAD-2047): an automation saved with
// setupTrustHash sends it as the approval of every run's new workspace, and forkAgentSetupRequest
// (BAD-2030) leaves a request that carries a hash as it is. automation.create and update take the
// field from any caller, so an agent could save the hash of a branch's orca.yaml setup (sha256 of
// text it can read) and have each run execute it unapproved. A saved hash now counts only when a
// person made the automation; any other run gets the host's own approvals, as a run with no hash.
import type { Automation } from '../../../shared/automations/automation-definition'
import { automationVoiceOf } from '../automation-maker/automation-maker-scope'

type Saved = Pick<Automation, 'setupTrustHash' | 'forkMaker' | 'forkEditedBy' | 'createdBy'>

/** Makers whose saved hash is a person's answer. `legacy` predates maker records (BAD-1129). */
const PERSON_MAKERS: ReadonlySet<string> = new Set(['owner', 'owner-token', 'legacy'])

/** The automation as a run reads it: its saved setup hash only when a person made it. */
export function forkAutomationSetupOfPerson<A extends Saved>(automation: A): A {
  if (!automation.setupTrustHash || PERSON_MAKERS.has(automationVoiceOf(automation).kind)) {
    return automation
  }
  const { setupTrustHash: _notAPersonsApproval, ...rest } = automation
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same record without one optional field.
  return rest as A
}
