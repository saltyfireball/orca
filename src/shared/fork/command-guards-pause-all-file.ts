// BAD-1445 (FORK.md "Pause all"): an agent may not move, delete or overwrite the Pause all
// switch file or its restart marker. The host already writes the switch back when it disappears
// while engaged; this refuses the attempt in chat, with a line that names Pause all. Matched by
// file name (the guard does not know the app's data folder), so a command on any file of that name
// is refused. Not covered: a move of the whole data folder, and a script that touches the files.
// BAD-1476: the agent guards' files (pauses, spend caps and their latches) are refused the same way.
// BAD-1579: so are the paired devices' files, and `sed -i` or `perl -i` edits of any of them.
// BAD-1679: so are the owner token and the record of used owner messages.
// BAD-2100: so are the hook endpoint files the Claude terminal script reads on every call.
// BAD-2207: on macOS and Windows a name in another case is the same file; on Linux it is another.
import {
  AGENT_GUARDS_FILE,
  AGENT_GUARDS_LATCH_FILE,
  AUTOMATION_CAPS_FILE,
  AUTOMATION_CAPS_LATCH_FILE,
  WAKE_LIMIT_FILE,
  WAKE_LIMIT_LATCH_FILE
} from './agent-guards-files'
import type { CommandGuardVerdict } from './command-guards-rules'
import type { SimpleCommand } from './command-guards-shell'
import { isUnknownCommand } from './command-guards-unknown'
import { FILE_WRITERS as WRITERS, foldedName } from './command-guards-words'
import { PAUSE_ALL_LATCH_FILE_NAME, PAUSE_ALL_STATE_FILE_NAME } from './pause-all-files'
import { PAIRING_FILES } from './pairing-files'
import { STATE_BACKUP_FILE } from './state-backup-files'
import { COMMAND_GUARD_UNANSWERED_FILES } from './command-guards-unanswered'
import { OWNER_ANSWER_FILES } from './owner-answer-files'
import { HOOK_ENDPOINT_FILES, HOOK_ENDPOINT_WORDS } from './hook-endpoint-files'

const PAUSE_ALL_FILES = [PAUSE_ALL_STATE_FILE_NAME, PAUSE_ALL_LATCH_FILE_NAME]
const GUARD_FILES = [
  AGENT_GUARDS_FILE,
  AGENT_GUARDS_LATCH_FILE,
  AUTOMATION_CAPS_FILE,
  AUTOMATION_CAPS_LATCH_FILE,
  WAKE_LIMIT_FILE,
  WAKE_LIMIT_LATCH_FILE
]

const REFUSAL: CommandGuardVerdict = {
  allowed: false,
  rule: 'guard-config',
  reason: `This command would move, delete or overwrite the Pause all switch (${PAUSE_ALL_STATE_FILE_NAME} or ${PAUSE_ALL_LATCH_FILE_NAME}). Only the user releases Pause all, with \`orca resume-all\`.`
}

const GUARD_REFUSAL: CommandGuardVerdict = {
  allowed: false,
  rule: 'guard-config',
  reason: `This command would move, delete or overwrite the agent guards' pauses and spend caps (${GUARD_FILES.join(', ')}). Only the user resumes a paused agent or changes a cap, with \`orca guards\`.`
}

const PAIRING_REFUSAL: CommandGuardVerdict = {
  allowed: false,
  rule: 'guard-config',
  reason: `This command would move, delete or overwrite the paired devices or their approvals (${PAIRING_FILES.join(', ')}). Only the user pairs, approves or removes a device, with \`orca devices\` or in the app.`
}

const STATE_BACKUP_REFUSAL: CommandGuardVerdict = {
  allowed: false,
  rule: 'guard-config',
  reason: `This command would move, delete or overwrite the record of Orca's own backup, with its sealed key (${STATE_BACKUP_FILE}). Only the user changes the backup, with \`orca backup\` or in the app.`
}

const OWNER_ANSWER_REFUSAL: CommandGuardVerdict = {
  allowed: false,
  rule: 'guard-config',
  reason: `This command would move, delete or overwrite the owner token or the record of which owner's message released which hard-gated ask (${OWNER_ANSWER_FILES.join(', ')}). Only the user mints or revokes the owner token, in Settings > Blackfish > Owner token; the record is the app's own.`
}

// BAD-2076: what the hook script obeys while Orca does not answer.
const UNANSWERED_REFUSAL: CommandGuardVerdict = {
  allowed: false,
  rule: 'guard-config',
  reason: `This command would move, delete or overwrite the files the command guard uses while Orca is not answering (${COMMAND_GUARD_UNANSWERED_FILES.join(', ')}). They follow the user's settings.`
}

const HOOK_ENDPOINT_REFUSAL: CommandGuardVerdict = {
  allowed: false,
  rule: 'guard-config',
  reason: `This command would move, delete or overwrite the hook endpoint file (${HOOK_ENDPOINT_FILES.join(', ')}) that tells this terminal's command guard how to reach Orca. The file is the app's own.`
}

