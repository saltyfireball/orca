// The lower of two permission modes (BAD-2175, BAD-2195): what one chat hands on or starts never
// runs in a wider mode than that chat, whatever the other agent's default in Settings is.
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../agent-launch/permissions/agent-chat-permission-support'
import type { AgentChatPermissionChoice } from '../agent-launch/permissions/agent-chat-permission-values'
import {
  agentPermissionChoices,
  agentPermissionHasTerminalChoice
} from '../agent-launch/permissions/tui-agent-permission-choice'

// `own` (the agent's own settings) can ask for nothing, so it ranks with Full access: a chat on
// either lowers nothing, and a chat on any other mode is narrower than an agent on `own`.
const RANK: Record<AgentChatPermissionChoice, number> = {
  ask: 0,
  'accept-edits': 1,
  auto: 2,
  'full-access': 3,
  own: 3
}

/** `mode`, or `limit` when `mode` allows more. */
export function forkLowerPermissionMode(
  limit: AgentChatPermissionChoice,
  mode: AgentChatPermissionChoice
): AgentChatPermissionChoice {
  return RANK[mode] > RANK[limit] ? limit : mode
}

/** The mode a new chat of `agent` starts in: a mode the agent does not offer asks. */
export function forkLowerChatMode(
  agent: string,
  limit: AgentChatPermissionChoice,
  mode: AgentChatPermissionChoice
): AgentChatPermissionChoice | undefined {
  const support = agentChatPermissionModes(agent)
  return support
    ? savedChatPermissionMode(support, forkLowerPermissionMode(limit, mode))
    : undefined
}

/** False for Full access and `own`: a chat on either limits nothing. */
export function forkPermissionModeLimits(mode: AgentChatPermissionChoice): boolean {
  return RANK[mode] < RANK['full-access']
}

/** The same for a terminal, or undefined when the agent's terminal takes no permission at all. The
 *  mode is named even when equal, so a flag in the owner's Arguments cannot widen it. A mode without
 *  a flag of its own asks; an agent with no Ask either starts with no permission flag. */
export function forkLowerTerminalMode(
  agent: TuiAgent,
  limit: AgentChatPermissionChoice,
  mode: AgentChatPermissionChoice
): AgentChatPermissionChoice | undefined {
  if (!agentPermissionHasTerminalChoice(agent, 'own')) {
    return undefined
  }
  const lowered = forkLowerPermissionMode(limit, mode)
  if (agentPermissionHasTerminalChoice(agent, lowered)) {
    return lowered
  }
  return agentPermissionChoices(agent).includes('ask') ? 'ask' : 'own'
}
