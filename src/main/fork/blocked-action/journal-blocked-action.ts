// BAD-2153 (FORK.md "A chat Auto mode stopped says it needs you"): whether the turn a Claude chat
// ended on left an action Auto mode refused. Read from the journal, so it is gone with the next turn.
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  normalizeOptionalField
} from '#shared/agent-status/contracts/agent-status-field-normalization'
import { AGENT_STATUS_TOOL_NAME_MAX_LENGTH } from '#shared/agent-status/contracts/agent-status-types'
import {
  CLAUDE_PERMISSION_DENIED_FRAME_KIND,
  type ForkBlockedAction
} from '#shared/fork/blocked-action'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { StructuredAgentSessionLatestRequest } from '#shared/agent-session/requests/structured-agent-session-latest-request'
import { describeToolInput } from '#shared/native-chat/tools/native-chat-tool-summary'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { JournalSqlStatusContext } from '../../native-chat/agent-session-journal/status/journal-sql-status-context'
import type { JournalStatusItem } from '../../native-chat/agent-session-journal/status/journal-status-items'

type Refusal = { itemId: string; ordinal: number; tool: string; callId: unknown }

/** A classifier refusal that is no verdict: the check did not run, or Claude was told to send the call
 *  again. Most carry a code; one during an outage has none, and only its message says so. */
function wasNotJudged({ decision_reason_code: code, message }: Record<string, unknown>): boolean {
  return (
    (typeof code === 'string' &&
      (code.startsWith('auto_mode_') || code === 'classifier_transcript_too_long')) ||
    (typeof message === 'string' && message.includes('not a judgment'))
  )
}

/** Only Auto mode's own refusal of the main agent: a rule, a hook or a subagent's is not one. */
function readRefusal({ item, position }: JournalStatusItem): Refusal | null {
  const frame = item.body.kind === 'status' ? item.body.providerFrame : undefined
  if (frame?.provider !== 'claude' || frame.kind !== CLAUDE_PERMISSION_DENIED_FRAME_KIND) {
    return null
  }
  try {
    const denied: unknown = JSON.parse(frame.payload.head)
    if (
      !isPlainRecord(denied) ||
      denied.decision_reason_type !== 'classifier' ||
      wasNotJudged(denied) ||
      denied.agent_id != null ||
      typeof denied.tool_name !== 'string'
    ) {
      return null
    }
    const tool = normalizeOptionalField(denied.tool_name, AGENT_STATUS_TOOL_NAME_MAX_LENGTH)
    return tool
      ? { itemId: item.itemId, ordinal: position.ordinal, tool, callId: denied.tool_use_id }
      : null
  } catch {
    return null
  }
}

function worked(body: AgentJournalRenderItem['body']): boolean {
  return body.kind === 'diff' || (body.kind === 'tool-call' && body.state === 'completed')
}

/** The last refusal of the turn that answered this request well, unless a call the main agent made after it worked. */
export function forkReadBlockedAction(
  state: Pick<JournalSqlStatusContext, 'select'>,
  turn: JournalStatusItem | null | undefined,
  request: StructuredAgentSessionLatestRequest | null
): ForkBlockedAction | undefined {
  if (
    !turn ||
    request?.outcome !== 'success' ||
    readAgentJournalTurn(turn.item.body)?.turnId !== request.id
  ) {
    return undefined
  }
  const turnItemId = turn.item.itemId
  let refusal: Refusal | null = null
  for (const row of state.select({ kind: 'scoped-statuses', turnItemId })) {
    refusal = readRefusal(row) ?? refusal
  }
  if (!refusal) {
    return undefined
  }
  const { itemId, tool, callId, ordinal } = refusal
  let input: string | undefined
  // Ordinals keep the order calls were made in; a row's sequence moves when its result arrives.
  for (const { item, position } of state.select({
    kind: 'tools',
    after: { sequence: 0, sequenceIndex: 0, ordinal: 0 },
    turnItemId
  })) {
    if (position.ordinal > ordinal && worked(item.body)) {
      return undefined
    }
    if (item.body.kind === 'tool-call' && item.body.callId === callId) {
      input = normalizeOptionalField(
        describeToolInput(item.body.input),
        AGENT_STATUS_TOOL_INPUT_MAX_LENGTH
      )
    }
  }
  return { itemId, tool, ...(input ? { input } : {}) }
}
