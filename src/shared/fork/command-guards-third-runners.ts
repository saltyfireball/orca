// Command guards (FORK.md, BAD-1674): the third runner batch. pnpm's pnpx, yarn dlx and exec,
// corepack's package managers, fakeroot, bubblewrap (bwrap), firejail, proot and shx are read to the
// command they start. As with BAD-1622, a runner that would show the command other paths than it
// names (a bind to another place, another root, a symlink, an overlay, another sandbox) is unread,
// which `unreadable-command` refuses; one that only moves the working directory leaves its relative
// paths unknown.

import type { RunnerRead } from './command-guards-runners'
import { WRAPPER_OPTIONS, readWrapperOptions } from './command-guards-wrapper-options'

const unread = (why: string): RunnerRead => ({ scripts: [], unread: why })
const command = (words: string[], cwdUnknown = false): RunnerRead => ({
  words,
  stdinArgs: false,
  ...(cwdUnknown ? { cwdUnknown } : {})
})

const OTHER_PATHS = 'so the paths it names are not the ones it would touch'

/** A package spec names the program it runs without its version: `pnpm@9` is `pnpm`. */
const program = (spec: string): string => spec.replace(/(.)@[^/]*$/, '$1')

/** pnpx is the alias pnpm installs for `pnpm dlx`. */
const pnpx = (words: string[]): RunnerRead => command(['pnpm', 'dlx', ...words.slice(1)])

/** yarn dlx [-p PKG]... [-q] COMMAND [args] runs a package's bin; yarn exec runs its words as a
 *  shell line. Options before the subcommand are unread; any other subcommand is yarn itself. */
function yarn(words: string[]): RunnerRead {
  const sub = words[1] ?? ''
  if (sub === 'exec') {
    const rest = words.slice(2)
    return rest.length === 0 ? command([]) : { scripts: [rest.join(' ')], unread: null }
  }
  if (sub === 'dlx') {
    const read = readWrapperOptions(['yarn', ...words.slice(2)], WRAPPER_OPTIONS.yarn)
    if (!('rest' in read)) {
      return read
    }
    const [first, ...rest] = read.rest
    return command(first === undefined ? [] : [program(first), ...rest])
  }
  return sub.startsWith('-') && words.slice(2).some((word) => word === 'dlx' || word === 'exec')
    ? unread('yarn takes options before dlx or exec')
    : command(words)
}

const PACKAGE_MANAGERS = new Set(['npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'yarnpkg'])

/** corepack NAME[@VERSION] args runs that package manager; its own subcommands run nothing. */
function corepack(words: string[]): RunnerRead {
  const name = program(words[1] ?? '')
  return PACKAGE_MANAGERS.has(name)
    ? command([name === 'yarnpkg' ? 'yarn' : name, ...words.slice(2)])
    : command(words)
}

/** fakeroot [options] [--] [command [args]]: the command runs with a faked root, on the same files. */
function fakeroot(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.fakeroot)
  return 'rest' in read ? command(read.rest) : read
}

/** shx [options] COMMAND [args]: the shelljs command of that name (shx rm -rf is rm -rf). */
function shx(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.shx)
  return 'rest' in read ? command(read.rest) : read
}

// bubblewrap's options by the number of words each takes.
const BWRAP_ARITY: Record<string, number> = {}
for (const [count, names] of [
  [
    0,
    'help version unshare-all share-net unshare-user unshare-user-try unshare-ipc unshare-pid ' +
      'unshare-net unshare-uts unshare-cgroup unshare-cgroup-try clearenv new-session ' +
      'die-with-parent as-pid-1 disable-userns assert-userns-disabled'
  ],
  [
    1,
    'argv0 userns userns2 pidns uid gid hostname chdir unsetenv lock-file sync-fd remount-ro ' +
      'exec-label file-label proc dev tmpfs mqueue dir seccomp add-seccomp-fd block-fd ' +
      'userns-block-fd info-fd json-status-fd cap-add cap-drop perms size'
  ],
  [
    2,
    'setenv bind bind-try dev-bind dev-bind-try ro-bind ro-bind-try file bind-data ro-bind-data chmod'
  ]
] as const) {
  for (const name of names.split(' ')) {
    BWRAP_ARITY[name] = count
  }
}
const BWRAP_BINDS = new Set([
  'bind',
  'bind-try',
  'dev-bind',
  'dev-bind-try',
  'ro-bind',
  'ro-bind-try'
])
const BWRAP_REMAPS = new Set([
  'symlink',
  'bind-fd',
  'ro-bind-fd',
  'overlay',
  'overlay-src',
  'tmp-overlay',
  'ro-overlay',
  'args'
])

