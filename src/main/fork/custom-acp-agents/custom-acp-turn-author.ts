// Fork (BAD-1146, FORK.md "Custom ACP agents"): who authored a turn, as `_meta.orca.author` on a
// custom ACP agent's session/prompt and steering call. Read only from Orca's own record of the send
// (host-written body fields and the submission), never from the turn's text. A field Orca cannot
// determine is left out; a source it cannot place is `unknown`, never `owner`.
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRunMessage } from '../../../shared/automations/automation-run-message'
import { automationLabelName, type AutomationMaker } from '../../../shared/fork/automation-maker'
import { CUSTOM_ACP_AGENT } from '../../../shared/fork/custom-acp-agents/custom-acp-agent-types'
import {
  leastTrustedRoomPoster,
  type BotRoomTurnPoster
} from '../../../shared/fork/bot-room-turn-poster'
import { forkOwnerMarkedDeviceName } from '../device-approval/owner-device-marks'
import { acpAuthorOrigin, logAcpAuthorOrigin } from './custom-acp-author-log'
import type { AgentJournalTypedBy } from '../../../shared/agent-session/journal/agent-journal-typed-by'
import type {
  ForkCustomAcpTurn,
  ForkTypedBlocks
} from '../../../shared/fork/custom-acp-agents/custom-acp-turn-split'

export type AcpTurnAuthorMaker =
  | 'owner'
  | 'own'
  | 'bot'
  | 'agent'
  /** BAD-2323: somebody the owner shares the bot with. */
  | 'teammate'
  | 'plugin'
  | 'orca'
  | 'legacy'
  | 'owner-token'
  /** BAD-1499: an orca command run outside any agent chat. */
  | 'command'
  | 'unknown'

export type AcpTurnAuthor = {
  kind: 'owner' | 'automation' | 'mail' | 'room' | 'host' | 'unknown'
  maker?: AcpTurnAuthorMaker
  makerName?: string
  /** BAD-1499: the computer the maker's call came from, `this` or `paired`; absent on older records. */
  makerMachine?: 'this' | 'paired'
  /** BAD-1499: that computer's name, one bounded line. */
  makerMachineName?: string
  from?: string
  roomId?: string
  threadId?: string
  /** BAD-1150: on `room`, who posted what the turn serves, the least trusted of them; on mail from
   *  a paired computer, always `unknown` (its room's record is not proof here). */
  poster?: BotRoomTurnPoster
  /** BAD-1150: the host's name for the paired device the owner marked as theirs, on `owner` (and a
   *  room's `owner` poster) typed there. */
  device?: string
  /** BAD-1152: on `owner`, the first and last prompt block typed in this send. */
  typed?: ForkTypedBlocks
  /** BAD-1166: on any kind, each stopped message this prompt carries, by block range, and who
   *  typed it as the host recorded its send. */
  carried?: AcpCarriedMessage[]
  /** BAD-1152: on an item mail (`from` orca:items), who wrote the comments it carries. */
  commentBy?: NonNullable<AgentJournalMessageItem['forkItemCommentBy']>
}

export type AcpCarriedMessage = {
  from: number
  to: number
  typist: 'owner' | 'unknown'
  device?: string
}

/** What the host recorded about the send: who asked for it and the kind of its sender. */
export type AcpTurnSubmittedAs = { origin?: 'client' | 'host'; source?: { kind: string } }

const labelName = (name: string): string => automationLabelName(name, true).slice(1, -1)

// A marked device's name as the host keeps it, one bounded line like a maker's.
const markedDevice = (deviceId: string): string | null => {
  const name = forkOwnerMarkedDeviceName(deviceId)
  return name === null ? null : labelName(name)
}

/** The owner, from a send's `typedBy`: the desktop window, or (BAD-1150) a device the owner marked
 *  as theirs, read now. Null for anything else, an agent's CLI over a marked pairing included. */
export function ownerTypist(typedBy: AgentJournalTypedBy | undefined): { device?: string } | null {
  if (typedBy?.by === 'host') {
    return {}
  }
  const device = typedBy?.by === 'device' ? markedDevice(typedBy.deviceId) : null
  return device ? { device } : null
}

function makerOf(
  maker: AutomationMaker,
  readerBotId: string | undefined
): Pick<AcpTurnAuthor, 'maker' | 'makerName' | 'makerMachine' | 'makerMachineName'> {
  const machine = maker.machine
  return {
    ...makerKindOf(maker, readerBotId),
    ...(machine ? { makerMachine: machine.kind } : {}),
    ...(machine?.name ? { makerMachineName: labelName(machine.name) } : {})
  }
}

function makerKindOf(
  maker: AutomationMaker,
  readerBotId: string | undefined
): Pick<AcpTurnAuthor, 'maker' | 'makerName'> {
  switch (maker.kind) {
    case 'agent':
      if (maker.botId && readerBotId && maker.botId === readerBotId) {
        return { maker: 'own', ...(maker.bot ? { makerName: labelName(maker.bot) } : {}) }
      }
      return maker.bot ? { maker: 'bot', makerName: labelName(maker.bot) } : { maker: 'agent' }
    case 'teammate':
      return { maker: 'teammate', makerName: labelName(maker.name ?? maker.account) }
    case 'plugin':
      return { maker: 'plugin', makerName: labelName(maker.name) }
    case 'service':
      return { maker: maker.machine ? 'command' : 'unknown' }
    case 'legacy':
    case 'orca':
    case 'owner':
    case 'owner-token':
    case 'unknown':
      return { maker: maker.kind }
  }
}

