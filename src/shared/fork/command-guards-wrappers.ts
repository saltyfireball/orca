// Command guards (FORK.md, BAD-686, BAD-1391): how the shell reader looks through the commands that
// run another command. Argument wrappers (sudo, env, flock, prlimit, unbuffer, screen) give the words
// of the command they run; text runners (a shell's -c, env -S, flock -c, tmux, screen -X stuff) give
// shell text the reader reads as a script; a wrapper whose inner command cannot be found says so
// (`unread`), so the unreadable-command rule answers instead of an allow.

import type { ContainerRead } from './command-guards-containers'
import { scanOptions, type OptionScan } from './command-guards-options'
import { RUNNERS } from './command-guards-runners'
import { laterCommands } from './command-guards-unknown'
import { WRAPPER_OPTIONS, afterOptions, readWrapperOptions } from './command-guards-wrapper-options'
import {
  ASSIGNMENT,
  NEXT_WORD_SHELLS,
  POSIX_SHELLS,
  baseName,
  plainName
} from './command-guards-words'

export type Unwrapped = {
  words: string[]
  /** The arguments also come from standard input (xargs), so the paths are unknown. */
  stdinArgs: boolean
  /** Shell text the wrapper runs: read it as commands. */
  scripts: string[]
  /** Why the command a wrapper runs could not be found; null when it could. */
  unread: string | null
  /** BAD-1622: a runner moved the working directory (runuser -l, pnpm -r), so it is unknown. */
  cwdUnknown?: boolean
  /** BAD-2252: the folders env -C and sudo -D start the command in, each seen from the one before. */
  chdir?: string[]
  /** BAD-1723: the command runs in a container that sees these host folders. */
  container?: ContainerRead
} | null

