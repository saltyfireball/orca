// BAD-1861 (FORK.md "An ordinary chat sets a saved wait"): `orca automations create --once --by
// <time>` with no --bot, from an agent chat, saves a one-time wait the host keeps and runs in this
// chat at that time. It runs on this chat's agent in this chat, so the flags that pick another
// target, agent or schedule are refused.
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationOnce } from '../../shared/automation-once'
import { FORK_CHAT_WAIT_CREATE_METHOD } from '../../shared/fork/chat-waits'
import type { HandlerContext } from '../dispatch/dispatch'
import { getPromptFlag, getRequiredStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'

/** What getBotTargetFlags answers for a chat's wait, in place of a bot target. */
export type ForkChatWaitTarget = { forkChatWait: true }

const NOT_FOR_CHAT_WAIT = [
  'bot',
  'on',
  'runs-in',
  'results-to',
  'item',
  'trigger',
  'schedule',
  'provider',
  'agent',
  'model',
  'effort',
  'repo',
  'workspace',
  'project',
  'host',
  'project-host-setup',
  'workspace-mode',
  'precheck',
  'profile',
  'busy-chat',
  'owner-token-file'
]

/** A chat's wait: --once with no --bot. Null when the create asks for anything else. */
export function forkChatWaitTarget(
  flags: HandlerContext['flags'],
  once: AutomationOnce | undefined
): ForkChatWaitTarget | null {
  if (!once || flags.has('bot') || flags.has('on')) {
    return null
  }
  if (once.by === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--once without --bot wakes this chat at its --by time, so it needs --by <ISO time>; to wait for an event, give the wait to a bot with --bot <name>.'
    )
  }
  const refused = NOT_FOR_CHAT_WAIT.filter((flag) => flags.has(flag))
  if (refused.length > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${refused.map((flag) => `--${flag}`).join(', ')} does not apply to a chat's wait: --once without --bot runs once, in this chat, on its agent. Leave it out, or give the wait to a bot with --bot <name>.`
    )
  }
  if (!callerChat().callerSessionId) {
    throw new RuntimeClientError(
      'invalid_argument',
      "--once without --bot wakes the chat that made it: run it from an agent's chat in Orca, or give the wait to a bot with --bot <name>."
    )
  }
  return { forkChatWait: true }
}

/** Saves the chat's wait on this chat's host. */
export function forkCreateChatWait(
  client: HandlerContext['client'],
  flags: HandlerContext['flags'],
  once: AutomationOnce
) {
  if (client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      "A chat's wait runs in this chat, on this computer's Orca: leave out --environment and --pairing-code."
    )
  }
  return client.call<{ automation: Automation }>(FORK_CHAT_WAIT_CREATE_METHOD, {
    name: getRequiredStringFlag(flags, 'name'),
    prompt: getPromptFlag(flags),
    by: once.by,
    ...callerChat()
  })
}

const CHAT_WAIT_NOTE =
  "From an agent's chat in Orca, --once --by <ISO time> with no --bot saves a wait for this chat: Orca keeps it through a restart or an update and, at that time, sends --prompt into this chat on its agent (behind a running turn, if one is), shown as the wait's run. If the chat was closed by then the wait reports that and starts no new chat. It runs once and is then deleted; the chat's saved card has Stop, or `orca automations remove <id>`. Pause all and the spend caps hold it like any automation."

/** The chat wait's note on `orca automations create`. */
export function withForkChatWaitNote<S extends { path: string[]; notes?: string[] }>(
  specs: S[]
): S[] {
  return specs.map((spec) =>
    spec.path.join(' ') === 'automations create'
      ? { ...spec, notes: [...(spec.notes ?? []), CHAT_WAIT_NOTE] }
      : spec
  )
}
