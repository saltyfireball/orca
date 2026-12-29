// BAD-2153 (FORK.md "A chat Auto mode stopped says it needs you").
import type { AgentSessionAttentionEdge } from '#shared/agent-session/view/agent-session-attention'
import type { NotificationDispatchRequest } from '#shared/notifications/notification-settings-types'

/** An action Auto mode refused the main agent, still refused when its turn ended. */
export type ForkBlockedAction = { itemId: string; tool: string; input?: string }

export const CLAUDE_PERMISSION_DENIED_FRAME_KIND = 'message:system:permission_denied'

/** English, for the inbox and the phone, which show host text as it is. */
export function forkBlockedActionText({
  tool,
  input
}: Pick<ForkBlockedAction, 'tool' | 'input'>): string {
  return `Auto mode blocked ${input ? `${tool}: ${input}` : tool}`
}

/** The finished turn's blocked action, for the alert that names it. */
export function forkBlockedActionFields(
  edge: AgentSessionAttentionEdge
): Pick<NotificationDispatchRequest, 'agentPendingPrompt'> {
  const blocked = edge.type === 'completion' ? edge.completion.blockedAction : undefined
  return blocked ? { agentPendingPrompt: { blocked } } : {}
}
