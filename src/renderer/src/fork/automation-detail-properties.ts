// Fork rows of an automation's detail properties, in one spread: AutomationDetail.tsx sits at
// max-lines (BAD-1640). Model and effort, the MCP profile, then who made it for the owner (deputy).
import type { Translate } from '@/i18n/use-translate'
import { automationModelEffortProperties } from './automation-model-effort/automation-model-effort-label'
import { automationMcpProfileProperties } from './agent-profiles/automation-mcp-profile-row'
import { automationDeputyProperties } from './deputy/automation-deputy-row'

export function forkAutomationDetailProperties(
  automation: Parameters<typeof automationModelEffortProperties>[0] &
    Parameters<typeof automationMcpProfileProperties>[0] &
    Parameters<typeof automationDeputyProperties>[0],
  t: Translate
): { key: string; label: string; value: string; title?: string }[] {
  return [
    ...automationModelEffortProperties(automation, t),
    ...automationMcpProfileProperties(automation, t),
    ...automationDeputyProperties(automation, t)
  ]
}

// AutomationDetail.tsx takes upstream's run error copy through this module's one import line.
export { automationRunErrorText } from '@/components/automations/runs/automation-run-error-copy'

/** Upstream's execution rows with the fork's rows right after the Agent row (v1.4.310 merge). */
export function forkDetailRows<P extends { key: string }>(
  automation: Parameters<typeof forkAutomationDetailProperties>[0],
  t: Translate,
  rows: P[]
): (P | ReturnType<typeof forkAutomationDetailProperties>[number])[] {
  const at = rows.findIndex((row) => row.key === 'agent') + 1
  return [...rows.slice(0, at), ...forkAutomationDetailProperties(automation, t), ...rows.slice(at)]
}
