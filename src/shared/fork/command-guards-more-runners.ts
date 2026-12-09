// Command guards (FORK.md, BAD-1622): the namespace and user runners (unshare, nsenter, chroot,
// runuser, sg, macOS sandbox-exec) and the package runners (npx and npm exec, bunx and bun x,
// pnpm exec and dlx). Each is read to the command it starts. Where the command would see other
// paths than it names (another root, another mount namespace) it is unread, which
// `unreadable-command` refuses; where only its working directory moves (a login shell, --wd,
// pnpm -r), its relative paths are unknown (`cwdUnknown`), which the delete rule refuses.

import type { RunnerRead } from './command-guards-runners'
import { WRAPPER_OPTIONS, readWrapperOptions } from './command-guards-wrapper-options'

type Read = { values: [string, string][]; flags: string[] }

const gave = (read: Read, ...keys: string[]): boolean =>
  keys.some((key) => read.flags.includes(key) || read.values.some(([name]) => name === key))

const unread = (why: string): RunnerRead => ({ scripts: [], unread: why })
const command = (words: string[], cwdUnknown = false): RunnerRead => ({
  words,
  stdinArgs: false,
  ...(cwdUnknown ? { cwdUnknown } : {})
})

const OTHER_PATHS = 'so the paths it names are not the ones it would touch'

/** unshare [options] [program [args]]: --root moves the root; --wd the working directory. */
function unshare(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.unshare)
  if (!('rest' in read)) {
    return read
  }
  if (gave(read, 'R', '--root')) {
    return unread(`unshare --root runs the command under another root directory, ${OTHER_PATHS}`)
  }
  return command(read.rest, gave(read, 'w', '--wd'))
}

/** nsenter [options] [program [args]]: entering a mount namespace or a root shows other paths. */
function nsenter(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.nsenter)
  if (!('rest' in read)) {
    return read
  }
  if (gave(read, 'a', '--all', 'm', '--mount', 'r', '--root')) {
    return unread(`nsenter enters another mount namespace or root directory, ${OTHER_PATHS}`)
  }
  return command(read.rest, gave(read, 'w', '--wd', 'W', '--wdns'))
}

/** chroot [options] NEWROOT [command]: read through only when the new root is `/`. */
function chroot(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.chroot)
  if (!('rest' in read)) {
    return read
  }
  const [root, ...rest] = read.rest
  if (rest.length > 0 && root !== undefined && !/^\/+$/.test(root)) {
    return unread(`chroot runs the command under the root ${root.slice(0, 40)}, ${OTHER_PATHS}`)
  }
  return command(rest)
}

/** runuser -u USER [command] runs its words; runuser [-] [USER [shell args]] (su's form) hands
 *  them to the user's shell; -c and --session-command are shell text. A login shell starts in
 *  the user's home, so the working directory is unknown. */
function runuser(words: string[]): RunnerRead {
  const dash = words.slice(1).includes('-')
  const read = readWrapperOptions(
    words.filter((word, index) => index === 0 || word !== '-'),
    WRAPPER_OPTIONS.runuser
  )
  if (!('rest' in read)) {
    return read
  }
  const away = dash || gave(read, 'l', '--login')
  const scripts = read.values
    .filter(([key]) => key === 'c' || key === '--command' || key === '--session-command')
    .map(([, value]) => value)
  if (scripts.length > 0) {
    return { scripts, unread: null, ...(away ? { cwdUnknown: true } : {}) }
  }
  if (gave(read, 'u', '--user')) {
    return command(read.rest, away)
  }
  // su's form: the words after the user are the shell's arguments (`-c TEXT` among them).
  return command(read.rest.length > 1 ? ['sh', ...read.rest.slice(1)] : [], away)
}

/** sg [-] [GROUP [-c] COMMAND]: the command is shell text run by /bin/sh. */
function sg(words: string[]): RunnerRead {
  let rest = words.slice(1)
  const login = rest[0] === '-'
  rest = login ? rest.slice(1) : rest
  if (rest[0]?.startsWith('-')) {
    return unread(`sg takes an option the guard does not know (${rest[0].slice(0, 40)})`)
  }
  const after = rest.slice(1)
  const text = after[0] === '-c' ? after.slice(1) : after
  return text.length === 0
    ? command([])
    : {
        scripts: [text.join(' ')],
        unread: null,
        ...(login ? { cwdUnknown: true } : {})
      }
}

