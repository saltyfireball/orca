// BAD-2186: whether a person's message started a chat's current turn, from Orca's own record of the
// sends (never from the text): the host's stamp of where it was typed, or a first message a person's
// window or phone created the chat with, which carries no stamp.
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isStructuredAgentSessionCommandEntry } from '#shared/agent-session/requests/structured-agent-session-command-entry'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionHistoryRequest
} from '#shared/agent-session/agent-session-wire'
import { leastTrustedRoomPoster } from '#shared/fork/bot-room-turn-poster'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { typedInOrcaAsStamped, typedInOrcaByPerson } from '../../bots/turns/bot-typed-in-orca'
import { isPersonRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { forkOwnerMarkedDeviceName } from '../device-approval/owner-device-marks'

const MAX_FIRST_MESSAGES = 500
const MAX_PAGES = 20

// In memory: after a restart the turn such a message opened is over.
const personFirstMessages = new Set<string>()

/** Hook where a chat is created with its first message: the caller is known only here. */
export function forkNotePersonFirstMessage(
  ctx: Parameters<typeof isPersonRpcCaller>[0],
  clientMessageId: string | undefined
): void {
  if (!clientMessageId || !isPersonRpcCaller(ctx)) {
    return
  }
  personFirstMessages.add(clientMessageId)
  if (personFirstMessages.size > MAX_FIRST_MESSAGES) {
    personFirstMessages.delete([...personFirstMessages][0]!)
  }
}

function startedByPerson(
  item: AgentJournalRenderItem,
  send: AgentJournalSubmission | undefined
): boolean {
  const body = item.body
  if (body.kind === 'message' && body.forkRoomTurn) {
    return (
      leastTrustedRoomPoster(body.forkRoomTurn.posts, forkOwnerMarkedDeviceName).poster === 'owner'
    )
  }
  return (
    typedInOrcaAsStamped(item) ||
    (send !== undefined &&
      personFirstMessages.has(send.clientMessageId) &&
      typedInOrcaByPerson(item, () => true))
  )
}

/** Newest first: the message that opened the current turn decides. null: this page does not hold it. */
function openerIn(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): boolean | null {
  const sends = new Map<string, AgentJournalSubmission>()
  for (const send of submissions) {
    sends.set(agentJournalSubmissionKey(send.clientMessageId), send)
    if (send.providerItemId) {
      sends.set(send.providerItemId, send)
    }
  }
  for (const item of items.toReversed()) {
    if (!isRootAgentJournalItem(item)) {
      continue
    }
    // A turn record that names itself is one the agent resumed on its own: no message opened it.
    if (readAgentJournalTurn(item.body)?.userItemId === item.itemId) {
      return false
    }
    const body = item.body
    if (
      body.kind !== 'message' ||
      body.role !== 'user' ||
      isStructuredAgentSessionCommandEntry(body)
    ) {
      continue
    }
    const send = sends.get(item.itemId)
    // One that joined a running turn, or never reached the agent, did not start this one.
    if (send?.answeredInTurn || send?.dispatchState === 'rejected') {
      continue
    }
    return startedByPerson(item, send)
  }
  return null
}

/** true: a person's message started the turn. false: something else did. null: not found. */
export async function forkChatTurnStartedByPerson(
  host: Pick<StructuredAgentSessionHost, 'history'>,
  sessionId: string
): Promise<boolean | null> {
  let request: AgentSessionHistoryRequest = {
    sessionId,
    direction: 'tail',
    limit: AGENT_SESSION_HISTORY_MAX_LIMIT
  }
  for (let read = 0; read < MAX_PAGES; read += 1) {
    const { page } = await host.history(request)
    const found = openerIn(page.items, page.submissions)
    if (found !== null || !page.hasOlder) {
      return found
    }
    request = { ...request, direction: 'before', cursor: page.window.nextCursor }
  }
  return null
}
