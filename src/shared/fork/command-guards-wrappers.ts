// Command guards (FORK.md, BAD-686, BAD-1391): how the shell reader looks through the commands that
// run another command. Argument wrappers (sudo, env, flock, prlimit, unbuffer, screen) give the words
// of the command they run; text runners (a shell's -c, env -S, flock -c, tmux, screen -X stuff) give
// shell text the reader reads as a script; a wrapper whose inner command cannot be found says so
// (`unread`), so the unreadable-command rule answers instead of an allow.

import { scanOptions, type OptionScan } from './command-guards-options'
import { NEXT_WORD_SHELLS, POSIX_SHELLS, baseName } from './command-guards-words'

export type Unwrapped = {
  words: string[]
  /** The arguments also come from standard input (xargs), so the paths are unknown. */
  stdinArgs: boolean
  /** Shell text the wrapper runs: read it as commands. */
  scripts: string[]
  /** Why the command a wrapper runs could not be found; null when it could. */
  unread: string | null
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

const XARGS_WITH_VALUE = new Set(['-I', '-n', '-P', '-L', '-d', '-E', '-s', '-a'])
const SUDO_WITH_VALUE = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-R'])
const PLAIN_WRAPPERS = new Set([
  'command',
  'builtin',
  'exec',
  'nohup',
  'time',
  'setsid',
  'stdbuf',
  'caffeinate',
  'unbuffer',
  'busybox'
])
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}'])

function skipOptions(words: string[], withValue: ReadonlySet<string>): string[] {
  let i = 1
  while (i < words.length && words[i].startsWith('-') && words[i] !== '--') {
    i += withValue.has(words[i]) ? 2 : 1
  }
  return words.slice(i + (words[i] === '--' ? 1 : 0))
}

/** env: -S (--split-string) is a command line of its own, options included; else the words after. */
function env(input: string[]): string[] | Unread {
  // A lone `-` is -i, not the command.
  const words = input.filter((word, index) => index === 0 || word !== '-')
  const scan = scanOptions(words, 1, 'uCSP', new Set(['--unset', '--chdir', '--split-string']))
  const split = scan.values.find(([key]) => key === 'S' || key === '--split-string')
  if (!split) {
    return words.slice(scan.operand)
  }
  const rest = words.slice(scan.operand).map(quote)
  return {
    scripts: [['env', split[1].replace(/\\_/g, ' '), ...rest].join(' ')],
    unread: null
  }
}

/** flock [options] lock (command... | -c text). */
function flock(words: string[]): string[] | Unread {
  const scan = scanOptions(
    words,
    1,
    'wEc',
    new Set(['--wait', '--timeout', '--conflict-exit-code'])
  )
  const given = scan.values.find(([key]) => key === 'c' || key === '--command')
  const after = words.slice(scan.operand + 1)
  if (given) {
    return { scripts: [given[1]], unread: null }
  }
  return after[0] === '-c' || after[0] === '--command'
    ? { scripts: after.slice(1, 2), unread: null }
    : after
}

/** Looks through `sudo`, `env`, `xargs` and friends to the command they run. */
export function unwrap(input: string[]): Unwrapped {
  let words = input
  let stdinArgs = false
  for (let guard = 0; guard < 12; guard += 1) {
    while (words.length > 0 && (ASSIGNMENT.test(words[0]) || KEYWORDS.has(words[0]))) {
      words = words.slice(1)
    }
    if (words.length === 0) {
      return null
    }
    const name = baseName(words[0])
    let next: string[] | Unread | { words: string[] }
    if (name === 'sudo' || name === 'doas') {
      next = skipOptions(words, SUDO_WITH_VALUE)
    } else if (name === 'env') {
      next = env(words)
    } else if (name === 'xargs') {
      stdinArgs = true
      next = skipOptions(words, XARGS_WITH_VALUE)
    } else if (name === 'nice' || name === 'ionice') {
      next = skipOptions(words, new Set(['-n', '-c']))
    } else if (name === 'timeout') {
      next = skipOptions(words, new Set(['-s', '-k'])).slice(1)
    } else if (name === 'flock') {
      next = flock(words)
    } else if (name === 'prlimit') {
      next = words.slice(scanOptions(words, 1, 'po', new Set(['--pid', '--output'])).operand)
    } else if (name === 'screen') {
      next = screen(words)
    } else if (name === 'tmux') {
      next = tmux(words)
    } else if (PLAIN_WRAPPERS.has(name)) {
      next = skipOptions(words, new Set())
    } else {
      return { words, stdinArgs, scripts: [], unread: null }
    }
    if (Array.isArray(next)) {
      words = next
    } else if ('words' in next) {
      words = next.words
    } else {
      return { words, stdinArgs, ...next }
    }
  }
  return null
}
