// BAD-1230: the one line typed into a restored pane's shell for an announced resume command. Each
// argv element is one single-quoted word, so the shell expands nothing in it; `command` skips shell
// functions and aliases, so the program found on PATH (or the absolute path) is what runs.
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { hasUnsafeShellCharacters } from '../../../shared/fork/shell-fence'

const PLAIN_WORD = /^[A-Za-z0-9_./-]+$/
/** The whole typed line, cd included. */
export const PROGRAM_RESUME_MAX_LINE_BYTES = 1024

/** Programs that run whatever their arguments say (shells, interpreters, wrappers): a yes for one
 *  of them is a yes for anything, so none is ever offered. Matched by base name. */
const RUNS_ANYTHING = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ksh',
  'mksh',
  'tcsh',
  'csh',
  'node',
  'deno',
  'bun',
  'perl',
  'ruby',
  'php',
  'lua',
  'env',
  'xargs',
  'sudo',
  'doas',
  'su',
  'nohup',
  'time',
  'nice',
  'ionice',
  'timeout',
  'setsid',
  'stdbuf',
  'pkexec',
  'runuser',
  'busybox',
  'exec',
  'eval',
  'source',
  'command',
  'builtin'
])
const RUNS_ANYTHING_PREFIX = /^(?:python|pypy|perl|ruby|php|lua|node)[0-9.]*w?$/

/** Shell builtins and keywords: `command` still runs a builtin, and a keyword is never a program.
 *  Matched exactly, since a path such as /bin/kill is a program. */
const SHELL_WORDS = new Set([
  '.',
  ':',
  '[',
  '[[',
  ']]',
  '{',
  '}',
  '!',
  'alias',
  'autoload',
  'bg',
  'bind',
  'break',
  'builtin',
  'caller',
  'case',
  'cd',
  'command',
  'compgen',
  'complete',
  'continue',
  'coproc',
  'declare',
  'dirs',
  'disown',
  'do',
  'done',
  'echo',
  'elif',
  'else',
  'emulate',
  'enable',
  'esac',
  'eval',
  'exec',
  'exit',
  'export',
  'false',
  'fc',
  'fg',
  'fi',
  'for',
  'function',
  'functions',
  'getopts',
  'hash',
  'history',
  'if',
  'in',
  'jobs',
  'kill',
  'let',
  'local',
  'logout',
  'mapfile',
  'noglob',
  'popd',
  'printf',
  'pushd',
  'pwd',
  'read',
  'readarray',
  'readonly',
  'repeat',
  'return',
  'select',
  'set',
  'setopt',
  'shift',
  'shopt',
  'source',
  'suspend',
  'test',
  'then',
  'time',
  'times',
  'trap',
  'true',
  'type',
  'typeset',
  'ulimit',
  'umask',
  'unalias',
  'unset',
  'unsetopt',
  'until',
  'wait',
  'whence',
  'while',
  'zmodload'
])

function quoteWord(word: string): string {
  return PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`
}

/** A shell word, builtin, interpreter or exec wrapper as argv[0]: never offered or remembered. */
export function isProgramResumeRefusedExecutable(executable: string): boolean {
  if (SHELL_WORDS.has(executable)) {
    return true
  }
  const name = basename(executable)
  return RUNS_ANYTHING.has(name) || RUNS_ANYTHING_PREFIX.test(name)
}

/** Null for a command this line cannot carry exactly: a backslash (fish reads it inside single
 *  quotes, and Windows shells quote another way), a control, bidi or invisible character a person
 *  could not read in the confirm, a refused argv[0], or a line over 1 KB. */
export function programResumeLine(argv: readonly string[], cwd: string | null): string | null {
  const words = cwd === null ? argv : [...argv, cwd]
  if (argv.length === 0 || words.some((w) => w.includes('\\') || hasUnsafeShellCharacters(w))) {
    return null
  }
  if (isProgramResumeRefusedExecutable(argv[0])) {
    return null
  }
  const run = ['command', ...argv.map(quoteWord)].join(' ')
  // A cwd that is gone fails the cd, so the program does not start somewhere else.
  const line = cwd === null ? run : `cd ${quoteWord(cwd)} && ${run}`
  return Buffer.byteLength(line, 'utf8') > PROGRAM_RESUME_MAX_LINE_BYTES ? null : line
}

export type ProgramResumeTrust = { executable: string; argsSha256: string; cwd: string | null }

/** What a person's yes is remembered by: the executable as announced, its other arguments (as a
 *  hash) and its cwd. Any difference asks again. */
export function programResumeTrust(
  argv: readonly string[],
  cwd: string | null
): ProgramResumeTrust {
  const argsSha256 = createHash('sha256')
    .update(JSON.stringify(argv.slice(1)))
    .digest('hex')
  return { executable: argv[0], argsSha256, cwd }
}

export function sameProgramResumeTrust(a: ProgramResumeTrust, b: ProgramResumeTrust): boolean {
  return a.executable === b.executable && a.argsSha256 === b.argsSha256 && a.cwd === b.cwd
}
