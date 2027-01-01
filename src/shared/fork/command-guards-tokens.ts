// Command guards (FORK.md, BAD-686, BAD-785): the tokenizer under command-guards-shell.ts. It splits
// shell text into segments of words and lifts heredocs and here-strings out of the word stream, so a
// heredoc body is never tokenized as if it were shell: the reader decides what the body is.

import {
  ansiEnd,
  ansiText,
  readDelimiter,
  readSubstitution,
  type ScanEnds
} from './command-guards-substitutions'
import { SUBSTITUTION } from './command-guards-words'

export type HereDoc = {
  kind: 'heredoc' | 'herestring'
  body: string
  /** A quoted delimiter: the body has no expansions. Here-strings count as unquoted. */
  quoted: boolean
  /** No closing delimiter: the shell takes the rest of the text as the body. */
  unterminated: boolean
  /** Where the body sits in the input (empty for here-strings). */
  range: [number, number]
}

export type Segment = {
  words: string[]
  docs: HereDoc[]
  /** BAD-2178: the shell text its `$(...)` and backticks run; a word keeps them as written. */
  runs: string[]
  /** What ended the segment: one of ; & | ( ) newline, doubled for && and ||, or '' at the end. */
  end: string
  /** BAD-2302: what followed the brackets that closed after it (`(a) &`), and where it stood. */
  after?: { end: string; bracket: Bracket | null }[]
  /** Inside a `<(...)` or `>(...)` process substitution. */
  proc: boolean
  /** The innermost bracket it is inside of: a `cd` in one ends with it (BAD-2252). */
  bracket: Bracket | null
}

/** An open `(`, linked to the one around it, so a long run of them costs one step each. */
export type Bracket = { outer: Bracket | null; depth: number }

/** Whether `inner` is `outer` or inside of it; `null` is outside of every bracket. */
export function isWithinBracket(inner: Bracket | null, outer: Bracket | null): boolean {
  let at = inner
  while (at !== outer && at !== null) {
    at = at.outer
  }
  return at === outer
}

export type Tokens = {
  segments: Segment[]
  /** Where an unbalanced quote opened, or -1. */
  unclosedAt: number
  /** Where a `$(` that is never closed opened, or -1. */
  openSubstitutionAt: number
  /** A `<<` with no delimiter word. */
  badHeredoc: boolean
}

const SEPARATORS = new Set([';', '&', '|', '\n', '(', ')', '`'])
type Pending = { doc: HereDoc; delimiter: string; strip: boolean }

/** Fills the pending bodies from the lines after `lineEnd` (the newline index); returns the last index used. */
function readBodies(input: string, lineEnd: number, pending: Pending[]): number {
  let at = lineEnd + 1
  for (const { doc, delimiter, strip } of pending) {
    const start = at
    const lines: string[] = []
    let found = false
    while (at <= input.length && !found) {
      if (at === input.length) {
        break
      }
      const nl = input.indexOf('\n', at)
      const stop = nl === -1 ? input.length : nl
      const line = input.slice(at, stop)
      const compare = (strip ? line.replace(/^\t+/, '') : line).replace(/\r$/, '')
      at = nl === -1 ? input.length : nl + 1
      if (compare === delimiter) {
        found = true
      } else {
        lines.push(line)
      }
    }
    doc.body = lines.join('\n')
    doc.unterminated = !found
    doc.range = [start, at]
  }
  return at - 1
}

const literalSubstitutions = (text: string): string[] =>
  Array.from(text.matchAll(SUBSTITUTION), (match) => match[1] ?? match[2] ?? '')

type Expansion = {
  /** What it adds to its word: a substitution as written, the text a `$'...'` stands for. */
  word: string
  runs: string[]
  /** Its last index. */
  last: number
  /** What it opened and never closed. */
  open?: 'quote' | 'substitution'
}

/** The `$(...)`, backticks, `$'...'`, `$"` or `$$` at `at` (BAD-2178), or null for anything else. */
function readExpansion(
  input: string,
  at: number,
  double: boolean,
  ends: ScanEnds
): Expansion | null {
  const next = input[at + 1]
  if (input[at] === '`' || (input[at] === '$' && next === '(')) {
    const found = readSubstitution(input, at, double, ends)
    if (found) {
      return { word: input.slice(at, found.next), runs: found.runs, last: found.next - 1 }
    }
    // A lone backtick is the shell's own error, and PowerShell's escape character.
    return input[at] === '`' ? null : { word: '$', runs: [], last: at, open: 'substitution' }
  }
  if (input[at] !== '$' || double) {
    return null
  }
  if (next === "'") {
    const close = ansiEnd(input, at)
    const body = input.slice(at + 2, close === -1 ? input.length : close)
    const text = { word: ansiText(body), runs: literalSubstitutions(body) }
    return close === -1 ? { ...text, last: input.length, open: 'quote' } : { ...text, last: close }
  }
  if (next === '"') {
    return { word: '', runs: [], last: at }
  }
  return next === '$' ? { word: '$$', runs: [], last: at + 1 } : null
}

