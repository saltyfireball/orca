// BAD-1390 (FORK.md "An agent's orca agent send is not the person's"): upstream's `orca agent send`
// wrote every message into the target chat as the person's own (`personsMessage`, no `from`). Pause
// all lets a person's send through, and the agent guards lift a loop or spend-cap pause on a
// person's turn, so one agent could start a turn in another chat while everything was paused, or
// lift another chat's pause. Here an agent's send (BAD-1374's agent markers in the CLI's
// environment, or a terminal that hosts an agent) carries its sender as `from`, goes without
// `personsMessage`, opens with a line that says another agent wrote it, and is refused while Pause
// all is engaged. The same command from a person's plain terminal, the Orca window or a phone is the
// person's, as upstream. The markers are reported by the caller: an agent that strips them reads as
// a person (the command guards are the other net).
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentMessageSenderName,
  type AgentMessageSender,
  type AgentMessageSource
} from '../../../shared/agent-session/journal/agent-session-message-source'
import { formatOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { AGENT_CONVERSATION_REFUSAL_CODES as CODES } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { ForkAgentSendCallerParams } from '../../../shared/fork/agent-send-caller'
import type { RpcContext } from '../../runtime/rpc/core'
import { resolveAgentConversation } from '../../runtime/agent-conversations/agent-conversation-address'
import { AgentConversationRefusal } from '../../runtime/agent-conversations/agent-conversation-refusal'
import { forkPairingAgentCaller } from '../pairing-person/pairing-person-gate'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'
import { pausedBotOfOwnChat } from '../../bots/bot-paused-mail'

type CallerContext = Pick<
  RpcContext,
  'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities' | 'runtime'
>

export type ForkAgentSend = {
  /** The message the chat takes: the person's as typed, an agent's with its sender and first line. */
  body: (text: string) => AgentJournalMessageItem
  /** Spread into the turn: `personsMessage` for the person only. */
  turn: { personsMessage?: true }
  /** Reads the chat the send resolved to before anything is written; throws to refuse. */
  admit: (sessionId: string) => void
}

const PERSON: ForkAgentSend = {
  body: (text) => ({ kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }),
  turn: { personsMessage: true },
  admit: () => {}
}

/** Who runs a command: an agent (its label), or null for the person. BAD-1374's test: an
 *  orchestration caller, an agent marker in the CLI's environment, or a terminal that hosts an agent. */
export async function forkAgentCaller(
  ctx: CallerContext,
  request: ForkAgentSendCallerParams
): Promise<string | null> {
  return ctx.orchestrationCaller !== undefined
    ? 'an agent session'
    : forkPairingAgentCaller(ctx, {
        agentMarker: request.callerAgentMarker,
        terminalHandle: request.callerTerminalHandle
      })
}

/** The refusal an agent gets for `command` while Pause all is on (`paused` is the switch's line). */
export function forkAgentPauseAllLine(agent: string, command: string, paused: string): string {
  return `Pause all is on, and ${agent} ran \`${command}\`: an agent's message starts no turn while everything is paused. ${paused} Send it again after that, or ask the user to send it. Nothing was sent.`
}

/** BAD-1439: an agent's message into the own chat of one paused bot is refused, as that bot's mail
 *  waits; the person's goes (they paused it, and their send is their own act). */
export function forkAgentPausedBotLine(
  runtime: Parameters<typeof pausedBotOfOwnChat>[0],
  sessionId: string,
  agent: string,
  command: string
): string | null {
  const bot = pausedBotOfOwnChat(runtime, sessionId)
  return bot
    ? `Bot ${bot.name} is paused, and ${agent} ran \`${command}\` into its own chat: a paused bot's chats start no turn from an agent, as its mail waits. Ask the user to resume the bot (\`orca bot set --bot ${JSON.stringify(bot.name)} --resume\`) or to send it themselves. Nothing was sent.`
    : null
}

/** An agent's message: its sender as `from`, and a first line the receiving agent reads. */
export async function forkAgentMessage(
  ctx: CallerContext,
  request: ForkAgentSendCallerParams,
  agent: string,
  command: string
): Promise<(text: string) => AgentJournalMessageItem> {
  const senders = await sendersOf(ctx, request)
  const from: AgentMessageSource = { kind: 'agent', senders, orchestration: null }
  const who = senders[0]?.party.address ?? agent
  return (text) => ({
    kind: 'message',
    role: 'user',
    blocks: [
      {
        type: 'text',
        text: `[Sent by another agent (${who}) with ${command}. Your user did not write this message.]\n\n${text}`
      }
    ],
    from
  })
}

/** Who sends: the person, or an agent, which Pause all refuses unless this resumes a send already
 *  made before a restart (the same operation, never a fresh turn). */
export async function forkAgentSendCaller(
  ctx: CallerContext,
  request: ForkAgentSendCallerParams,
  options: { resuming: boolean }
): Promise<ForkAgentSend> {
  const agent = await forkAgentCaller(ctx, request)
  if (!agent) {
    return PERSON
  }
  const paused = options.resuming ? null : forkPauseAllRefusal()
  if (paused) {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      forkAgentPauseAllLine(agent, 'orca agent send', paused)
    )
  }
  return {
    body: await forkAgentMessage(ctx, request, agent, 'orca agent send'),
    turn: {},
    admit: (sessionId) => {
      const refusal = forkAgentPausedBotLine(ctx.runtime, sessionId, agent, 'orca agent send')
      if (refusal) {
        throw new AgentConversationRefusal(CODES.unavailable, refusal)
      }
    }
  }
}

/** The calling chat or terminal on this host, when it names one this host knows. */
async function sendersOf(
  ctx: CallerContext,
  request: ForkAgentSendCallerParams
): Promise<AgentMessageSender[]> {
  // A paired computer's session or terminal names one there, not here.
  if (ctx.caller?.kind === 'paired-device') {
    return []
  }
  const terminalHandle = request.callerTerminalHandle ?? null
  if (request.callerAgentSessionId) {
    try {
      const resolved = await resolveAgentConversation(ctx.runtime, request.callerAgentSessionId)
      const name =
        resolved.kind === 'chat' ? agentMessageSenderName(resolved.record.conversationName) : null
      return [
        {
          party: {
            address: formatOrcaSessionAddress(resolved.orcaSessionId),
            terminalHandle,
            orcaSessionId: resolved.orcaSessionId
          },
          name
        }
      ]
    } catch {
      // An ID this host does not know names no sender; the terminal may.
    }
  }
  return terminalHandle
    ? [{ party: { address: terminalHandle, terminalHandle, orcaSessionId: null }, name: null }]
    : []
}
