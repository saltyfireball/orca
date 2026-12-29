// The lower of two permission modes (BAD-2175): what one chat hands on never runs in a wider mode
// than that chat, whatever the other agent's default in Settings is.
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../agent-launch/permissions/agent-chat-permission-support'
import type { AgentChatPermissionChoice } from '../agent-launch/permissions/agent-chat-permission-values'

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
