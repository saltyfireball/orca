// Command guards (FORK.md, BAD-686, BAD-785): word lists and small helpers the shell reader shares.

// Commands that delete the paths they name (the delete rule), and the verbs that make an unreadable
// command a refusal (command-guards-rules.ts).
// BAD-1674: del-cli (`del`, `del-cli`) and the trash tools (`trash`, trash-cli's `trash-put`).
export const DELETERS = new Set([
  'rm',
  'rmdir',
  'unlink',
  'shred',
  'rimraf',
  'del',
  'del-cli',
  'trash',
  'trash-put'
])
/** Commands that move, remove, replace or change a file named among their arguments (BAD-1445). */
export const FILE_WRITERS = new Set([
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
  'find',
  // BAD-1622: moreutils' sponge writes its standard input over the file it names.
  'sponge'
])
// BAD-1622: Homebrew's g-prefixed names (grm, gfind, gxargs) are watched as well.
const RISKY_WORD =
  /(^|[^A-Za-z0-9_-])(g?rm|g?rmdir|g?unlink|g?shred|rimraf|git|orca|orca-ide|orca-dev|ORCA_CLI_COMMAND|g?find|g?xargs|pkill|killall|taskkill)([^A-Za-z0-9_-]|$)/
const RISKY_WORD_ANY_CASE = new RegExp(RISKY_WORD, 'i')

// BAD-1578, BAD-1622: Homebrew installs GNU coreutils, findutils, sed and time on macOS with a `g`
// prefix (grm, gfind, gsed, gtimeout). Each is the GNU tool under another name, so the reader and
// the rules see the plain name.
const GNU_TOOLS = (
  'b2sum base32 base64 basename basenc cat chcon chgrp chmod chown chroot cksum comm cp csplit ' +
  'cut date dd df dir dircolors dirname du echo env expand expr factor false fmt fold groups ' +
  'head hostid id install join kill link ln logname ls md5sum mkdir mkfifo mknod mktemp mv nice ' +
  'nl nohup nproc numfmt od paste pathchk pinky pr printenv printf ptx pwd readlink realpath rm ' +
  'rmdir runcon seq sha1sum sha224sum sha256sum sha384sum sha512sum shred shuf sleep sort split ' +
  'stat stdbuf stty sum sync tac tail tee test timeout touch tr true truncate tsort tty uname ' +
  'unexpand uniq unlink uptime users vdir wc who whoami yes ' +
  'find xargs locate updatedb frcode sed time'
).split(' ')
export const GNU_PREFIXED: ReadonlyMap<string, string> = new Map(
  GNU_TOOLS.map((tool) => [`g${tool}`, tool])
)

/** The plain name of a command's base name: `grm` is `rm`. */
export const plainName = (base: string): string => GNU_PREFIXED.get(base) ?? base

// Shells that run a -c script (command-guards-wrappers.ts reads it, BAD-1391): POSIX shells run the
// first operand when -c is among their options; fish, csh and tcsh take the word after -c.
export const POSIX_SHELLS = ['bash', 'sh', 'zsh', 'dash', 'ksh', 'rbash', 'mksh', 'ash']
export const NEXT_WORD_SHELLS = ['fish', 'csh', 'tcsh']
export const SHELLS = new Set([...POSIX_SHELLS, ...NEXT_WORD_SHELLS])
// Commands whose standard input is run as commands (heredoc bodies fed to them are shell text).
export const SHELL_READERS = new Set([
  ...SHELLS,
  'fish',
  'csh',
  'tcsh',
  'rbash',
  'busybox',
  'toybox',
  'ssh',
  'su',
  'eval',
  'source',
  '.'
])
// Commands that run another command named in their arguments, possibly a shell reading stdin.
export const COMMAND_RUNNERS = new Set([
  'docker',
  'podman',
  'nerdctl',
  'kubectl',
  'nsenter',
  'chroot',
  'runuser',
  'sg',
  'script',
  'watch',
  'parallel',
  'flock',
  'unshare',
  'lxc',
  'limactl'
])
export const COMPOUND_ENDS = new Set(['done', 'fi', 'esac', '}'])
export const COMPOUND_WORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'while',
  'until',
  'do',
  'for',
  'case',
  'select',
  'function',
  '{'
])
// Commands that can set a variable in ways the reader does not follow.
export const VARIABLE_SETTERS = new Set([
  'eval',
  'read',
  'mapfile',
  'readarray',
  'source',
  '.',
  'getopts',
  'declare',
  'typeset',
  'local',
  'let',
  'unset',
  'set',
  'shift',
  'for',
  'select'
])
// The innermost substitution in text the shell takes as it is written (single quotes).
// An opener after an odd run of backslashes is escaped: the shell prints it, it runs nothing.
export const SUBSTITUTION = /(?<!(?:^|[^\\])(?:\\\\)*\\)(?:\$\(([^()]*)\)|`([^`]*)`)/g
export const VARIABLE = /\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})/g

/** The name a command word ends in as written: past its last slash, or past a substitution. */
export function exactName(word: string): string {
  const ends = ['/', ')', '`', ...(process.platform === 'win32' ? ['\\'] : [])]
  return word.slice(Math.max(...ends.map((end) => word.lastIndexOf(end))) + 1)
}

