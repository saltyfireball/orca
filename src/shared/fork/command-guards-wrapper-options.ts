// Command guards (FORK.md, BAD-1442): the options of each argument wrapper the shell reader looks
// through (command-guards-wrappers.ts), so an option's value is not taken as the command, and an
// option the reader does not know makes the command unreadable instead of a guess.

import { RUNNER_OPTIONS } from './command-guards-runner-options'
import { baseName } from './command-guards-words'

/**
 * A wrapper's options (BAD-1442): short letters alone (`flags`), with a value (`values`, glued or the
 * next word), with an optional glued value (`optional`), and long names alone or with a value
 * (`--name value` or `--name=value`; a unique prefix counts, as getopt_long takes it). `numeric`:
 * `-5` is an option (nice). An option outside the list makes the command unreadable.
 */
export type WrapperOptions = {
  flags?: string
  values?: string
  optional?: string
  long?: string
  longValues?: string
  numeric?: boolean
}

const GNU = 'help version'
const SUDO: WrapperOptions = {
  flags: 'AbBEeHiKklNnPSsVv',
  values: 'CDghpRrTtUu',
  long:
    'askpass background bell edit preserve-env set-home login remove-timestamp reset-timestamp ' +
    'list non-interactive preserve-groups stdin shell validate help version',
  longValues: 'chdir chroot close-from group host other-user prompt role type user command-timeout'
}
export const WRAPPER_OPTIONS: Record<string, WrapperOptions> = {
  sudo: SUDO,
  doas: { flags: 'nsL', values: 'uC' },
  xargs: {
    flags: '0oprtx',
    values: 'adEILnPs',
    optional: 'eil',
    long: `null no-run-if-empty verbose interactive exit open-tty show-limits eof replace max-lines ${GNU}`,
    longValues: 'arg-file delimiter max-args max-procs max-chars process-slot-var'
  },
  nice: { values: 'n', numeric: true, long: GNU, longValues: 'adjustment' },
  ionice: {
    flags: 't',
    values: 'cnpPu',
    long: `ignore ${GNU}`,
    longValues: 'class classdata pid pgid uid'
  },
  timeout: {
    flags: 'fpv',
    values: 'ks',
    long: `foreground preserve-status verbose ${GNU}`,
    longValues: 'kill-after signal'
  },
  command: { flags: 'pvV' },
  builtin: {},
  exec: { flags: 'cl', values: 'a' },
  nohup: { long: GNU },
  time: {
    flags: 'apqvV',
    values: 'fo',
    long: `append portability quiet verbose ${GNU}`,
    longValues: 'format output'
  },
  setsid: { flags: 'cfw', long: `ctty fork wait ${GNU}` },
  stdbuf: { values: 'eio', long: GNU, longValues: 'error input output' },
  caffeinate: { flags: 'dimsu', values: 'tw' },
  unbuffer: { flags: 'p' },
  busybox: { long: 'list list-full install help' },
  // BAD-1674: toybox runs its applets as busybox does (toybox rm -rf PATH).
  toybox: { long: GNU },
  // BAD-1480: GNU coreutils 9.x env and BSD env; -S/--split-string is read as a command line.
  env: {
    flags: '0iv',
    values: 'aCPSuLU',
    long:
      'null ignore-environment debug block-signal default-signal ignore-signal ' +
      `list-signal-handling ${GNU}`,
    longValues: 'argv0 chdir unset split-string'
  },
  // util-linux flock; -c/--command is read as a command line.
  flock: {
    flags: 'sxeunoFhV',
    values: 'wEc',
    long: 'shared exclusive unlock nonblock nb close no-fork verbose help version',
    longValues: 'wait timeout conflict-exit-code command'
  },
  // util-linux prlimit: each resource option takes an optional glued limit (-n1024, --nofile=1024).
  prlimit: {
    flags: 'hV',
    values: 'op',
    optional: 'acdefilmnqrstuvxy',
    long:
      'noheadings raw verbose as core cpu data fsize locks memlock msgqueue nice nofile nproc ' +
      `rss rtprio rttime sigpending stack ${GNU}`,
    longValues: 'pid output'
  },
  // BAD-1578: taskset, chrt, numactl, setpriv, strace, ltrace, systemd-run, watch, script, parallel.
  ...RUNNER_OPTIONS
}

/** The long option `word` names (`--kill` is `--kill-after`): its full name, whether it takes a
 *  value (`takes`) and whether that value is the next word (`value`). */
function longOption(
  word: string,
  spec: WrapperOptions
): { value: boolean; takes: boolean; name: string } | null {
  const name = word.slice(2, word.includes('=') ? word.indexOf('=') : undefined)
  const alone = (spec.long ?? '').split(' ').filter(Boolean)
  const valued = (spec.longValues ?? '').split(' ').filter(Boolean)
  for (const exact of [true, false]) {
    const match = (option: string): boolean => (exact ? option === name : option.startsWith(name))
    const found = [...alone.filter(match), ...valued.filter(match)]
    if (name !== '' && (found.length === 1 || (exact && found.length > 0))) {
      const takes = valued.includes(found[0])
      return { value: takes && !word.includes('='), takes, name: found[0] }
    }
  }
  return null
}

type Unknown = { scripts: string[]; unread: string }

/** The words after a wrapper's options, or why they could not be read. */
export function afterOptions(words: string[], spec: WrapperOptions): string[] | Unknown {
  const read = readWrapperOptions(words, spec)
  return 'rest' in read ? read.rest : read
}

/** A wrapper's options read by its table: the words after them, each option's value (by its
 *  letter, or `--name` for a long one) and the options given alone, or why they could not be read. */
export function readWrapperOptions(
  words: string[],
  spec: WrapperOptions
): { rest: string[]; values: [string, string][]; flags: string[] } | Unknown {
  const unknown = (word: string): Unknown => ({
    scripts: [],
    unread: `${baseName(words[0])} takes an option the guard does not know (${word.slice(0, 40)})`
  })
  const values: [string, string][] = []
  const flags: string[] = []
  let i = 1
  while (i < words.length && words[i].startsWith('-') && words[i] !== '-') {
    const word = words[i]
    if (word === '--') {
      return { rest: words.slice(i + 1), values, flags }
    }
    if (spec.numeric && /^-\d+$/.test(word)) {
      i += 1
      continue
    }
    if (word.startsWith('--')) {
      const long = longOption(word, spec)
      if (!long) {
        return unknown(word)
      }
      if (!long.takes) {
        flags.push(`--${long.name}`)
      } else {
        const glued = word.indexOf('=')
        values.push([`--${long.name}`, glued !== -1 ? word.slice(glued + 1) : (words[i + 1] ?? '')])
      }
      i += long.value ? 2 : 1
      continue
    }
    let step = 1
    for (let j = 1; j < word.length; j += 1) {
      const letter = word[j]
      if (spec.values?.includes(letter)) {
        const glued = j + 1 < word.length
        values.push([letter, glued ? word.slice(j + 1) : (words[i + 1] ?? '')])
        step = glued ? 1 : 2
        break
      }
      if (spec.optional?.includes(letter)) {
        // BAD-1622: kept with the flags, so a runner can tell nsenter -m from nsenter -n.
        flags.push(letter)
        break
      }
      if (!spec.flags?.includes(letter)) {
        return unknown(word)
      }
      flags.push(letter)
    }
    i += step
  }
  return { rest: words.slice(i), values, flags }
}
