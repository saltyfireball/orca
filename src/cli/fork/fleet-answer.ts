// Fleet view (BAD-1503, FORK.md): `orca fleet answer`, a bot relaying its owner's words to an ask
// `orca fleet waiting` lists. An item is answered on the host that runs its bot, by owner token
// (`fork.botItems.relayAnswer`, which reads the item's own ask for hard gates); a message is replied
// to on its host, after the same hard-gate check on the message's own words. Both say who relayed it.
import {
  FORK_OWNER_RELAY_ANSWER_METHOD,
  hardGateRefusal,
  ownerHardGates,
  relayedAnswerText,
  type ForkOwnerRelayAnswerResult,
  type OwnerHardGate,
  type OwnerQuoteRef
} from '../../shared/fork/owner-relay'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { getOptionalStringFlag } from '../arguments/flags'
import type { OrchestrationMessageSummary } from '../../shared/orchestration/mailbox/orchestration-check-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { FLEET_CALL_TIMEOUT_MS, type FleetHost, type FleetRoster } from './fleet-hosts'

const INBOX_LIMIT = 500

/** BAD-1545: `--owner-message <id>` names the owner's message in the calling bot's own chat
 *  (`--owner-chat`, else the chat the CLI runs in); the host reads the words there. */
export function ownerMessageRef(
  flags: Map<string, string | boolean>,
  env: Readonly<Record<string, string | undefined>> = process.env
): OwnerQuoteRef | undefined {
  const id = getOptionalStringFlag(flags, 'owner-message')
  if (!id) {
    return undefined
  }
  const session = getOptionalStringFlag(flags, 'owner-chat') ?? readInjectedAgentSessionId(env)
  if (!session) {
    throw new RuntimeClientError(
      'invalid_argument',
      "--owner-message needs the chat the owner's message is in: run the command in the bot's own chat, or pass --owner-chat <orca_session_id>."
    )
  }
  return { session, id }
}

export type FleetAnswerRequest = {
  text: string
  relayedBy: string
  ownerQuote: boolean
  ownerMessage?: OwnerQuoteRef
  requestId?: string
} & (
  | { kind: 'item'; item: string; bot: string; questionId?: string; ownerToken: string }
  | { kind: 'message'; id: string; on?: string }
)

export type FleetAnswerResult =
  | ({ kind: 'item'; machine: string } & ForkOwnerRelayAnswerResult)
  | {
      kind: 'message'
      machine: string
      id: string
      replyId: string
      hardGates: OwnerHardGate[]
      quoted: boolean
    }

function hostByOn(roster: FleetRoster, on: string | undefined): FleetHost {
  if (!on) {
    return roster.hosts[0]!
  }
  const key = on.toLowerCase()
  const host = roster.hosts.find(
    (entry) => entry.server?.on.toLowerCase() === key || entry.machine.toLowerCase() === key
  )
  if (!host) {
    throw new RuntimeClientError(
      'invalid_argument',
      `No paired server ${on} runs a bot here; \`orca fleet waiting\` names each ask's --on.`
    )
  }
  return host
}

async function answerItem(
  roster: FleetRoster,
  request: FleetAnswerRequest & { kind: 'item' }
): Promise<FleetAnswerResult> {
  const key = request.bot.trim().toLowerCase()
  const bot = roster.bots.find(
    (entry) => entry.name.toLowerCase() === key || entry.id === request.bot
  )
  if (!bot) {
    throw new RuntimeClientError(
      'invalid_argument',
      `No bot named ${request.bot}. Bots: ${roster.bots.map((entry) => entry.name).join(', ') || 'none'}.`
    )
  }
  const host = roster.hostOf(bot)
  const response = await host.client
    .call<ForkOwnerRelayAnswerResult>(
      FORK_OWNER_RELAY_ANSWER_METHOD,
      {
        ownerToken: request.ownerToken,
        item: request.item,
        text: request.text,
        relayedBy: request.relayedBy,
        botId: bot.id,
        ...(request.ownerQuote ? { ownerQuote: true } : {}),
        ...(request.ownerMessage ? { ownerMessage: request.ownerMessage } : {}),
        ...(request.questionId ? { questionId: request.questionId } : {}),
        ...(request.requestId ? { requestId: request.requestId } : {})
      },
      { timeoutMs: FLEET_CALL_TIMEOUT_MS }
    )
    .catch((error: unknown) => {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        throw new RuntimeClientError(
          'incompatible_runtime',
          `${host.machine} cannot take a relayed answer; it needs a Blackfish build with BAD-1503. Nothing was posted.`
        )
      }
      throw error
    })
  return { kind: 'item', machine: host.machine, ...response.result }
}

async function answerMessage(
  roster: FleetRoster,
  request: FleetAnswerRequest & { kind: 'message' }
): Promise<FleetAnswerResult> {
  const host = hostByOn(roster, request.on)
  const { messages } = (
    await host.client.call<{ messages: OrchestrationMessageSummary[] }>(
      'orchestration.inbox',
      { limit: INBOX_LIMIT },
      { timeoutMs: FLEET_CALL_TIMEOUT_MS }
    )
  ).result
  const asked = messages.find((message) => message.id === request.id)
  if (!asked) {
    throw new RuntimeClientError(
      'invalid_argument',
      `No message ${request.id} in the last ${INBOX_LIMIT} on ${host.machine}, so its ask could not be checked. Nothing was sent.`
    )
  }
  // The host gates the reply too (BAD-1545); this refuses early, before anything is sent.
  const hardGates = ownerHardGates([asked.subject, asked.body, request.text])
  if (hardGates.length > 0 && !request.ownerMessage) {
    throw new RuntimeClientError('invalid_argument', hardGateRefusal(hardGates))
  }
  const quoted = request.ownerQuote || hardGates.length > 0
  const body = relayedAnswerText({
    text: request.text,
    relayedBy: request.relayedBy,
    quoted,
    ...(request.ownerMessage && hardGates.length > 0 ? { quote: request.ownerMessage } : {})
  })
  const reply = await host.client.call<{ message: { id: string } }>(
    'orchestration.reply',
    { id: request.id, body },
    { timeoutMs: FLEET_CALL_TIMEOUT_MS }
  )
  return {
    kind: 'message',
    machine: host.machine,
    id: request.id,
    replyId: reply.result.message.id,
    hardGates,
    quoted
  }
}

export function runFleetAnswer(
  roster: FleetRoster,
  request: FleetAnswerRequest
): Promise<FleetAnswerResult> {
  return request.kind === 'item' ? answerItem(roster, request) : answerMessage(roster, request)
}

export function formatFleetAnswer(result: FleetAnswerResult): string {
  const how = result.quoted ? "the owner's own words, quoted" : "the owner's words"
  return result.kind === 'item'
    ? `Answered item ${result.item.number}${result.item.owner ? ` (${result.item.owner})` : ''} on ${result.machine} with ${how}; it is ${result.item.status.replace('_', ' ')} now.`
    : `Replied to ${result.id} on ${result.machine} with ${how} (reply ${result.replyId}).`
}
