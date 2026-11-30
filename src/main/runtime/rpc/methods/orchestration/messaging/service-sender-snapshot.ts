// Fork (BAD-1075): mail sent with no Orca identity (`send --as-service`, or a script outside every
// terminal and chat) is saved with the name its card shows, never as "an agent".
import { botOfAddress } from '../../../../../../shared/bot-roster'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  NO_SENDER_ADDRESS as SHARED_NO_SENDER_ADDRESS,
  serviceSenderName,
  unnamedServiceSenderName
} from '../../../../../../shared/orchestration/mailbox/service-sender-name'
import { carriedSenderSnapshot } from '../../../../orchestration/federation/peer-mail/peer-mail-sender-snapshot'

/** The address Orca records for mail whose sender has no terminal or chat. */
export const NO_SENDER_ADDRESS = SHARED_NO_SENDER_ADDRESS

export type ServiceSenderSources = {
  bots: () => readonly Pick<Bot, 'id' | 'name' | 'avatar'>[]
  /** This computer's name. */
  machineName: () => string
  /** A paired computer's name, by the device id it called with. */
  pairedDeviceName: (deviceId: string) => string | null
}

type ServiceSenderInput = { serviceName?: string; pairedDeviceId?: string }

/** The service as the card names it: the bot `--service-name` names here, else that name, and the
 *  computer the call came from (a paired one's name for a call over a pairing). */
function serviceSenderOf(sources: ServiceSenderSources, input: ServiceSenderInput) {
  const name = input.serviceName?.trim()
  const bot = name ? botOfAddress(sources.bots(), name) : null
  const computer = input.pairedDeviceId
    ? sources.pairedDeviceName(input.pairedDeviceId)?.trim() || 'a paired computer'
    : sources.machineName().trim() || 'this computer'
  return { name: bot?.name ?? (name || null), bot, computer }
}

/** `--service-name` naming a bot on this computer shows that bot; another name shows as given;
 *  none names the computer the call came from. Display only: it grants nothing. */
export function serviceSenderSnapshot(
  sources: ServiceSenderSources,
  input: ServiceSenderInput
): string {
  const { name, bot, computer } = serviceSenderOf(sources, input)
  if (bot) {
    return carriedSenderSnapshot(NO_SENDER_ADDRESS, { name: bot.name, bot })
  }
  return carriedSenderSnapshot(NO_SENDER_ADDRESS, {
    name: name ?? unnamedServiceSenderName(computer)
  })
}

/** Fork (BAD-1265): who the receiving agent reads the mail is from, `Cassie (service on build-box)`. */
export function serviceSenderLabel(
  sources: ServiceSenderSources,
  input: ServiceSenderInput
): string {
  return serviceSenderName(serviceSenderOf(sources, input))
}