/** BAD-2180: macOS and Windows disks start `rm` for `RM` as well; Linux keeps the two apart. */
const anyCase = (): boolean => process.platform === 'darwin' || process.platform === 'win32'

/** BAD-2207: a file name, or text that holds one, as the disk compares it. Upper case first, since a
 *  Mac's disk also takes the long s and the Kelvin sign for the letters they fold to. */
export const foldedName = (text: string): string =>
  anyCase() ? text.toUpperCase().toLowerCase() : text

/** The program a command word starts, as the rules name it: `/BIN/RM` is `rm` where case does not
 *  matter, and `git.exe` is `git` on Windows. */
export function baseName(word: string): string {
  const name = exactName(word)
  const folded = anyCase() ? name.toLowerCase() : name
  return process.platform === 'win32' ? folded.replace(/\.exe$/, '') : folded
}

/** The watched verb in text the reader could not read, or null. */
export function riskyWord(text: string): string | null {
  return (anyCase() ? RISKY_WORD_ANY_CASE : RISKY_WORD).exec(text)?.[2] ?? null
}

export const brief = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 80)

export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

export type Vars = Map<string, string | null>

/** Replaces `$NAME` and `${NAME}` that hold a known literal; unknown ones stay for the rules to refuse. */
export function expandKnown(word: string, vars: Vars): string {
  return word.replace(VARIABLE, (whole, plain?: string, braced?: string) => {
    const value = vars.get(plain ?? braced ?? '')
    return typeof value === 'string' ? value : whole
  })
}

export const isLiteral = (value: string): boolean => !/[$`*?[\s~\\{]/.test(value)

// The variables that name a shell: `$SHELL`, `${SHELL:-sh}`, `$BASH`, `$0`.
const SHELL_VARIABLE = /^\$\{?(SHELL|BASH|0)(?![A-Za-z0-9_])/

export function isShellReader(words: string[], vars: Vars = new Map()): boolean {
  const first = expandKnown(words[0], vars)
  const name = baseName(first)
  return (
    SHELL_VARIABLE.test(first) ||
    SHELL_READERS.has(name) ||
    (COMMAND_RUNNERS.has(name) &&
      words.slice(1).some((arg) => SHELLS.has(baseName(arg.trim().split(/\s+/)[0] ?? ''))))
  )
}

export function functionNames(input: string): Set<string> {
  const names = new Set<string>()
  for (const match of input.matchAll(
    /(?:^|[;&|\n{(]\s*)(?:function\s+)?([A-Za-z_][\w.-]*)\s*\(\s*\)/g
  )) {
    names.add(match[1])
  }
  return names
}

export function blank(input: string, ranges: [number, number][]): string {
  let text = ''
  let at = 0
  for (const [from, to] of [...ranges].sort((x, y) => x[0] - y[0])) {
    text += input.slice(at, from)
    at = to
  }
  return text + input.slice(at)
}