const quote = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`

const POSIX_SHELL_SET = new Set(POSIX_SHELLS)
const SHELL_LONG_VALUES = new Set(['--rcfile', '--init-file', '--emulate'])
const FISH_LONG_VALUES = new Set([
  '--command',
  '--init-command',
  '--debug',
  '--debug-output',
  '--profile',
  '--profile-startup',
  '--features'
])
const FISH_SCRIPTS = new Set(['c', 'C', '--command', '--init-command'])

/** The shell text a shell runs from its arguments (`bash -c -x 'cmd'`, `fish -c 'cmd'`); [] for none. */
export function shellScripts(name: string, args: readonly string[]): string[] {
  const words = [name, ...args]
  if (POSIX_SHELL_SET.has(name)) {
    const scan = scanOptions(words, 1, 'oO', SHELL_LONG_VALUES, {
      plus: true,
      shellValues: true
    })
    const script = words[scan.operand]
    return scan.flags.includes('c') && script !== undefined ? [script] : []
  }
  if (!NEXT_WORD_SHELLS.includes(name)) {
    return []
  }
  const scan = scanOptions(words, 1, 'cCdo', FISH_LONG_VALUES)
  const scripts = scan.values.filter(([key]) => FISH_SCRIPTS.has(key)).map(([, value]) => value)
  // csh and tcsh: where a later operand is the script is not settled, so read it as well.
  const operand = words[scan.operand]
  return name !== 'fish' && scan.flags.includes('c') && operand !== undefined
    ? [...scripts, operand]
    : scripts
}

const TMUX_RUNS: Record<string, string> = {
  'new-session': 'cefFnstxy',
  new: 'cefFnstxy',
  'new-window': 'ceFnt',
  neww: 'ceFnt',
  'split-window': 'celtFp',
  splitw: 'celtFp',
  'respawn-pane': 'cet',
  respawnp: 'cet',
  'respawn-window': 'cet',
  respawnw: 'cet',
  'display-popup': 'bcdehsStTwxy',
  popup: 'bcdehsStTwxy',
  'pipe-pane': 't',
  pipep: 't'
}
const TMUX_INERT = new Set(
  (
    'attach-session attach a at list-sessions ls list-windows lsw list-panes lsp list-clients lsc ' +
    'kill-session kill-server kill-window killw kill-pane killp has-session has display-message ' +
    'display capture-pane capturep select-window selectw select-pane selectp detach-client detach ' +
    'rename-session rename rename-window renamew resize-pane resizep switch-client switchc wait-for ' +
    'wait start-server start show-options show show-environment showenv show-buffer showb ' +
    'save-buffer saveb list-keys lsk info'
  ).split(' ')
)
const TMUX_KEYS: Record<string, string> = {
  Enter: '\n',
  KPEnter: '\n',
  'C-m': '\n',
  'C-j': '\n'
}

/** The text `tmux send-keys` types: each argument as is, key names as what they type. */
function typedKeys(keys: readonly string[], literal: boolean): string {
  return keys
    .map((key) =>
      literal
        ? key
        : (TMUX_KEYS[key] ?? (key === 'Space' ? ' ' : /^[CM]-.$/.test(key) ? '\n' : key))
    )
    .join('')
}

/** What one tmux command line runs: its shell text, or why it could not be read. */
function tmuxCommand(words: readonly string[], out: Unread): void {
  const [sub = '', ...args] = words
  const operands = (letters: string): { scan: OptionScan; rest: string[] } => {
    const scan = scanOptions(args, 0, letters, new Set())
    return { scan, rest: args.slice(scan.operand) }
  }
  if (sub in TMUX_RUNS) {
    const { rest } = operands(TMUX_RUNS[sub])
    if (rest.length > 0) {
      out.scripts.push(rest.join(' '))
    }
  } else if (sub === 'run-shell' || sub === 'run') {
    const { scan, rest } = operands('cdt')
    if (rest.length > 0) {
      out.scripts.push(scan.flags.includes('C') ? `tmux ${rest.join(' ')}` : rest.join(' '))
    }
  } else if (sub === 'if-shell' || sub === 'if') {
    const { scan, rest } = operands('t')
    const [test, ...then] = rest
    if (test !== undefined && !scan.flags.includes('F')) {
      out.scripts.push(test)
    }
    out.scripts.push(...then.map((command) => `tmux ${command}`))
  } else if (sub === 'send-keys' || sub === 'send') {
    const { scan, rest } = operands('cNt')
    if (scan.flags.includes('H')) {
      out.unread ??= 'tmux send-keys -H types keys given as hex codes'
    } else if (!scan.flags.includes('X') && rest.length > 0) {
      out.scripts.push(typedKeys(rest, scan.flags.includes('l')))
    }
  } else if (sub !== '' && !TMUX_INERT.has(sub)) {
    out.unread ??= `tmux ${sub} may run commands the guard does not read`
  }
}

type Unread = { scripts: string[]; unread: string | null }

/** tmux: the global -c script and each `;`-separated command. */
function tmux(words: readonly string[]): Unread {
  const out: Unread = { scripts: [], unread: null }
  const scan = scanOptions(words, 1, 'cfLST', new Set())
  out.scripts.push(...scan.values.filter(([key]) => key === 'c').map(([, value]) => value))
  let command: string[] = []
  for (const word of [...words.slice(scan.operand), ';']) {
    if (word === ';') {
      tmuxCommand(command, out)
      command = []
    } else {
      command.push(word)
    }
  }
  return out
}

const SCREEN_ATTACH = /^-(ls|list|wipe|Q)$|^-[a-zA-Z]*[rRx]/
const SCREEN_INERT = new Set(['quit', 'kill', 'detach', 'hardcopy', 'select', 'title', 'info'])

/** screen: the command a new session runs, or what -X sends to a running one. */
function screen(words: readonly string[]): { words: string[] } | Unread {
  let i = 1
  while (i < words.length && words[i].startsWith('-')) {
    const word = words[i]
    if (word === '-X') {
      const [command = '', ...rest] = words.slice(i + 1)
      if (command === 'stuff') {
        return {
          scripts: [rest.join(' ').replace(/\\n|\\r|\\015|\^M/g, '\n')],
          unread: null
        }
      }
      if (command === 'exec') {
        return {
          words: rest[0] && /^[.!:|]+$/.test(rest[0]) ? rest.slice(1) : rest
        }
      }
      if (command === 'screen') {
        return { words: ['screen', ...rest] }
      }
      // BAD-1480: an unread -X command is now refused, so the ones that run nothing pass.
      if (SCREEN_INERT.has(command)) {
        return { scripts: [], unread: null }
      }
      return {
        scripts: [],
        unread: `screen -X ${command} may run commands the guard does not read`
      }
    }
    if (word === '--') {
      i += 1
      break
    }
    if (SCREEN_ATTACH.test(word)) {
      return { scripts: [], unread: null }
    }
    i += word === '-Logfile' || /^-[a-zA-Z]*[cehpStTs]$/.test(word) ? 2 : 1
  }
  return { words: words.slice(i) }
}

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}'])

/** env: -S (--split-string) is a command line of its own, options included; else the words after.
 *  BAD-1480: its options come from the table, so -a/--argv0 NAME is not taken as the command. */
function env(input: string[]): string[] | Unread {
  // A lone `-` is -i, not the command.
  const words = input.filter((word, index) => index === 0 || word !== '-')
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.env)
  if (!('rest' in read)) {
    return read
  }
  const split = read.values.find(([key]) => key === 'S' || key === '--split-string')
  if (!split) {
    return read.rest
  }
  return {
    scripts: [['env', split[1].replace(/\\_/g, ' '), ...read.rest.map(quote)].join(' ')],
    unread: null
  }
}

/** flock [options] lock (command... | -c text); its options come from the table (BAD-1480). */
function flock(words: string[]): string[] | Unread {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.flock)
  if (!('rest' in read)) {
    return read
  }
  const given = read.values.find(([key]) => key === 'c' || key === '--command')
  if (given) {
    return { scripts: [given[1]], unread: null }
  }
  const after = read.rest.slice(1)
  return after[0] === '-c' || after[0] === '--command'
    ? { scripts: after.slice(1, 2), unread: null }
    : after
}

/** The option that names the folder a wrapper starts its command in (BAD-2252). */
const CHDIR_LETTER: Readonly<Record<string, string>> = { env: 'C', sudo: 'D' }

function chdirOf(name: string, words: string[]): string[] {
  const letter = CHDIR_LETTER[name]
  if (!letter) {
    return []
  }
  const read = readWrapperOptions(
    words.filter((word, index) => index === 0 || word !== '-'),
    WRAPPER_OPTIONS[name]
  )
  const given =
    'rest' in read ? read.values.filter(([key]) => key === letter || key === '--chdir') : []
  return given.slice(-1).map(([, value]) => value)
}

const MAX_WRAPPERS = 12
/** Wrappers read by their own code; the rest are in WRAPPER_OPTIONS. */
const WRAPPERS = new Set(['env', 'flock', 'screen', 'tmux'])

/** Looks through `sudo`, `env`, `xargs` and friends to the command they run. */
export function unwrap(input: string[], expand?: (word: string) => string[][]): Unwrapped {
  let words = input
  let stdinArgs = false
  let cwdUnknown = false
  const chdir: string[] = []
  let container: ContainerRead | undefined
  const done = (
    rest: Omit<NonNullable<Unwrapped>, 'stdinArgs' | 'cwdUnknown' | 'chdir' | 'container'>
  ): Unwrapped => ({
    ...rest,
    stdinArgs,
    ...(cwdUnknown ? { cwdUnknown } : {}),
    ...(chdir.length > 0 ? { chdir } : {}),
    ...(container ? { container } : {})
  })
  for (let count = 0; ; count += 1) {
    while (words.length > 0 && (ASSIGNMENT.test(words[0]) || KEYWORDS.has(words[0]))) {
      words = words.slice(1)
    }
    if (words.length === 0) {
      return null
    }
    const base = baseName(words[0])
    // BAD-1578, BAD-1622: Homebrew's gtimeout, genv and the rest are the GNU tools by another name.
    const name = plainName(base)
    if (
      !WRAPPERS.has(name) &&
      !Object.hasOwn(WRAPPER_OPTIONS, name) &&
      !Object.hasOwn(RUNNERS, name)
    ) {
      // BAD-1674: a command with no table reads its later deleters, writers and shells too.
      return done({ words, scripts: laterCommands(words, expand), unread: null })
    }
    if (count === MAX_WRAPPERS) {
      // BAD-1442: past the limit the command is not known, so say so (as the nesting limit does).
      return done({
        words,
        scripts: [],
        unread: `it nests more than ${MAX_WRAPPERS} wrappers`
      })
    }
    chdir.push(...chdirOf(name, words))
    let next: string[] | Unread | { words: string[] }
    if (name === 'env') {
      next = env(words)
    } else if (name === 'flock') {
      next = flock(words)
    } else if (name === 'screen') {
      next = screen(words)
    } else if (name === 'tmux') {
      next = tmux(words)
    } else if (Object.hasOwn(RUNNERS, name)) {
      const read = RUNNERS[name](words)
      // BAD-1622: npm, pnpm and bun run a command only through exec, x or dlx.
      if ('words' in read && read.words === words) {
        // BAD-1674: so does a package manager's own subcommand (pnpm NAME, yarn NAME runs a bin).
        return done({ words, scripts: laterCommands(words, expand), unread: null })
      }
      stdinArgs ||= 'stdinArgs' in read && read.stdinArgs
      cwdUnknown ||= read.cwdUnknown === true
      if (read.container && container) {
        // BAD-1723: the inner container's host folders are the outer container's paths.
        return done({ words, scripts: [], unread: 'it starts a container inside a container' })
      }
      container ??= read.container
      next =
        'words' in read ? { words: read.words } : { scripts: read.scripts, unread: read.unread }
    } else {
      stdinArgs ||= name === 'xargs'
      next = afterOptions(words, WRAPPER_OPTIONS[name])
      // timeout DURATION command
      next = name === 'timeout' && Array.isArray(next) ? next.slice(1) : next
    }
    if (Array.isArray(next)) {
      words = next
    } else if ('words' in next) {
      words = next.words
    } else {
      return done({ words, ...next })
    }
  }
}
