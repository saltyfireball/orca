import {
  agentMessageSenderName,
  type AgentMessageSender
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { parseBotAvatar } from '../../../../../shared/bot-avatar'
import type { PeerMailSender } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'

export type PeerMailSenderSnapshotInput = Omit<PeerMailSender, 'bot'> & {
  bot?: Omit<NonNullable<PeerMailSender['bot']>, 'id'> & { id?: string }
}

/** Strips bot and host identity before snapshotting teammate mail so it can never match an owner's bot. */
export function stripPeerMailSenderBotIdentity(
  sender: PeerMailSender | undefined
): PeerMailSenderSnapshotInput | undefined {
  if (!sender) {
    return undefined
  }
  const { hostId: _hostId, bot, ...rest } = sender
  return {
    ...rest,
    ...(bot ? { bot: { name: bot.name, avatar: bot.avatar } } : {})
  }
}

export type PeerMailSenderSnapshotOptions = {
  /** Receiving host's own installation id; required before persisting `botHostId`. */
  ownInstallationId?: string | null
  /** Verified installation id of the authenticated paired server (overrides wire `hostId`). */
  verifiedHostId?: string | null
  /** True for teammate or shared-host mail: strips bot/host identity and marks `teammate: true`. */
  teammate?: boolean
}

const MAX_STRUCTURED_ID_LENGTH = 200

function boundedId(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && trimmed.length <= MAX_STRUCTURED_ID_LENGTH ? trimmed : undefined
}

/** The card's sender for mail from a paired Orca, kept on the message: its label is the party, named by
 *  what that Orca sent. Display only; the sender's fields grant nothing here. */
export function peerMailSenderSnapshot(
  label: string,
  sender: PeerMailSenderSnapshotInput | undefined,
  options?: PeerMailSenderSnapshotOptions
): string | undefined {
  if (!sender) {
    return undefined
  }
  const teammate = options?.teammate === true
  const ownId = boundedId(options?.ownInstallationId)
  const resolvedHostId = teammate
    ? undefined
    : (boundedId(options?.verifiedHostId) ?? boundedId(sender.hostId))
  // Fail closed when a peer claims this host's own installationId: drop both botHostId and botId.
  const selfClaimed = Boolean(ownId && resolvedHostId && resolvedHostId === ownId)
  const botId = !teammate && !selfClaimed && sender.bot ? boundedId(sender.bot.id) : undefined
  const botHostId =
    !teammate && !selfClaimed && sender.bot && ownId && resolvedHostId ? resolvedHostId : undefined
  return carriedSenderSnapshot(
    label,
    {
      name: sender.bot?.name ?? sender.name ?? label,
      agent: sender.agent,
      bot: sender.bot,
      host: sender.computer
    },
    {
      ...(botId ? { botId } : {}),
      ...(botHostId ? { botHostId } : {}),
      ...(teammate ? { teammate: true as const } : {})
    }
  )
}

/** A sender this Orca cannot look up later, saved on its message as the card shows it. Display only. */
export function carriedSenderSnapshot(
  address: string,
  sender: {
    name: string | null
    agent?: string
    bot?: { avatar: string | null } | null
    host?: string | null
  },
  identity: Pick<AgentMessageSender, 'botId' | 'botHostId' | 'teammate'> = {}
): string {
  const host = agentMessageSenderName(sender.host)
  const snapshot: AgentMessageSender = {
    party: { address, terminalHandle: null, orcaSessionId: null },
    name: agentMessageSenderName(sender.name),
    ...(sender.agent ? { agent: sender.agent } : {}),
    ...(sender.bot ? { bot: true } : {}),
    ...(sender.bot?.avatar && portableAvatar(sender.bot.avatar)
      ? { botAvatar: sender.bot.avatar }
      : {}),
    ...identity,
    ...(host ? { host } : {})
  }
  return JSON.stringify({ version: 1, sender: snapshot })
}

const EMOJI = /^\p{Extended_Pictographic}/u

/** A mascot or emoji draws anywhere; an upload lives on the bot's own computer, so its initial shows. */
function portableAvatar(avatar: string | null | undefined): boolean {
  const parsed = parseBotAvatar(avatar ?? null)
  return (
    parsed?.kind === 'mascot' ||
    (parsed?.kind === 'emoji' && EMOJI.test(parsed.emoji) && parsed.emoji.length <= 16)
  )
}
