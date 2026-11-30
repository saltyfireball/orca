// BAD-742: `--as-service` on `orchestration send`, added to the stock spec without editing it.
// BAD-1075: `--service-name` names that service on the card the mail shows as.
// BAD-1093: `--reply-to` and `--reply-chat` name the bot chat a service's answer goes to.
// BAD-1222: a service mails a worker too, by --to dispatch:<id> or --to orca_session_id:<id> [--on <server>].
import type { CommandSpec } from '../discovery/command-spec'

const NOTE =
  "--as-service (with --to bot:<name>, dispatch:<id> or orca_session_id:<id>) sends as a background service that has no terminal or chat of its own, as your owner, so no --from is needed. It is refused from inside an Orca terminal or chat, where mail carries that agent's identity."
const NAME_NOTE =
  "--service-name <name> (with --as-service) is the name the chat shows for the service; a bot's name on the receiving computer shows that bot with its avatar. Without it the chat shows the computer the mail came from."

const REPLY_NOTE =
  "--reply-to bot:<name> [--reply-chat <id>] (with --as-service and --type question or handoff) mails the answer, from orchestration reply or a custom agent's final message, into that bot's chat (its Home Chat without --reply-chat), from the bot that answered; a worker's answer to a service's mail (--to dispatch:<id> or orca_session_id:<id>) goes there the same way. With --on <server> (--to orca_session_id:<id> only) --reply-to is required: the answer comes back from that server into the bot's chat. Without it a service has no mailbox, so the answering bot is told no one reads its reply."

export function withForkServiceSendFlag(specs: CommandSpec[]): CommandSpec[] {
  return specs.map((spec) =>
    spec.path.join(' ') === 'orchestration send'
      ? {
          ...spec,
          usage: spec.usage.replace(
            '[--from <handle>]',
            '[--from <handle> | --as-service [--service-name <name>] [--reply-to bot:<name> [--reply-chat <id>]]]'
          ),
          allowedFlags: [
            ...spec.allowedFlags,
            'as-service',
            'service-name',
            'reply-to',
            'reply-chat'
          ],
          booleanFlags: [...(spec.booleanFlags ?? []), 'as-service'],
          notes: [...(spec.notes ?? []), NOTE, NAME_NOTE, REPLY_NOTE]
        }
      : spec
  )
}
