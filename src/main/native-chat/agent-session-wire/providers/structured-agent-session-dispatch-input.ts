import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ForkCustomAcpTurn } from '../../../../shared/fork/custom-acp-agents/custom-acp-turn-split'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionAdmitFreshInput } from '../delivery/structured-agent-session-input-admission'

/** What Orca put ahead of the person's own message: whole leading blocks, or the leading
 *  characters of the one text block their words were merged into. */
export type AgentSessionPrependedContext = { blocks: number } | { textChars: number }

export type StructuredAgentSessionDispatchInput = {
  sessionId: string
  clientMessageId: string
  body: AgentJournalMessageItem
  /** Fork (BAD-1146): who asked for the send and its sender's kind, as the submission records. */
  submittedAs?: Pick<AgentJournalSubmission, 'origin' | 'source'>
  /** Fork (BAD-1152): the same turn with its typed blocks kept apart, for a custom ACP agent. */
  forkCustomAcpTurn?: ForkCustomAcpTurn
  /** Fork (BAD-1146): the turn author's `_meta`, set by `forkCustomAcpInput` for the ACP adapter. */
  forkCustomAcpMeta?: Record<string, unknown>
  /** Orca's context at the head of `body`, so the adapter can tell it from the person's words. */
  prependedContext?: AgentSessionPrependedContext
  /** Apply immutable submission choices only to this dispatch. */
  executionOptions?: AgentSessionExecutionOptions
  /** Abort only before provider write, preserving the original signal reason so the host knows it was unwritten. */
  signal?: AbortSignal
  fence: number
  /** Preserve submission time as the opened turn’s requestedAt. */
  requestedAt?: number
  beforeDispatch?: () => Promise<void>
  /** Whether the host still owns this exact child after asynchronous preparation. */
  isCurrent?: () => boolean
  admitFreshInput?: StructuredAgentSessionAdmitFreshInput
  /** Mark preparation before choices mutate the provider. */
  onInputPreparation?: () => void
  /** Checkpoint between choice application and execution-evidence capture. */
  onExecutionSnapshot?: () => void
}
