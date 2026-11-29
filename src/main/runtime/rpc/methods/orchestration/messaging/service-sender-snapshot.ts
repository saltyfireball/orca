// Fork (BAD-1075): mail sent with no Orca identity (`send --as-service`, or a script outside every
// terminal and chat) is saved with the name its card shows, never as "an agent".
import { botOfAddress } from '../../../../../../shared/bot-roster'
import type { Bot } from '../../../../../../shared/bot-types'
import { carriedSenderSnapshot } from '../../../../orchestration/federation/peer-mail/peer-mail-sender-snapshot'

/** The address Orca records for mail whose sender has no terminal or chat. */
export const NO_SENDER_ADDRESS = 'unknown'

export type ServiceSenderSources = {
  bots: () => readonly Pick<Bot, 'id' | 'name' | 'avatar'>[]
  /** This computer's name. */
  machineName: () => string
  /** A paired computer's name, by the device id it called with. */
  pairedDeviceName: (deviceId: string) => string | null
}

/** `--service-name` naming a bot on this computer shows that bot; another name shows as given;
 *  none names the computer the call came from. Display only: it grants nothing. */
export function serviceSenderSnapshot(
  sources: ServiceSenderSources,
  input: { serviceName?: string; pairedDeviceId?: string }
): string {
  const name = input.serviceName?.trim()
  const bot = name ? botOfAddress(sources.bots(), name) : null
  if (bot) {
    return carriedSenderSnapshot(NO_SENDER_ADDRESS, { name: bot.name, bot })
  }
  if (name) {
    return carriedSenderSnapshot(NO_SENDER_ADDRESS, { name })
  }
  const computer = input.pairedDeviceId
    ? sources.pairedDeviceName(input.pairedDeviceId)?.trim() || 'a paired computer'
    : sources.machineName().trim() || 'this computer'
  return carriedSenderSnapshot(NO_SENDER_ADDRESS, { name: `a service on ${computer}` })
}
