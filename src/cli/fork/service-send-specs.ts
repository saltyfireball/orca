// BAD-742: `--as-service` on `orchestration send`, added to the stock spec without editing it.
// BAD-1075: `--service-name` names that service on the card the mail shows as.
import type { CommandSpec } from '../discovery/command-spec'

const NOTE =
  "--as-service (with --to bot:<name>) sends as a background service that has no terminal or chat of its own, as your owner, so no --from is needed. It is refused from inside an Orca terminal or chat, where mail carries that agent's identity."
const NAME_NOTE =
  "--service-name <name> (with --as-service) is the name the chat shows for the service; a bot's name on the receiving computer shows that bot with its avatar. Without it the chat shows the computer the mail came from."

export function withForkServiceSendFlag(specs: CommandSpec[]): CommandSpec[] {
  return specs.map((spec) =>
    spec.path.join(' ') === 'orchestration send'
      ? {
          ...spec,
          usage: spec.usage.replace(
            '[--from <handle>]',
            '[--from <handle> | --as-service [--service-name <name>]]'
          ),
          allowedFlags: [...spec.allowedFlags, 'as-service', 'service-name'],
          booleanFlags: [...(spec.booleanFlags ?? []), 'as-service'],
          notes: [...(spec.notes ?? []), NOTE, NAME_NOTE]
        }
      : spec
  )
}
