import { readAgentHookAdmissionPhase } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { preModeChatGetsFullAccess } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { StructuredAgentSessionRuntimeDeps } from '../installation/structured-agent-session-runtime-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  nativeChatShowsPromptSuggestions,
  nativeChatUsesSidecarPromptSuggestions
} from '../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { isForkPauseAllEngaged } from '../../../fork/pause-all/pause-all-state'
import { forkSuggestionAllowed } from '../../../fork/suggestion-spend/suggestion-spend'
import { sharedCodexServersEnabled } from '../../../codex/app-server/shared-servers/codex-shared-server-rollout'

/** Per-agent chat gates read from this host's current settings. */
export function structuredAgentSettingGates(
  getSettings: () => ReturnType<RuntimeStore['getSettings']>,
  options?: {
    onSettingsChanged?: NonNullable<
      StructuredAgentSessionRuntimeDeps['sidecarPromptSuggestions']
    >['onSettingsChanged']
    getAgentEnvResolvers?: NonNullable<
      StructuredAgentSessionRuntimeDeps['sidecarPromptSuggestions']
    >['getAgentEnvResolvers']
  }
): Pick<
  StructuredAgentSessionRuntimeDeps,
  | 'resolveAgentFullAccess'
  | 'nativeChatClaudeArtifactTool'
  | 'nativeChatBackgroundCompaction'
  | 'piExtensionPolicy'
  | 'nativeChatPromptSuggestions'
  | 'sidecarPromptSuggestions'
  | 'sharedCodexServers'
> {
  return {
    resolveAgentFullAccess: (agent) =>
      isTuiAgent(agent) && preModeChatGetsFullAccess(agent, getSettings(), process.platform),
    nativeChatClaudeArtifactTool: () => getSettings().nativeChatClaudeArtifactTool === true,
    nativeChatBackgroundCompaction: () => getSettings().nativeChatBackgroundCompaction === true,
    piExtensionPolicy: () => {
      if (pendingAgentHookBirthProof()) {
        return { managed: false, rosterFallback: true }
      }
      const settings = getSettings()
      const phase = readAgentHookAdmissionPhase(settings)
      return {
        managed: phase !== 'waiting' && isAgentStatusHooksEnabledForAgent(settings, 'pi'),
        rosterFallback: phase !== null
      }
    },
    nativeChatPromptSuggestions: () => nativeChatShowsPromptSuggestions(getSettings()),
    sidecarPromptSuggestions: {
      // Fork (BAD-2102): Pause all starts no second agent to guess the owner's next message.
      // BAD-2109: nor for a chat a guard paused or one at a spend cap.
      isEnabled: (sessionId) =>
        nativeChatUsesSidecarPromptSuggestions(getSettings()) &&
        !isForkPauseAllEngaged() &&
        (sessionId === undefined || forkSuggestionAllowed(sessionId)),
      getSettings: () => getSettings(),
      ...(options?.onSettingsChanged ? { onSettingsChanged: options.onSettingsChanged } : {}),
      ...(options?.getAgentEnvResolvers
        ? { getAgentEnvResolvers: options.getAgentEnvResolvers }
        : {})
    },
    // Offered for this computer's chats only: a remote or WSL server runs plain Node, not Electron.
    sharedCodexServers: () =>
      process.versions.electron !== undefined && sharedCodexServersEnabled(getSettings())
  }
}