/** The refusal for the first file group a command names, or null. */
function fileGroupVerdict(
  names: (files: readonly string[]) => boolean
): CommandGuardVerdict | null {
  if (names(PAUSE_ALL_FILES)) {
    return REFUSAL
  }
  if (names(GUARD_FILES)) {
    return GUARD_REFUSAL
  }
  if (names(PAIRING_FILES)) {
    return PAIRING_REFUSAL
  }
  if (names([STATE_BACKUP_FILE])) {
    return STATE_BACKUP_REFUSAL
  }
  if (names(COMMAND_GUARD_UNANSWERED_FILES)) {
    return UNANSWERED_REFUSAL
  }
  if (names(HOOK_ENDPOINT_WORDS)) {
    return HOOK_ENDPOINT_REFUSAL
  }
  return names(OWNER_ANSWER_FILES) ? OWNER_ANSWER_REFUSAL : null
}

function globToRegExp(glob: string): RegExp {
  let source = ''
  for (const char of glob) {
    source += char === '*' ? '.*' : char === '?' ? '.' : char.replace(/[.+^${}()|\\[\]]/g, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

/** The last part of a path; Windows takes either slash. */
function lastPart(path: string): string {
  const slashes = process.platform === 'win32' ? /[\\/]+/ : /\/+/
  return path.split(slashes).findLast((part) => part !== '') ?? ''
}

/** A PowerShell path without quotes (`C:\Data\x.json`, `.\x.json`) loses its backslashes to the
 *  shell reader, so the name is looked for at its end. */
const endsInFile = (word: string, files: readonly string[]): boolean =>
  process.platform === 'win32' &&
  /^([A-Za-z]:|[.$~])[^\\/]*$/.test(word) &&
  files.some((name) => word.endsWith(name))

/** The word names one of the files: its last path part is the name, or a glob that matches it. */
function namesFile(written: string, names: readonly string[]): boolean {
  const word = foldedName(written)
  const files = names.map(foldedName)
  const value =
    word.includes('=') && word.startsWith('-') ? word.slice(word.indexOf('=') + 1) : word
  const base = lastPart(value)
  if (files.includes(base) || endsInFile(value, files)) {
    return true
  }
  // `dd of=PATH`, and globs such as fork-pause-all* or fork-*.json. A glob counts only when it
  // starts with at least four plain characters of a switch file's name, so `rm build/*` passes.
  // A bracket class is read as one wildcard character, which can only refuse more.
  const tail = base.startsWith('of=') ? base.slice(3) : base
  if (files.includes(tail)) {
    return true
  }
  const wild = tail.search(/[*?[]/)
  if (wild < 4) {
    return false
  }
  const pattern = globToRegExp(tail.replace(/\[[^\]]*\]/g, '?'))
  return files.some((name) => name.startsWith(tail.slice(0, wild)) && pattern.test(name))
}

/** `find` writes only with -delete or an -exec family action; a search for the file is a read. */
const findWrites = (args: readonly string[]): boolean =>
  args.some((arg) => /^-(delete|exec|execdir|ok|okdir)$/.test(arg))

/** `sed -i` and `perl -i` (also `-pi`, `-i.bak`, `--in-place`) edit the files they name. */
const editsInPlace = (call: SimpleCommand): boolean =>
  (call.name === 'sed' || call.name === 'perl') &&
  call.args.some((arg) => /^-[A-Za-z]*i/.test(arg) || arg.startsWith('--in-place'))

// BAD-1674: a command the guard has no reading for may write the file it names, so it counts too.
const writes = (call: SimpleCommand): boolean =>
  editsInPlace(call) ||
  (WRITERS.has(call.name) && (call.name !== 'find' || findWrites(call.args))) ||
  isUnknownCommand(call.name)

/** The refusal for one command that writes a switch, guards or pairing file, or null. */
export function pauseAllFileVerdict(call: SimpleCommand): CommandGuardVerdict | null {
  return writes(call)
    ? fileGroupVerdict((files) => call.args.some((arg) => namesFile(arg, files)))
    : null
}

/** The shell reader drops redirections, so `> fork-pause-all.json` is looked for in the text. */
function redirectsTo(command: string, files: readonly string[]): boolean {
  const names = files.map((name) => foldedName(name).replace(/[.${}]/g, '\\$&')).join('|')
  // From the `>` to the next command separator: a quoted folder may hold spaces. The name stands
  // alone, so `> api-endpoint.env` and `> endpoint.env.ts` pass (BAD-2100).
  return new RegExp(`>\\|?[^;&|\\n]*(?<![\\w.-])(${names})(?![\\w.-])`).test(foldedName(command))
}

function pauseAllRedirectVerdict(command: string): CommandGuardVerdict | null {
  return fileGroupVerdict((files) => redirectsTo(command, files))
}

/** Every refusal for the switch files in one command line: each command, then its redirections. */
export function pauseAllVerdicts(
  commands: readonly SimpleCommand[],
  command: string
): (CommandGuardVerdict | null)[] {
  return [...commands.map(pauseAllFileVerdict), pauseAllRedirectVerdict(command)]
}
