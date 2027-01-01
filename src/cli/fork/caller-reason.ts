// BAD-1746 (FORK.md "Person-approval questions say who, what and why"): `--reason <text>` on a
// command that can wait for a person's yes. The host shows it in the question as the agent's own
// words (plain, capped); it never changes the answer.
import { getOptionalStringFlag } from '../arguments/flags'
import type { ForkFlagHelpLine } from './fork-flag-help-line'
import { PAIRING_PERSON_REASON_WIRE_MAX_LENGTH } from '../../shared/fork/pairing-person-ask-text'
import { pairingCallerReport, type PairingCallerReport } from '../../shared/fork/pairing-person'

export const CALLER_REASON_FLAG = 'reason'

export const CALLER_REASON_FLAG_HELP: ForkFlagHelpLine = [
  '<text>',
  "Why you ask, shown to the person in Orca's approval question as your own words (plain text, the first 300 characters); it never changes the answer"
]

/** The params field for `--reason`; none when the flag is absent, so an older host is unchanged. */
export function forkCallerReason(flags: Map<string, string | boolean>): { callerReason?: string } {
  const reason = getOptionalStringFlag(flags, CALLER_REASON_FLAG)?.trim()
  return reason ? { callerReason: reason.slice(0, PAIRING_PERSON_REASON_WIRE_MAX_LENGTH) } : {}
}

/** The commands that take `--reason`: each can wait for a person's yes when an agent runs it. */
export const CALLER_REASON_COMMANDS: ReadonlySet<string> = new Set([
  'agent restart',
  'guards resume',
  'guards cap',
  'guards automation-cap',
  'guards wake-limit',
  'devices approve',
  'devices deny',
  'devices revoke',
  'devices keep',
  'devices reset-bot-homes',
  'backup on',
  'backup off',
  'backup now',
  'backup key',
  'resume-all',
  'command-guards allow',
  'command-guards disallow',
  'servers update',
  'servers rollback',
  'worktree move',
  'babysit',
  'babysit stop',
  'settings set',
  'settings reset',
  'settings apply',
  'bot set',
  // BAD-1823: upstream's commands for a server this computer deployed over SSH.
  'environment update',
  'environment rollback',
  'environment recover',
  'environment stop',
  'environment forget',
  // BAD-1999: revoking a Blackfish Cloud invite signs the person out everywhere.
  'cloud invite revoke',
  // BAD-2053: the program a custom ACP agent's chats and bots run, and its env.
  'agent custom add',
  'agent custom env set',
  'agent custom env unset'
])

/** What a person-gated command sends: BAD-1374's caller report and the `--reason`. */
export function forkCliCallerReport(flags: Map<string, string | boolean>): PairingCallerReport {
  return { ...pairingCallerReport(process.env), ...forkCallerReason(flags) }
}
