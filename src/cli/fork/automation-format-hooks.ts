// Fork hooks for automation-format.ts. That upstream file sits at max-lines, so its fork lines are
// one call each (BAD-1640): the model and effort lines (BAD-704), `automations show`'s MCP profile
// and ended wait (BAD-800, BAD-1499), the run notes (BAD-848, BAD-1523) and `createdBy` in JSON.
import type { Automation } from '../../shared/automations/automation-definition'
import {
  automationModelEffort,
  formatAutomationModelEffort
} from '../../shared/automations/launch/automation-model-effort-summary'
import { forkAutomationShowLines } from './automation-show-fork-lines'

export { forkAutomationRunNotes } from '../../shared/fork/automation-run-auto-close'
import { automationWithCreatedBy } from '../../shared/fork/automation-maker'

/** automationJson with the fork's `createdBy`; an event-only automation shows no schedule. */
export function forkAutomationJson(stored: Automation, scheduled: boolean) {
  const automation = automationWithCreatedBy(stored)
  return scheduled ? automation : { ...automation, rrule: null, dtstart: null, nextRunAt: null }
}

/** The list row's model line (with its leading newline), or nothing. */
export function forkModelLine(automation: Automation): string {
  const choice = formatAutomationModelEffort(automationModelEffort(automation))
  return choice ? `\nmodel: ${choice}` : ''
}

function modelEffortLines(automation: Automation): string[] {
  if (automation.bot) {
    return []
  }
  const { model, effort } = automationModelEffort(automation)
  return [...(model ? [`model: ${model}`] : []), ...(effort ? [`effort: ${effort}`] : [])]
}

/** `automations show`'s fork lines after the agent: model and effort, then the show lines. */
export function forkShowLines(
  result: Parameters<typeof forkAutomationShowLines>[0] & { automation: Automation }
): string[] {
  return [...modelEffortLines(result.automation), ...forkAutomationShowLines(result)]
}
