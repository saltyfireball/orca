// Fork (BAD-1146, FORK.md "Custom ACP agents"): who authored a turn, as `_meta.orca.author` on a
// custom ACP agent's session/prompt and steering call. Read only from Orca's own record of the send
// (host-written body fields and the submission), never from the turn's text. A field Orca cannot
// determine is left out; a source it cannot place is `unknown`, never `owner`.
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRunMessage } from '../../../shared/automations/automation-run-message'
import { automationLabelName, type AutomationMaker } from '../../../shared/fork/automation-maker'
import { CUSTOM_ACP_AGENT } from '../../../shared/fork/custom-acp-agents/custom-acp-agent-types'

export type AcpTurnAuthorMaker =
  | 'owner'
  | 'own'
  | 'bot'
  | 'agent'
  | 'plugin'
  | 'orca'
  | 'legacy'
  | 'owner-token'
  | 'unknown'

export type AcpTurnAuthor = {
  kind: 'owner' | 'automation' | 'mail' | 'room' | 'host' | 'unknown'
  maker?: AcpTurnAuthorMaker
  makerName?: string
  from?: string
  roomId?: string
  threadId?: string
}

/** What the host recorded about the send: who asked for it and the kind of its sender. */
export type AcpTurnSubmittedAs = { origin?: 'client' | 'host'; source?: { kind: string } }

const labelName = (name: string): string => automationLabelName(name, true).slice(1, -1)

function makerOf(
  maker: AutomationMaker,
  readerBotId: string | undefined
): Pick<AcpTurnAuthor, 'maker' | 'makerName'> {
  switch (maker.kind) {
    case 'agent':
      if (maker.botId && readerBotId && maker.botId === readerBotId) {
        return { maker: 'own', ...(maker.bot ? { makerName: labelName(maker.bot) } : {}) }
      }
      return maker.bot ? { maker: 'bot', makerName: labelName(maker.bot) } : { maker: 'agent' }
    case 'plugin':
      return { maker: 'plugin', makerName: labelName(maker.name) }
    case 'service':
      return { maker: 'unknown' }
    default:
      return { maker: maker.kind }
  }
}

// A run recorded before makers reads as made before them, as its labels do.
const runMaker = (run: AutomationRunMessage) =>
  makerOf(run.forkMaker ?? { kind: 'legacy' }, run.automation.bot?.botId)

function mailFrom(body: AgentJournalMessageItem): Pick<AcpTurnAuthor, 'from'> {
  const senders = body.from?.senders ?? []
  const address = senders.length === 1 ? senders[0]?.party.address : undefined
  return address ? { from: address } : {}
}

/** The turn's author from the host's record of its send. */
export function acpTurnAuthor(
  body: AgentJournalMessageItem,
  submitted: AcpTurnSubmittedAs | undefined
): AcpTurnAuthor {
  const run = body.automationRun
  if (body.forkRoomTurn) {
    const { roomId, threadId } = body.forkRoomTurn
    return {
      kind: 'room',
      ...(run ? runMaker(run) : {}),
      roomId,
      ...(threadId ? { threadId } : {})
    }
  }
  if (run) {
    return { kind: 'automation', ...runMaker(run) }
  }
  if (body.from) {
    return { kind: 'mail', ...mailFrom(body) }
  }
  if (
    body.origin === 'bot-created' ||
    body.origin === 'took-over' ||
    body.origin === 'card-answer'
  ) {
    return { kind: 'host' }
  }
  if (
    body.origin !== undefined ||
    body.memorySource !== undefined ||
    body.asker ||
    body.connectorConversation ||
    body.connectorDelivery ||
    body.connectorClaim ||
    body.carriedAskers?.length ||
    body.carriedCards?.length
  ) {
    return { kind: 'unknown' }
  }
  const typed = body.typedBy
  // Only the desktop window is the owner: a paired device's account is what the device declares,
  // so even one matching the host's is not proof (bot-typed-in-orca.ts).
  if (typed?.by === 'host') {
    return { kind: 'owner' }
  }
  // Orca's own sends (a continue after a restart or a limit, idle recovery, a guard's note) name no sender.
  if (!typed && submitted?.origin === 'host' && submitted.source === undefined) {
    return { kind: 'host' }
  }
  return { kind: 'unknown' }
}

/** `_meta` for a custom ACP agent's prompt; other agents get none. */
export function forkCustomAcpTurnMeta(
  agent: string,
  body: AgentJournalMessageItem,
  submitted: AcpTurnSubmittedAs | undefined
): { orca: { author: AcpTurnAuthor } } | undefined {
  return agent === CUSTOM_ACP_AGENT
    ? { orca: { author: acpTurnAuthor(body, submitted) } }
    : undefined
}
