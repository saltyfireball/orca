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