// A run recorded before makers reads as made before them, as its labels do.
const runMaker = (run: AutomationRunMessage) =>
  makerOf(run.forkMaker ?? { kind: 'legacy' }, run.automation.bot?.botId)

function mailFrom(
  body: AgentJournalMessageItem
): Pick<AcpTurnAuthor, 'from' | 'poster' | 'commentBy'> {
  const senders = body.from?.senders ?? []
  const address = senders.length === 1 ? senders[0]?.party.address : undefined
  // A paired computer's mail may be a room question asked there; who posted it is not known here.
  const paired = senders.some((sender) => sender.host !== undefined)
  // BAD-1152: an item mail's comments, by who wrote them as the host recorded each.
  const commentBy = body.forkItemCommentBy
  return {
    ...(address ? { from: address } : {}),
    ...(paired ? { poster: 'unknown' } : {}),
    ...(commentBy ? { commentBy } : {})
  }
}

/** The turn's author from the host's record of its send. */
export function acpTurnAuthor(
  body: AgentJournalMessageItem,
  submitted: AcpTurnSubmittedAs | undefined
): AcpTurnAuthor {
  const run = body.automationRun
  if (body.forkRoomTurn) {
    const { roomId, threadId, posts } = body.forkRoomTurn
    return {
      kind: 'room',
      ...(run ? runMaker(run) : {}),
      roomId,
      ...(threadId ? { threadId } : {}),
      ...leastTrustedRoomPoster(posts, markedDevice)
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
  // so even one matching the host's is not proof (bot-typed-in-orca.ts); (BAD-1150) unless the
  // owner marked that device as theirs. An agent's CLI over it is never the owner.
  const owner = ownerTypist(typed)
  if (owner) {
    return { kind: 'owner', ...owner }
  }
  // Orca's own sends (a continue after a restart or a limit, idle recovery, a guard's note) name no sender.
  if (!typed && submitted?.origin === 'host' && submitted.source === undefined) {
    return { kind: 'host' }
  }
  return { kind: 'unknown' }
}

/** What the ACP adapter sends: for a custom agent, the turn with its typed blocks apart
 *  (BAD-1152) and its `_meta`; for any other, the body as given and no `_meta`. */
export function forkCustomAcpDispatch(
  agent: string,
  input: {
    body: AgentJournalMessageItem
    submittedAs?: AcpTurnSubmittedAs
    forkCustomAcpTurn?: ForkCustomAcpTurn
  }
): { body: AgentJournalMessageItem; meta?: { orca: { author: AcpTurnAuthor } } } {
  const own = agent === CUSTOM_ACP_AGENT ? input.forkCustomAcpTurn : undefined
  const body = own?.body ?? input.body
  const meta = forkCustomAcpTurnMeta(agent, body, input.submittedAs, own)
  return meta ? { body, meta } : { body }
}

/** The adapter's input for a custom ACP agent's send: its own body (typed blocks apart) and the
 *  turn author's `_meta`; any other agent's input is returned as it is. One call where the ACP
 *  adapter dispatches, which sits at max-lines (BAD-1640). */
export function forkCustomAcpInput<
  T extends {
    sessionId?: string
    clientMessageId?: string
    body: AgentJournalMessageItem
    submittedAs?: AcpTurnSubmittedAs
    forkCustomAcpTurn?: ForkCustomAcpTurn
    forkCustomAcpMeta?: Record<string, unknown>
  }
>(agent: string, input: T): T {
  if (agent !== CUSTOM_ACP_AGENT) {
    return input
  }
  const { body, meta } = forkCustomAcpDispatch(agent, input)
  // BAD-1502: the device the turn came from, and why its author reads as it does.
  logAcpAuthorOrigin({
    sessionId: input.sessionId,
    clientMessageId: input.clientMessageId,
    kind: meta?.orca.author.kind ?? 'unknown',
    ...acpAuthorOrigin(body.typedBy)
  })
  return { ...input, body, ...(meta ? { forkCustomAcpMeta: meta } : {}) }
}

/** `_meta` for a custom ACP agent's prompt; other agents get none. `typed` (BAD-1152) names the
 *  prompt blocks typed in this send, given only on an owner's turn; `carried` (BAD-1166) the
 *  stopped messages it carries, on any turn. */
export function forkCustomAcpTurnMeta(
  agent: string,
  body: AgentJournalMessageItem,
  submitted: AcpTurnSubmittedAs | undefined,
  own?: Pick<ForkCustomAcpTurn, 'typed' | 'carried'>
): { orca: { author: AcpTurnAuthor } } | undefined {
  if (agent !== CUSTOM_ACP_AGENT) {
    return undefined
  }
  const author = acpTurnAuthor(body, submitted)
  const typed = author.kind === 'owner' ? own?.typed : undefined
  const carried = own?.carried?.map(({ from, to, typedBy }): AcpCarriedMessage => {
    const owner = ownerTypist(typedBy)
    return owner ? { from, to, typist: 'owner', ...owner } : { from, to, typist: 'unknown' }
  })
  return {
    orca: {
      author: {
        ...author,
        ...(typed ? { typed } : {}),
        ...(carried?.length ? { carried } : {})
      }
    }
  }
}