const samePath = (a: string, b: string): boolean => a.replace(/\/+$/, '') === b.replace(/\/+$/, '')

/** bwrap [options] [--] command [args]: read through when every bind shows a folder at its own
 *  path; a bind elsewhere, a symlink, an overlay or --args (more options from a descriptor) is
 *  unread. --chdir moves the working directory. */
function bwrap(words: string[]): RunnerRead {
  let cwdUnknown = false
  let i = 1
  while (i < words.length && words[i].startsWith('--')) {
    const name = words[i].slice(2)
    if (name === '') {
      i += 1
      break
    }
    if (BWRAP_REMAPS.has(name)) {
      return unread(`bwrap --${name} shows the command other files, ${OTHER_PATHS}`)
    }
    const count = BWRAP_ARITY[name]
    if (count === undefined) {
      return unread(`bwrap takes an option the guard does not know (--${name.slice(0, 40)})`)
    }
    if (BWRAP_BINDS.has(name) && !samePath(words[i + 1] ?? '', words[i + 2] ?? '')) {
      return unread(`bwrap --${name} puts a folder at another path, ${OTHER_PATHS}`)
    }
    cwdUnknown ||= name === 'chdir'
    i += 1 + count
  }
  if (words[i]?.startsWith('-')) {
    return unread(`bwrap takes an option the guard does not know (${words[i].slice(0, 40)})`)
  }
  return command(words.slice(i), cwdUnknown)
}

// firejail options that show the command other files (another root, overlay, bind, home or
// sandbox); every firejail option is one word (`--name` or `--name=value`).
const FIREJAIL_REMAPS = /^--(chroot|overlay|bind|private|join|private-home|tmpfs)(-[a-z-]+)?(=|$)/

/** firejail [--option[=value]]... [--] command [args]. --private alone (an empty home) and the
 *  read-only, blacklist and whitelist options keep the paths; the remapping ones are unread. */
function firejail(words: string[]): RunnerRead {
  let cwdUnknown = false
  let i = 1
  while (i < words.length && words[i].startsWith('-')) {
    const word = words[i]
    if (word === '--') {
      i += 1
      break
    }
    if (!word.startsWith('--')) {
      return unread(`firejail takes an option the guard does not know (${word.slice(0, 40)})`)
    }
    if (word.startsWith('--private-cwd')) {
      cwdUnknown = true
    } else if (
      word !== '--private' &&
      !/^--private-(tmp|dev|cache)$/.test(word) &&
      FIREJAIL_REMAPS.test(word)
    ) {
      return unread(`firejail ${word.slice(0, 40)} shows the command other files, ${OTHER_PATHS}`)
    }
    i += 1
  }
  return command(words.slice(i), cwdUnknown)
}

/** proot [options] [command [args]]: the default root is `/`. Another root (-r, -R, -S) or a bind
 *  to another guest path is unread; -w/--pwd moves the working directory. */
function proot(words: string[]): RunnerRead {
  const read = readWrapperOptions(words, WRAPPER_OPTIONS.proot)
  if (!('rest' in read)) {
    return read
  }
  for (const [key, value] of read.values) {
    if (key === 'R' || key === 'S') {
      return unread(`proot -${key} runs the command under another root directory, ${OTHER_PATHS}`)
    }
    if ((key === 'r' || key === '--rootfs') && !/^\/+$/.test(value)) {
      return unread(`proot runs the command under the root ${value.slice(0, 40)}, ${OTHER_PATHS}`)
    }
    const bind = key === 'b' || key === 'm' || key === '--bind' || key === '--mount'
    const colon = value.indexOf(':')
    if (bind && colon !== -1 && !samePath(value.slice(0, colon), value.slice(colon + 1))) {
      return unread(`proot binds ${value.slice(0, 40)} at another path, ${OTHER_PATHS}`)
    }
  }
  const moved = read.values.some(([key]) => ['w', '--pwd', '--cwd'].includes(key))
  return command(read.rest, moved)
}

export const THIRD_RUNNERS: Record<string, (words: string[]) => RunnerRead> = {
  pnpx,
  yarn,
  yarnpkg: yarn,
  corepack,
  fakeroot,
  shx,
  bwrap,
  firejail,
  proot
}
