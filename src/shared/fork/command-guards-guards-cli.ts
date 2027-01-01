// BAD-1443 (FORK.md "Owner-only actions need a person"): `orca guards resume|cap|automation-cap|wake-limit`
// lift a guard pause or set a spend cap, which is the owner's; the host also asks the person when an
// agent's call gets past this. `orca guards list` stays open.
import type { CommandGuardVerdict } from './command-guards-rules'
import { pairDeviceVerdict } from './command-guards-pair-device'

const OWNER_VERBS = new Set(['resume', 'cap', 'automation-cap', 'wake-limit'])

const BACKUP_OWNER_VERBS: Readonly<Record<string, string | undefined>> = {
  on: 'says where copies of the chats go',
  off: 'stops the backup',
  key: 'shows or changes the key of the backups',
  restore: 'replaces the chats, bots and settings of this computer'
}

const HELP_FLAGS: ReadonlySet<string> = new Set(['--help', '-h'])

/** The settings an agent's `orca settings set|reset|import` may not name: the command guards, the
 *  computer-use own-window switch, and (BAD-1475) the agent hooks switches, which remove the hook
 *  server the command guards of new terminals answer from. */
export const GUARD_SETTING_ARG =
  /^forkCommandGuard|^forkComputerUse|^agentStatusHooksEnabled|^disabledTuiAgents/i

const onlyHelp = (args: readonly string[]): boolean =>
  args.length > 0 && args.every((arg) => arg === '--help' || arg === '-h')

/** The guard-config refusal for an owner-only `orca guards` verb, or null for any other command. */
export function guardsCliVerdict(
  args: readonly string[],
  words: readonly string[]
): CommandGuardVerdict | null {
  const verb = words[1]
  if (
    words[0] !== 'guards' ||
    verb === undefined ||
    !OWNER_VERBS.has(verb) ||
    onlyHelp(args.slice(args.indexOf(verb) + 1))
  ) {
    return null
  }
  const what =
    verb === 'resume'
      ? 'lifts a guard pause'
      : verb === 'wake-limit'
        ? 'changes a wake limit'
        : 'changes a spend cap'
  return {
    allowed: false,
    rule: 'guard-config',
    reason: `orca guards ${verb} ${what}, which only the user may do. Ask the user to run it in their own terminal.`
  }
}

/** BAD-1479: `orca bot set --pause|--resume` drops a bot's unread requests or releases its held mail. */
export function botPauseVerdict(
  args: readonly string[],
  words: readonly string[]
): CommandGuardVerdict | null {
  const flag = args.find((arg) => arg === '--pause' || arg === '--resume')
  if (words[0] !== 'bot' || words[1] !== 'set' || flag === undefined || args.includes('--help')) {
    return null
  }
  const what =
    flag === '--resume' ? 'resumes a paused bot' : 'pauses a bot and drops its unread requests'
  return {
    allowed: false,
    rule: 'guard-config',
    reason: `orca bot set ${flag} ${what}, which only the user may do. Ask the user to choose ${flag === '--resume' ? 'Resume bot' : 'Pause bot'} on its row in Orca.`
  }
}

/** BAD-1475: `orca agent hooks off` removes the hook server new terminals get their command guards from. */
export function agentHooksOffVerdict(
  args: readonly string[],
  words: readonly string[]
): CommandGuardVerdict | null {
  if (
    words[0] !== 'agent' ||
    words[1] !== 'hooks' ||
    words[2] !== 'off' ||
    onlyHelp(args.slice(args.indexOf('off') + 1))
  ) {
    return null
  }
  return {
    allowed: false,
    rule: 'guard-config',
    reason:
      'orca agent hooks off switches off the agent hooks, and with them the command guards of new terminals, which only the user may do. Ask the user to run it in their own terminal.'
  }
}

/** BAD-1484: `orca inbox pause --resume` lifts a guard pause when the row is a guard's. */
export function inboxResumeVerdict(
  args: readonly string[],
  words: readonly string[]
): CommandGuardVerdict | null {
  if (words[0] !== 'inbox' || words[1] !== 'pause' || !args.includes('--resume')) {
    return null
  }
  if (args.includes('--help') || args.includes('-h')) {
    return null
  }
  return {
    allowed: false,
    rule: 'guard-config',
    reason:
      'orca inbox pause --resume can lift a guard pause, which only the user may do. Ask the user to choose Resume on its row in the Decision inbox, or to run it in their own terminal.'
  }
}

/** BAD-2358: where the backup of Orca's state goes, its key, and putting one in place. */
export function backupVerdict(
  args: readonly string[],
  words: readonly string[]
): CommandGuardVerdict | null {
  const verb = words[1]
  const what = verb === undefined ? undefined : BACKUP_OWNER_VERBS[verb]
  if (words[0] !== 'backup' || what === undefined || args.some((arg) => HELP_FLAGS.has(arg))) {
    return null
  }
  return {
    allowed: false,
    rule: 'guard-config',
    reason: `orca backup ${verb} ${what}, which only the user may do. Ask the user to run it in their own terminal.`
  }
}

/** The owner's `orca` commands an agent may not run: these guards verbs, a bot's pause, hooks off, a guard row's inbox resume (BAD-1484), a backup's restore (BAD-2358), then pairing (BAD-1374). */
export function ownerCommandVerdict(
  args: readonly string[],
  words: readonly string[]
): CommandGuardVerdict | null {
  return (
    guardsCliVerdict(args, words) ??
    botPauseVerdict(args, words) ??
    agentHooksOffVerdict(args, words) ??
    inboxResumeVerdict(args, words) ??
    backupVerdict(args, words) ??
    pairDeviceVerdict(args, words)
  )
}
