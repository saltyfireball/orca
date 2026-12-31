import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'

export type ForkCutMessageInput = {
  record: AgentSessionConversationView
  clientMessageIds: readonly string[]
  /** The agent had taken an earlier message, so its history must exist. */
  startedBefore: boolean
}

export type ForkCutMessageProof = ReadonlyMap<string, 'stored' | 'missing' | 'unsure'>

/** What the queue does with a cut message: runs it again, or waits for a person's Send. */
export type ForkCutMessage = { clientMessageId: string; outcome: 'resend' | 'unconfirmed' }
