import { customAcpAgentPermissionModes } from '#shared/acp/custom-acp-agents'
import {
  structuredAgentPermissionModes,
  type AgentChatPermissionModeSupport
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { readRegisteredAgentPermissionModes } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useAppStore } from '@/store'

// Fork: BotAgentLaunchPicker, at its line limit, takes its Model and Effort fields through this import.
export { ForkModelEffort } from '@/fork/automation-model-effort/ForkBotModelEffort'

/** Permission modes a bot agent offers, covering built-ins and registered custom ACP agents. */
export function botAgentPermissionSupport(
  agent: string,
  executionHostId?: string
): AgentChatPermissionModeSupport | null {
  const hostDeclared = readRegisteredAgentPermissionModes(agent, executionHostId)
  const allowLocalFallback = !executionHostId || executionHostId === LOCAL_EXECUTION_HOST_ID
  const custom = allowLocalFallback
    ? useAppStore.getState().settings?.customAcpAgents?.find((entry) => entry.id === agent)
    : undefined
  const declared = hostDeclared ?? (custom ? customAcpAgentPermissionModes(custom) : undefined)
  return structuredAgentPermissionModes(agent, declared)
}