export function tokenize(input: string): Tokens {
  const segments: Segment[] = []
  let words: string[] = []
  let docs: HereDoc[] = []
  let runs: string[] = []
  let pending: Pending[] = []
  let word = ''
  let inWord = false
  let single = false
  let double = false
  let quoteAt = -1
  let openQuote = false
  let hereString = false
  let badHeredoc = false
  let arith = 0
  let param = 0
  let proc = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a wider type only; the closures below assign it, which the compiler does not follow.
  let bracket = null as Bracket | null
  /** At the start of a `case` branch, whose pattern ends in a `)` that closes no bracket. */
  let casePattern = false
  let openSubstitutionAt = -1
  const ends: ScanEnds = new Map()
  const takeExpansion = (at: number, taken: Expansion): number => {
    runs.push(...taken.runs)
    word += taken.word
    inWord = true
    openQuote ||= taken.open === 'quote'
    quoteAt = taken.open === 'quote' ? at : quoteAt
    openSubstitutionAt =
      taken.open === 'substitution' && openSubstitutionAt === -1 ? at : openSubstitutionAt
    return taken.last
  }
  const endWord = (): void => {
    if (inWord) {
      if (hereString) {
        docs.push({
          kind: 'herestring',
          body: word,
          quoted: false,
          unterminated: false,
          range: [0, 0]
        })
        hereString = false
      } else {
        words.push(word)
      }
    }
    word = ''
    inWord = false
  }
  const endSegment = (end: string): void => {
    endWord()
    if (words.length > 0 || docs.length > 0) {
      segments.push({ words, docs, runs, end, proc: proc > 0, bracket })
      casePattern = words.includes('case') && words.at(-1) === 'in'
    } else {
      const last = segments.at(-1)
      const closed =
        last && last.bracket !== bracket && isWithinBracket(last.bracket, bracket) ? last : null
      const told = closed?.after?.some((after) => after.bracket === bracket)
      if (closed && !told && !['', '(', ')', '`'].includes(end)) {
        closed.after = [...(closed.after ?? []), { end, bracket }]
      }
      if (last && end === '|') {
        last.end = '|'
      }
    }
    words = []
    docs = []
    runs = []
  }
  for (let i = 0; i < input.length; i += 1) {
    const c = input[i]
    const taken = single ? null : readExpansion(input, i, double, ends)
    if (taken) {
      i = takeExpansion(i, taken)
    } else if (single) {
      single = c !== "'"
      word += single ? c : ''
      if (!single) {
        // Text in single quotes runs only where a later reader takes it as a script; the
        // innermost substitution in it is still read, as before BAD-2178.
        runs.push(...literalSubstitutions(input.slice(quoteAt + 1, i)))
      }
    } else if (double) {
      if (c === '"') {
        double = false
      } else if (c === '\\' && i + 1 < input.length) {
        i += 1
        // BAD-2356: the shell drops a backslash and the newline after it here too.
        word += input[i] === '\n' ? '' : input[i]
      } else {
        word += c
      }
    } else if (c === '\\' && i + 1 < input.length) {
      i += 1
      if (input[i] !== '\n') {
        word += input[i]
        inWord = true
      }
    } else if (c === "'") {
      single = true
      inWord = true
      quoteAt = i
    } else if (c === '"') {
      double = true
      inWord = true
      quoteAt = i
    } else if (c === '#' && !inWord) {
      while (i + 1 < input.length && input[i + 1] !== '\n') {
        i += 1
      }
    } else if (c === '$' && input[i + 1] === '{') {
      param += 1
      word += '${'
      inWord = true
      i += 1
    } else if (c === '}' && param > 0) {
      param -= 1
      word += c
      inWord = true
    } else if (c === '<' && arith === 0 && param === 0 && input.startsWith('<<<', i)) {
      if (inWord && /^\d+$/.test(word)) {
        word = ''
        inWord = false
      }
      endWord()
      hereString = true
      i += 2
    } else if (c === '<' && arith === 0 && param === 0 && input.startsWith('<<', i)) {
      if (inWord && /^\d+$/.test(word)) {
        word = ''
        inWord = false
      }
      endWord()
      const strip = input[i + 2] === '-'
      let at = i + (strip ? 3 : 2)
      while (input[at] === ' ' || input[at] === '\t') {
        at += 1
      }
      const delimiter = readDelimiter(input, at)
      if (delimiter.text === '') {
        badHeredoc = true
        i += 1
      } else {
        const doc: HereDoc = {
          kind: 'heredoc',
          body: '',
          quoted: delimiter.quoted,
          unterminated: false,
          range: [0, 0]
        }
        docs.push(doc)
        pending.push({ doc, delimiter: delimiter.text, strip })
        i = delimiter.next - 1
      }
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endWord()
    } else if (SEPARATORS.has(c)) {
      const doubled = (c === '&' || c === '|') && input[i + 1] === c
      const piped = c === '|' && !doubled
      const closesPattern =
        c === ')' &&
        ((casePattern && word !== 'esac' && words[0] !== 'esac') ||
          (words.includes('case') && words.includes('in')))
      endSegment(doubled ? c + c : piped && input[i + 1] === '&' ? '|' : c)
      if (doubled || (piped && input[i + 1] === '&')) {
        i += 1
      }
      if (c === '(') {
        bracket = { outer: bracket, depth: (bracket?.depth ?? 0) + 1 }
        casePattern = false
        if (arith > 0 || input[i - 1] === '(') {
          arith += arith > 0 ? 1 : 2
        }
        if (proc > 0 || input[i - 1] === '<' || input[i - 1] === '>') {
          proc += 1
        }
      } else if (c === ')') {
        bracket = closesPattern ? bracket : (bracket?.outer ?? null)
        casePattern = false
        arith = Math.max(0, arith - 1)
        proc = Math.max(0, proc - 1)
      } else if (c === '\n' && pending.length > 0) {
        i = readBodies(input, i, pending)
        pending = []
      } else if (c === ';' && input[i - 1] === ';') {
        casePattern = true
      }
    } else {
      word += c
      inWord = true
    }
  }
  endSegment('')
  return {
    segments,
    unclosedAt: single || double || openQuote ? quoteAt : -1,
    openSubstitutionAt,
    badHeredoc
  }
}
