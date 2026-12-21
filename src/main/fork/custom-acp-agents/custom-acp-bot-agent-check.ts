// BAD-2042 (FORK.md "Custom ACP agents"): a bot moving to `custom-acp` is checked against the custom
// agents saved on this host, by name. The host's bot agent choices never list it (it is chat only and
// never detected), so upstream's runnable check would call it not installed.
import { CUSTOM_ACP_AGENT } from '../../../shared/fork/custom-acp-agents/custom-acp-agent-types'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import { forkCustomAcpAgentNamed } from './custom-acp-agents-host'

/** True when `agent` is `custom-acp` and `customAcpAgent` names an agent saved here; false for any
 *  other agent, which upstream's check takes. Refuses a missing, unknown or removed name. */
export function forkCustomAcpBotAgentChecked(
  agent: string,
  customAcpAgent: string | null | undefined
): boolean {
  if (agent !== CUSTOM_ACP_AGENT) {
    return false
  }
  if (!customAcpAgent) {
    throw new InvalidArgumentError(
      'Name the custom agent the bot runs (orca agent custom list), not custom-acp alone.'
    )
  }
  if (!forkCustomAcpAgentNamed(customAcpAgent)) {
    throw new InvalidArgumentError(
      `Custom agent "${customAcpAgent}" is not saved on this host (orca agent custom list).`
    )
  }
  return true
}
