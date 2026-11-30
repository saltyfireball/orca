// Automation makers (BAD-1129, FORK.md): `automations create|edit --owner-token-file <path>` saves the
// automation as made through the owner token, so its runs read as your owner's token's, not an agent's.
import type { CommandSpec } from '../discovery/command-spec'
import type { HandlerContext } from '../dispatch/dispatch'
import { readOwnerToken } from './bot-item-answer'

const FLAG = 'owner-token-file'
const PATHS = ['automations create', 'automations edit']
const NOTE =
  "--owner-token-file <path> (mode 600) saves the automation as made through the owner token; each run then says so. Without it, an agent's or a script's automation reads to the bot as not its owner's words."

/** The owner token param when the flag is given; nothing otherwise (the env is never read here). */
export async function forkAutomationOwnerTokenParam(
  flags: HandlerContext['flags'],
  cwd: string
): Promise<{ ownerToken?: string }> {
  return flags.has(FLAG) ? { ownerToken: await readOwnerToken(flags, cwd, {}) } : {}
}

export function withForkAutomationOwnerTokenFlag(specs: CommandSpec[]): CommandSpec[] {
  return specs.map((spec) =>
    PATHS.includes(spec.path.join(' '))
      ? {
          ...spec,
          usage: spec.usage.replace(/ \[--json\]$/, ` [--${FLAG} <path>] [--json]`),
          allowedFlags: [...spec.allowedFlags, FLAG],
          notes: [...(spec.notes ?? []), NOTE]
        }
      : spec
  )
}
