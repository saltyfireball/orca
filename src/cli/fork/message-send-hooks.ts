// Fork hooks for message-send-handler.ts (`orca orchestration send`). That upstream file sits at
// max-lines, so the service sender's flags are read in one call (BAD-1640):
// - `--as-service` (BAD-742): a service with no terminal sends with no sender, as the owner;
// - `--service-name` (BAD-1075): the name the card shows for the service;
// - `--reply-to` / `--reply-chat` (BAD-1093): the bot chat a service's answer goes to.
// Each of the last two is refused without `--as-service`, and nothing is sent.
import { getOptionalStringFlag } from '../arguments/flags'
import { assertServiceSend } from '../orchestration/identity/service-sender'
import { RuntimeClientError } from '../runtime/connection/types'

export { readForkResultFlag } from './result-schema-flag'

export type ForkServiceSend = {
  asService: boolean
  /** Spread into the send params after `subject`. */
  params: { serviceName?: string; replyTo?: string; replyChat?: string }
}

export function forkServiceSend(
  flags: Map<string, string | boolean>,
  to: string | undefined,
  type: string | undefined
): ForkServiceSend {
  const asService = flags.has('as-service')
  if (asService) {
    assertServiceSend(flags, to, type)
  }
  const serviceName = getOptionalStringFlag(flags, 'service-name')
  if (serviceName !== undefined && !asService) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--service-name names a service sending with --as-service; an agent is named by its own chat. Nothing was sent.'
    )
  }
  const replyTo = getOptionalStringFlag(flags, 'reply-to')
  const replyChat = getOptionalStringFlag(flags, 'reply-chat')
  if ((replyTo !== undefined || replyChat !== undefined) && !asService) {
    throw new RuntimeClientError(
      'invalid_argument',
      "--reply-to and --reply-chat route a service's answer, with --as-service; an agent's answer already comes back to its own chat. Nothing was sent."
    )
  }
  return {
    asService,
    params: {
      ...(serviceName !== undefined ? { serviceName } : {}),
      ...(replyTo !== undefined ? { replyTo } : {}),
      ...(replyChat !== undefined ? { replyChat } : {})
    }
  }
}
