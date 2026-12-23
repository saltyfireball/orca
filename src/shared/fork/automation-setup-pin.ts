// FORK.md "An automation's saved setup approval is a person's" (BAD-2047, BAD-2072): whose words an
// automation carries, and whether the orca.yaml setup hash saved on it is a person's approval. The
// host reads it for a run and an edit, the window for what it offers to review.
import type { Automation } from '../automations/automation-definition'
import { automationMakerOf, type AutomationMaker } from './automation-maker'

type Made = Pick<Automation, 'forkMaker' | 'forkEditedBy' | 'createdBy'>

/** BAD-1592: whose words a run carries: the agent whose edit a person allowed, else the maker. */
export function automationVoiceOf(automation: Made): AutomationMaker {
  return automation.forkEditedBy ?? automationMakerOf(automation)
}

/** Makers whose saved hash is a person's answer. `legacy` predates maker records (BAD-1129). */
const PERSON_MAKERS: ReadonlySet<string> = new Set(['owner', 'owner-token', 'legacy'])

export function isPersonAutomationMaker(maker: AutomationMaker): boolean {
  return PERSON_MAKERS.has(maker.kind)
}

/** The saved setup hash when a person saved it; undefined for none, or one anyone else saved. */
export function personAutomationSetupPin(
  automation: (Made & Pick<Automation, 'setupTrustHash'>) | null | undefined
): string | undefined {
  return automation && isPersonAutomationMaker(automationVoiceOf(automation))
    ? automation.setupTrustHash
    : undefined
}