/** macOS sandbox-exec [-f FILE | -n NAME | -p TEXT] [-D KEY=VALUE]... command. */
function sandboxExec(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS['sandbox-exec'])
  return 'rest' in read ? command(read.rest) : read
}

/** A package spec names the program it runs without its version: `rimraf@5` is `rimraf`. */
const program = (spec: string): string => spec.replace(/(.)@[^/]*$/, '$1')

/** npx [options] PACKAGE[@VERSION] [args], or -c TEXT; a workspace or prefix moves the cwd. */
function npx(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.npx)
  if (!('rest' in read)) {
    return read
  }
  const away = gave(read, 'w', '--workspace', '--workspaces', '--prefix')
  const calls = read.values.filter(([key]) => key === 'c' || key === '--call')
  if (calls.length > 0) {
    return {
      scripts: calls.map(([, value]) => value),
      unread: null,
      cwdUnknown: away
    }
  }
  const [first, ...rest] = read.rest
  return command(first === undefined ? [] : [program(first), ...rest], away)
}

/** bunx [options] PACKAGE[@VERSION] [args]. */
function bunx(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.bunx)
  if (!('rest' in read)) {
    return read
  }
  const [first, ...rest] = read.rest
  return command(first === undefined ? [] : [program(first), ...rest])
}

/** `npm exec`/`npm x`, `bun x`, `pnpm exec`/`pnpm dlx`: the subcommand must come first; one behind
 *  options is unread. Any other subcommand is the command itself (`self`). */
function subcommand(words: string[], runs: readonly string[]): 'self' | 'unread' | number {
  if (runs.includes(words[1] ?? '')) {
    return 1
  }
  return words[1]?.startsWith('-') && words.slice(2).some((word) => runs.includes(word))
    ? 'unread'
    : 'self'
}

function npm(words: string[]): RunnerRead {
  const at = subcommand(words, ['exec', 'x'])
  if (typeof at === 'number') {
    return npx(['npx', ...words.slice(at + 1)])
  }
  return at === 'self' ? command(words) : unread('npm takes options before exec')
}

function bun(words: string[]): RunnerRead {
  const at = subcommand(words, ['x'])
  if (typeof at === 'number') {
    return bunx(['bunx', ...words.slice(at + 1)])
  }
  return at === 'self' ? command(words) : unread('bun takes options before x')
}

/** The pnpm options that run the command in other folders. */
const PNPM_ELSEWHERE = 'r --recursive F --filter --filter-prod C --dir w --workspace-root'.split(
  ' '
)

/** pnpm [options] exec [options] command, or with -c/--shell-mode its words as shell text;
 *  pnpm dlx [options] PACKAGE [args]. -r, --filter, --dir and -w run it in other folders. */
function pnpm(words: string[]): RunnerRead {
  const before = readWrapperOptions(words, WRAPPER_OPTIONS.pnpm)
  if (!('rest' in before)) {
    return words.some((word) => word === 'exec' || word === 'dlx') ? before : command(words)
  }
  const sub = before.rest[0]
  if (sub !== 'exec' && sub !== 'dlx') {
    return command(words)
  }
  const read = readWrapperOptions(['pnpm', ...before.rest.slice(1)], WRAPPER_OPTIONS.pnpm)
  if (!('rest' in read)) {
    return read
  }
  const both = {
    values: [...before.values, ...read.values],
    flags: [...before.flags, ...read.flags]
  }
  const away = gave(both, ...PNPM_ELSEWHERE)
  const [first, ...rest] = read.rest
  const run = first === undefined ? [] : [sub === 'dlx' ? program(first) : first, ...rest]
  if (gave(both, 'c', '--shell-mode')) {
    return {
      scripts: run.length > 0 ? [run.join(' ')] : [],
      unread: null,
      cwdUnknown: away
    }
  }
  return command(run, away)
}

export const MORE_RUNNERS: Record<string, (words: string[]) => RunnerRead> = {
  unshare,
  nsenter,
  chroot,
  runuser,
  sg,
  'sandbox-exec': sandboxExec,
  npx,
  bunx,
  npm,
  bun,
  pnpm
}
