// Fork hooks for message-send-handler.ts (`orca orchestration send`). That upstream file sits at
// max-lines, so the service sender's flags are read in one call (BAD-1640):
// - `--as-service` (BAD-742): a service with no terminal sends with no sender, as the owner;
// - `--service-name` (BAD-1075): the name the card shows for the service;
// - `--reply-to` / `--reply-chat` (BAD-1093): the bot chat a service's answer goes to.
// Each of the last two is refused without `--as-service`, and nothing is sent.
import { getOptionalStringFlag } from '../arguments/flags'
import { assertServiceSend } from '../orchestration/identity/service-sender'
import { RuntimeClientError } from '../runtime/connection/types'
import { readForkResultFlag } from './result-schema-flag'
import { isBackgroundWakeSender } from '../../shared/orchestration/mailbox/background-wake-sender'

export type ForkServiceSend = {
  asService: boolean
  /** Spread into the send params after `subject`. */
  params: { serviceName?: string; replyTo?: string; replyChat?: string }
}

/** The sender: none for a service (BAD-742); else upstream's, a background job's wake keeping its
 *  declared name and anything else resolving the calling terminal. */
export async function forkSendFrom(
  service: ForkServiceSend,
  declared: string | undefined,
  resolveTerminal: () => Promise<string | undefined>
): Promise<string | undefined> {
  if (service.asService) {
    return undefined
  }
  return isBackgroundWakeSender(declared) ? declared : await resolveTerminal()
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

/**
 * The fork's send params in one spread: the service sender's names (BAD-742, BAD-1075, BAD-1093)
 * and `--result` / `--result-file` on a worker_done (BAD-816).
 */
export function forkSendParams(
  service: ForkServiceSend,
  flags: Map<string, string | boolean>,
  cwd: string,
  type: string | undefined
): ForkServiceSend['params'] & { forkResult?: string } {
  return { ...service.params, ...readForkResultFlag(flags, cwd, type) }
}
