// Automation makers (BAD-1129, FORK.md): `automations create|edit --owner-token-file <path>` saves the
// automation as made through the owner token, so its runs read as your owner's token's, not an agent's.
import type { CommandSpec } from '../discovery/command-spec'
import type { HandlerContext } from '../dispatch/dispatch'
import { readOwnerToken } from './bot-item-answer'

const FLAG = 'owner-token-file'
const PATHS = ['automations create', 'automations edit']
// BAD-1858: the doors of the maker rule, for an owner's launchd, systemd or cron job.
const CHANGE_PATHS = ['automations remove', 'automations run', 'automations cancel-run']
const NOTE =
  "--owner-token-file <path> (mode 600) saves the automation as made through the owner token; each run then says so. Without it, an agent's or a script's automation reads to the bot as not its owner's words."
const CHANGE_NOTE =
  "--owner-token-file <path> (mode 600) acts as the owner's token. A launchd, systemd or cron job reads as detached from any terminal, so without it the change waits for a person like an agent's when the automation is not its own."

/** The owner token param when the flag is given; nothing otherwise (the env is never read here). */
export async function forkAutomationOwnerTokenParam(
  flags: HandlerContext['flags'],
  cwd: string
): Promise<{ ownerToken?: string }> {
  return flags.has(FLAG) ? { ownerToken: await readOwnerToken(flags, cwd, {}) } : {}
}

export function withForkAutomationOwnerTokenFlag(specs: CommandSpec[]): CommandSpec[] {
  return specs.map((spec) => {
    const path = spec.path.join(' ')
    const note = PATHS.includes(path) ? NOTE : CHANGE_PATHS.includes(path) ? CHANGE_NOTE : null
    return note
      ? {
          ...spec,
          usage: spec.usage.replace(/ \[--json\]$/, ` [--${FLAG} <path>] [--json]`),
          allowedFlags: [...spec.allowedFlags, FLAG],
          notes: [...(spec.notes ?? []), note]
        }
      : spec
  })
}
