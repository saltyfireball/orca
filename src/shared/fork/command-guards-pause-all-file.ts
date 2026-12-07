// BAD-1445 (FORK.md "Pause all"): an agent may not move, delete or overwrite the Pause all
// switch file or its restart marker. The host already writes the switch back when it disappears
// while engaged; this refuses the attempt in chat, with a line that names Pause all. Matched by
// file name (the guard does not know the app's data folder), so a command on any file of that name
// is refused. Not covered: a move of the whole data folder, and a script that touches the files.
// BAD-1476: the agent guards' files (pauses, spend caps and their latches) are refused the same way.
import {
  AGENT_GUARDS_FILE,
  AGENT_GUARDS_LATCH_FILE,
  AUTOMATION_CAPS_FILE,
  AUTOMATION_CAPS_LATCH_FILE
} from './agent-guards-files'
import type { CommandGuardVerdict } from './command-guards-rules'
import type { SimpleCommand } from './command-guards-shell'
import { DELETERS } from './command-guards-words'
import { PAUSE_ALL_LATCH_FILE_NAME, PAUSE_ALL_STATE_FILE_NAME } from './pause-all-files'

const PAUSE_ALL_FILES = [PAUSE_ALL_STATE_FILE_NAME, PAUSE_ALL_LATCH_FILE_NAME]
const GUARD_FILES = [
  AGENT_GUARDS_FILE,
  AGENT_GUARDS_LATCH_FILE,
  AUTOMATION_CAPS_FILE,
  AUTOMATION_CAPS_LATCH_FILE
]

/** Commands that move, remove, replace or change a file named among their arguments. */
const WRITERS = new Set([
  ...DELETERS,
  'mv',
  'cp',
  'ln',
  'install',
  'rsync',
  'truncate',
  'tee',
  'dd',
  'chmod',
  'chown',
  'chflags',
  'find'
])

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

function globToRegExp(glob: string): RegExp {
  let source = ''
  for (const char of glob) {
    source += char === '*' ? '.*' : char === '?' ? '.' : char.replace(/[.+^${}()|\\[\]]/g, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

/** The word names one of the files: its last path part is the name, or a glob that matches it. */
function namesFile(word: string, files: readonly string[]): boolean {
  const value =
    word.includes('=') && word.startsWith('-') ? word.slice(word.indexOf('=') + 1) : word
  const base = value.replace(/\/+$/, '').split('/').pop() ?? ''
  if (files.includes(base)) {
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

/** The refusal for one command that writes a switch or guards file, or null. */
export function pauseAllFileVerdict(call: SimpleCommand): CommandGuardVerdict | null {
  if (!WRITERS.has(call.name) || (call.name === 'find' && !findWrites(call.args))) {
    return null
  }
  if (call.args.some((arg) => namesFile(arg, PAUSE_ALL_FILES))) {
    return REFUSAL
  }
  return call.args.some((arg) => namesFile(arg, GUARD_FILES)) ? GUARD_REFUSAL : null
}

/** The shell reader drops redirections, so `> fork-pause-all.json` is looked for in the text. */
function redirectsTo(command: string, files: readonly string[]): boolean {
  const names = files.map((name) => name.replace(/[.]/g, '\\.')).join('|')
  // From the `>` to the next command separator: a quoted folder may hold spaces.
  return new RegExp(`>\\|?[^;&|\\n]*(${names})`).test(command)
}

function pauseAllRedirectVerdict(command: string): CommandGuardVerdict | null {
  if (redirectsTo(command, PAUSE_ALL_FILES)) {
    return REFUSAL
  }
  return redirectsTo(command, GUARD_FILES) ? GUARD_REFUSAL : null
}

/** Every refusal for the switch files in one command line: each command, then its redirections. */
export function pauseAllVerdicts(
  commands: readonly SimpleCommand[],
  command: string
): (CommandGuardVerdict | null)[] {
  return [...commands.map(pauseAllFileVerdict), pauseAllRedirectVerdict(command)]
}
