// Command guards (FORK.md, BAD-1442): the options of each argument wrapper the shell reader looks
// through (command-guards-wrappers.ts), so an option's value is not taken as the command, and an
// option the reader does not know makes the command unreadable instead of a guess.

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
  busybox: { long: 'list list-full install help' }
}

/** The long option `word` names (`--kill` is `--kill-after`), and whether it takes a value. */
function longOption(word: string, spec: WrapperOptions): { value: boolean } | null {
  const name = word.slice(2, word.includes('=') ? word.indexOf('=') : undefined)
  const alone = (spec.long ?? '').split(' ').filter(Boolean)
  const valued = (spec.longValues ?? '').split(' ').filter(Boolean)
  for (const exact of [true, false]) {
    const match = (option: string): boolean => (exact ? option === name : option.startsWith(name))
    const found = [...alone.filter(match), ...valued.filter(match)]
    if (name !== '' && (found.length === 1 || (exact && found.length > 0))) {
      return { value: valued.includes(found[0]) && !word.includes('=') }
    }
  }
  return null
}

/** The words after a wrapper's options, or why they could not be read. */
export function afterOptions(
  words: string[],
  spec: WrapperOptions
): string[] | { scripts: string[]; unread: string } {
  const unknown = (word: string): { scripts: string[]; unread: string } => ({
    scripts: [],
    unread: `${baseName(words[0])} takes an option the guard does not know (${word.slice(0, 40)})`
  })
  let i = 1
  while (i < words.length && words[i].startsWith('-') && words[i] !== '-') {
    const word = words[i]
    if (word === '--') {
      return words.slice(i + 1)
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
      i += long.value ? 2 : 1
      continue
    }
    let step = 1
    for (let j = 1; j < word.length; j += 1) {
      const letter = word[j]
      if (spec.values?.includes(letter)) {
        step = j + 1 < word.length ? 1 : 2
        break
      }
      if (spec.optional?.includes(letter)) {
        break
      }
      if (!spec.flags?.includes(letter)) {
        return unknown(word)
      }
    }
    i += step
  }
  return words.slice(i)
}
