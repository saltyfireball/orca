// Command guards (FORK.md, BAD-2282): the program a variable names. `R=rm; $R -rf /x` runs rm, so the
// reader puts in what the same tool call shows the variable to hold: every value it may have there,
// split into words as the shell does. A value it does not show leaves the word as written, and
// command-guards-unseen.ts answers for it. Pure.

import type { Segment } from './command-guards-tokens'
import { COMPOUND_WORDS, SHELL_READERS, baseName } from './command-guards-words'
import { unwrap, type Unwrapped } from './command-guards-wrappers'

/** The values each variable may hold in the call, each as words. */
export type CommandVars = Map<string, string[][]>

const MAX_VALUES = 16
/** `A=$A$A` over and over doubles a value: past this length it is not a command. */
const MAX_LENGTH = 2000
const MAX_STEPS = 8
const DECLARES = new Set(['export', 'readonly', 'local', 'declare', 'typeset'])
const SET = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=([\s\S]*)$/
/** PowerShell: `$r = 'rm'` and `$r='rm'`. */
const POWERSHELL_SET = /^\$(?:env:)?(\w+)(?:=([\s\S]+))?$/i
const LOOKUP = /^(?:\$\(|`)\s*(?:command\s+-[vV]|which|type\s+-[pP])\s([\s\S]*)[)`]$/
const LOOKUP_WORDS = new Set(['command', 'which', 'type', 'echo', 'true'])
/** `NAME`, `NAME[@]`, `@`, and what a `:-`, `-`, `:=`, `=`, `:+` or `+` after it gives. */
const BRACED = /^(\w+|[@*])(?:\[[@*\d]+\])?(?::?[-=+]([\s\S]*))?$/

const splitWords = (text: string): string[] => text.split(/\s+/).filter((word) => word !== '')

/** Each result with each value after it; the value's first word joins the result's last. */
function append(results: string[][], values: readonly string[][]): string[][] {
  return results
    .flatMap((words) =>
      values.map(([head = '', ...rest]) => [
        ...words.slice(0, -1),
        (words.at(-1) ?? '') + head,
        ...rest
      ])
    )
    .slice(0, MAX_VALUES)
}

/** The index of the `}` that closes the `${` at `at`, or -1. */
function closingBrace(word: string, at: number): number {
  let depth = 0
  for (let i = at; i < word.length; i += 1) {
    if (word.startsWith('${', i)) {
      depth += 1
    } else if (word[i] === '}') {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return -1
}

/** What the reference `text` (`$R`, `${R:-rm}`) may stand for; itself when the call does not show it. */
function valuesOf(text: string, known: CommandVars): string[][] {
  const braced = text.startsWith('${') ? BRACED.exec(text.slice(2, -1)) : null
  const name = braced ? braced[1] : text.startsWith('${') ? '' : text.replace(/^\$(?:env:)?/i, '')
  const shown = known.get(name) ?? []
  const fallback = braced?.[2] ? readValue(braced[2], known) : []
  return [...(shown.length > 0 ? shown : [[text]]), ...fallback]
}

/** The words `word` may be once its variables are put in. A plain word is itself. */
export function expandWord(word: string, known: CommandVars): string[][] {
  const lookup = LOOKUP.exec(word)
  if (lookup) {
    const names = splitWords(lookup[1]).filter(
      (name) => /^[\w./-]+$/.test(name) && !name.startsWith('-') && !LOOKUP_WORDS.has(name)
    )
    return names.length > 0 ? names.map((name) => [name]) : [[word]]
  }
  if (!word.includes('$') || word.length > MAX_LENGTH || /\$\(|`/.test(word)) {
    return [[word]]
  }
  let results: string[][] = [['']]
  for (let i = 0; i < word.length;) {
    const plain = /^\$(?:env:(?=\w))?(?:[A-Za-z_]\w*|[@*])/i.exec(word.slice(i))?.[0]
    const close = word.startsWith('${', i) ? closingBrace(word, i) : -1
    const next = word.indexOf('$', i + 1)
    const text = plain ?? word.slice(i, close !== -1 ? close + 1 : next === -1 ? word.length : next)
    const isReference = plain !== undefined || close !== -1
    results = append(results, isReference ? valuesOf(text, known) : [[text]])
    i += text.length
  }
  return results.filter((words) => words.join(' ').length <= MAX_LENGTH)
}

/** The word lists an assigned text may stand for. */
function readValue(text: string, known: CommandVars): string[][] {
  if (/\$\(|`/.test(text)) {
    return expandWord(text, known)
  }
  return expandWord(text, known).map((words) => words.flatMap(splitWords))
}

/** The words of `NAME=(...)`: the segments inside the bracket that `index` ends at. */
function arrayWords(segments: readonly Segment[], index: number): string[] {
  const outer = segments[index].bracket?.depth ?? 0
  const words: string[] = []
  for (let i = index + 1; (segments[i]?.bracket?.depth ?? 0) > outer; i += 1) {
    words.push(...segments[i].words)
  }
  return words
}

/** Notes what a segment sets. `certain`: it surely runs, so its values replace the ones before;
 *  one in a branch, a loop or a subshell is one more value the variable may have. */
export function noteCommandVars(
  known: CommandVars,
  segments: readonly Segment[],
  index: number,
  raw: readonly string[],
  certain: boolean
): void {
  const set = (name: string, values: string[][], replace = certain): void => {
    const before = replace ? [] : (known.get(name) ?? [])
    known.set(name, [...before, ...values].slice(0, MAX_VALUES))
  }
  const at = raw.findIndex((word) => word === 'for' || (!COMPOUND_WORDS.has(word) && word !== '!'))
  const [first = '', ...rest] = raw.slice(Math.max(at, 0))
  if (first === 'for') {
    if (rest[1] === 'in') {
      set(
        rest[0],
        rest.slice(2).flatMap((word) => readValue(word, known)),
        false
      )
    }
    return
  }
  if (first === 'set' && rest.includes('--')) {
    const words = rest.slice(rest.indexOf('--') + 1)
    set('@', [words])
    set('*', [words])
    return
  }
  const shell = POWERSHELL_SET.exec(first)
  if (shell && (shell[2] !== undefined || rest[0] === '=')) {
    set(shell[1], readValue(shell[2] ?? rest.slice(1).join(' '), known))
    return
  }
  const words = DECLARES.has(first)
    ? rest.filter((word) => !word.startsWith('-'))
    : [first, ...rest]
  if (!DECLARES.has(first) && !words.every((word) => SET.test(word))) {
    return
  }
  words.forEach((word, i) => {
    const [, name, plus, text] = SET.exec(word) ?? []
    if (name === undefined) {
      return
    }
    const isArray = text === '' && i === words.length - 1 && segments[index].end === '('
    const values = isArray
      ? arrayWords(segments, index).reduce<string[][]>(
          (lists, entry) =>
            lists
              .flatMap((list) => expandWord(entry, known).map((more) => [...list, ...more]))
              .slice(0, MAX_VALUES),
          [[]]
        )
      : readValue(text, known)
    const before = known.get(name) ?? []
    if (plus && before.length > 0) {
      const longer = isArray
        ? before.flatMap((list) => values.map((more) => [...list, ...more]))
        : append(before, values)
      set(name, longer.slice(0, MAX_VALUES))
    } else {
      set(name, values)
    }
  })
}

/** BAD-2302: the values the assignments before a command (`P=pkill sh -c '$P node'`, also after `env`
 *  or `sudo`) give it. The command's own words were read before they count: only what it runs sees them. */
export function valuesBefore(raw: readonly string[], known: CommandVars): CommandVars {
  const given: CommandVars = new Map()
  const at = raw.findIndex((word) => !COMPOUND_WORDS.has(word) && word !== '!')
  const words = at === -1 ? [] : raw.slice(at)
  const wrapped = words.findIndex((word) => SHELL_READERS.has(baseName(word)))
  const own = words.findIndex((word) => !SET.test(word))
  if (own === -1) {
    return given
  }
  for (const word of words.slice(0, Math.max(own, wrapped))) {
    const [, name, plus, text] = SET.exec(word) ?? []
    if (name !== undefined) {
      const values = readValue(text, known)
      const before = plus ? (given.get(name) ?? known.get(name) ?? []) : []
      given.set(name, before.length > 0 ? append(before, values) : values)
    }
  }
  return given
}

/** Every reading of a command: as `unwrap` reads it, with the values of a program named by a
 *  variable put in, also behind a wrapper (`sudo $R`) and as one (`S=sudo; $S rm`). */
export function commandReadings(
  raw: string[],
  known: CommandVars,
  steps = MAX_STEPS
): NonNullable<Unwrapped>[] {
  const read = unwrap(raw, (word) => expandWord(word, known))
  if (!read) {
    return []
  }
  const [head, ...rest] = read.words
  const programs = steps > 0 && head !== undefined ? expandWord(head, known) : []
  if (programs.every((words) => words.length === 1 && words[0] === head)) {
    return [read]
  }
  return programs
    .flatMap((words) => {
      const next = [...words.filter((word) => word !== ''), ...rest]
      return next[0] === head
        ? [read]
        : commandReadings(next, known, steps - 1).map((inner) => ({
            ...inner,
            stdinArgs: read.stdinArgs || inner.stdinArgs,
            ...(read.cwdUnknown ? { cwdUnknown: true } : {}),
            ...(read.chdir ? { chdir: [...read.chdir, ...(inner.chdir ?? [])] } : {}),
            ...(read.container ? { container: read.container } : {})
          }))
    })
    .slice(0, MAX_VALUES)
}
