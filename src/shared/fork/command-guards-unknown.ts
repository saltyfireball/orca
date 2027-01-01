// Command guards (FORK.md, BAD-1674): the fail-safe for a command the reader has no table for. A new
// runner (`frobwrap rm -rf PATH`) used to read as a harmless command named frobwrap until someone
// listed it. Now each later word that names a command the rules read (a deleter, find, git, orca,
// a file writer, a shell) starts a command line of its own that the reader reads too, and the text
// of a --run, --command or --precheck option is read as shell text. Commands that only print or
// search their arguments, and those that run them on another machine or in a container, are left as
// they were.

import { isOrcaCli, ruledName } from './command-guards-orca-names'
import { stopsProcesses } from './command-guards-stop-processes'
import { COMPOUND_WORDS, FILE_WRITERS, SHELLS } from './command-guards-words'

/** Commands the rules read by name: they are the command, not a runner of one. */
const RULED = new Set([...FILE_WRITERS, 'git', 'orca', 'sed', 'perl'])
/** Later words that start a command line of their own after an unknown first word. */
const WATCHED = new Set([...RULED, ...SHELLS])
const isWatched = (name: string): boolean => WATCHED.has(name) || stopsProcesses(name)

/** Commands that print, search or show their arguments and run none of them. */
const READERS = new Set(
  (
    'echo printf grep egrep fgrep rg ag ack man info tldr which whereis whatis apropos type hash ' +
    'help cat bat less more head tail wc ls tree stat file test [ [[ : true false jq yq diff cmp ' +
    'md5 md5sum shasum sha256sum xxd od hexdump export readonly local declare typeset alias ' +
    'unalias'
  ).split(' ')
)
/** Commands that run their arguments on another machine or in a container, whose paths are not
 *  this machine's. A docker, podman or nerdctl run with a host folder in it is read by its runner
 *  (BAD-1723, command-guards-containers.ts). */
const ELSEWHERE = new Set(
  'ssh mosh docker podman nerdctl kubectl lxc incus limactl multipass vagrant adb'.split(' ')
)

/** A command the guard has no reading for: not ruled, not a reader, not run elsewhere. */
export function isUnknownCommand(name: string): boolean {
  return !(
    RULED.has(name) ||
    READERS.has(name) ||
    ELSEWHERE.has(name) ||
    SHELLS.has(name) ||
    COMPOUND_WORDS.has(name)
  )
}

const quote = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`
/** BAD-2355: an automation's precheck is a shell line Orca runs later. */
const RUN_TEXT = /^--(run|command|precheck)(=|$)/
const MAX_LINES = 8

/** The command lines hidden in an unknown command's words: each later watched word with the words
 *  after it, and the text of --run/--command/--precheck. [] for a command the guard knows; the orca
 *  CLI's other words are its own. */
export function laterCommands(
  words: readonly string[],
  expand: (word: string) => string[][] = (word) => [[word]]
): string[] {
  // BAD-2279: `orca terminal create --command TEXT` types the text into a shell.
  const orca = isOrcaCli(words[0] ?? '')
  if (words.length < 2 || (!orca && !isUnknownCommand(ruledName(words[0])))) {
    return []
  }
  const lines: string[] = []
  for (let i = 1; i < words.length && lines.length < MAX_LINES; i += 1) {
    const word = words[i]
    const run = RUN_TEXT.exec(word)
    if (run) {
      const text = run[2] === '=' ? word.slice(word.indexOf('=') + 1) : words[i + 1]
      if (text) {
        lines.push(text)
      }
    } else if (!orca) {
      // BAD-2282: a variable that holds a program counts; one that holds a sentence is text.
      for (const [name = '', ...more] of expand(word)) {
        if (more.length === 0 && isWatched(ruledName(name))) {
          lines.push([name, ...words.slice(i + 1)].map(quote).join(' '))
        }
      }
    }
  }
  return lines
}
