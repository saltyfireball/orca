// Command guards (FORK.md, BAD-2178): where a `$(...)`, a backtick or a `$'...'` ends, as the shell
// takes it: parentheses balanced past quotes, comments, here-documents, `case` patterns, `${...}`
// and arithmetic. The tokenizer keeps the text in its word and gives the reader what it runs.

const DELIMITER_END = new Set([' ', '\t', '\r', '\n', ';', '&', '|', '(', ')', '<', '>'])

/** Reads the heredoc delimiter word at `from`: its text, whether it was quoted, and where it ends. */
export function readDelimiter(
  input: string,
  from: number
): { text: string; quoted: boolean; next: number } {
  let i = from
  let text = ''
  let quoted = false
  while (i < input.length && !DELIMITER_END.has(input[i])) {
    const c = input[i]
    if (c === '$' && (input[i + 1] === "'" || input[i + 1] === '"')) {
      i += 1
    } else if (c === "'" || c === '"') {
      quoted = true
      const close = input.indexOf(c, i + 1)
      const stop = close === -1 ? input.length : close
      text += input.slice(i + 1, stop)
      i = stop + 1
    } else if (c === '\\' && i + 1 < input.length) {
      quoted = true
      text += input[i + 1]
      i += 2
    } else {
      text += c
      i += 1
    }
  }
  return { text, quoted, next: i }
}

/** Ends found so far in one text, by what opened there: each opener is read once, so a run of
 *  unclosed openers stays linear. */
export type ScanEnds = Map<string, number>

type Doc = { delimiter: string; strip: boolean }

// Past this many openers in each other the text counts as unclosed.
const MAX_NESTING = 40
// Each try at reading `((` as arithmetic may run to the end of the text, so a run of them is cut off.
const MAX_FAILED_SUMS = 50
/** Words after which the shell still expects a command. */
const BEFORE_COMMAND = new Set('if then elif else do while until ! { time'.split(' '))

/** The end of the last body's closing line, reading `docs` from `from`; -1 when one has none. */
function afterBodies(input: string, from: number, docs: readonly Doc[]): number {
  let at = from
  for (const [index, { delimiter, strip }] of docs.entries()) {
    at += index > 0 ? 1 : 0
    for (;;) {
      if (at >= input.length) {
        return -1
      }
      const nl = input.indexOf('\n', at)
      const line = input.slice(at, nl === -1 ? input.length : nl)
      const text = strip ? line.replace(/^\t+/, '') : line
      if (text.replace(/\r$/, '') === delimiter) {
        at = nl === -1 ? input.length : nl
        break
      }
      // bash also ends the body at `EOF)`, the substitution's own parenthesis.
      if (text.startsWith(`${delimiter})`)) {
        at += line.length - text.length + delimiter.length
        break
      }
      at = nl === -1 ? input.length : nl + 1
    }
  }
  return at
}

class Scanner {
  private failedSums = 0

  constructor(
    private readonly input: string,
    private readonly ends: ScanEnds
  ) {}

  /** `scan` at `at`, once per kind and place. */
  private once(kind: string, at: number, depth: number, scan: () => number): number {
    const key = `${kind}${at}`
    const known = this.ends.get(key)
    if (known !== undefined) {
      return known
    }
    const end = depth > MAX_NESTING ? -1 : scan()
    this.ends.set(key, end)
    return end
  }

  /** Past the `))` of the `$((` or `((` whose first parenthesis is at `at`; -1 when it is not arithmetic. */
  arithmetic(at: number, depth: number): number {
    const end = this.failedSums < MAX_FAILED_SUMS ? this.sum(at, depth) : -1
    this.failedSums += end === -1 ? 1 : 0
    return end
  }

  private sum(at: number, depth: number): number {
    return this.once('(', at, depth, () => {
      let open = 2
      for (let i = at + 2; i < this.input.length; i += 1) {
        const c = this.input[i]
        if (c === '(') {
          open += 1
        } else if (c === ')') {
          open -= 1
          if (open === 1) {
            return this.input[i + 1] === ')' ? i + 2 : -1
          }
        } else if (c === '\\' || c === '$' || c === '`') {
          const next = this.expansion(i, depth, false)
          if (next === -1) {
            return -1
          }
          i = next - 1
        }
      }
      return -1
    })
  }

  /** Past the `)` of the `$(` at `at`, or -1. */
  substitution(at: number, depth: number): number {
    return this.once('$', at, depth, () => {
      const sum = this.input[at + 2] === '(' ? this.arithmetic(at + 1, depth) : -1
      return sum === -1 ? this.commands(at + 2, depth) : sum
    })
  }

  /** Past what `\`, `$` or a backtick starts at `i` (one character when it starts nothing); -1 unclosed. */
  private expansion(i: number, depth: number, double: boolean): number {
    const next = this.input[i + 1]
    if (this.input[i] === '\\') {
      return i + 2
    }
    if (this.input[i] === '`') {
      const close = backtickEnd(this.input, i)
      return close === -1 ? -1 : close + 1
    }
    if (next === '(') {
      return this.substitution(i, depth + 1)
    }
    if (next === '{') {
      return this.parameter(i + 2, depth + 1, double)
    }
    if (next === "'" && !double) {
      const close = ansiEnd(this.input, i)
      return close === -1 ? -1 : close + 1
    }
    return next === '$' ? i + 2 : i + 1
  }

  /** Past the `}` of a `${`, from the character after it, or -1. */
  private parameter(from: number, depth: number, double: boolean): number {
    return this.once(double ? '"{' : '{', from, depth, () => {
      for (let i = from; i < this.input.length;) {
        const c = this.input[i]
        if (c === '}') {
          return i + 1
        }
        i = this.quoted(i, depth, double)
        if (i === -1) {
          return -1
        }
      }
      return -1
    })
  }

  /** Past the closing double quote, from the character after the opening one, or -1. */
  private double(from: number, depth: number): number {
    return this.once('"', from, depth, () => {
      for (let i = from; i < this.input.length;) {
        const c = this.input[i]
        if (c === '"') {
          return i + 1
        }
        const next = c === '\\' || c === '$' || c === '`' ? this.expansion(i, depth, true) : i + 1
        // An unclosed `${` is the shell's own error; the quote around it still ends.
        i = next === -1 && this.input.startsWith('${', i) ? i + 2 : next
        if (i === -1) {
          return -1
        }
      }
      return -1
    })
  }

  /** Past the quote, escape or expansion at `i`, or past one plain character; -1 unclosed. */
  private quoted(i: number, depth: number, double: boolean): number {
    const c = this.input[i]
    if (c === "'" && !double) {
      const close = this.input.indexOf("'", i + 1)
      return close === -1 ? -1 : close + 1
    }
    if (c === '"') {
      return this.double(i + 1, depth + 1)
    }
    return c === '\\' || c === '$' || c === '`' ? this.expansion(i, depth, double) : i + 1
  }

  /** Past the `)` that ends the commands starting at `from`, or -1. */
  private commands(from: number, depth: number): number {
    const { input } = this
    let open = 0
    /** The parenthesis depth of each open `case`: a `)` there ends a pattern. */
    const cases: number[] = []
    let docs: Doc[] = []
    let word = ''
    let inWord = false
    let command = true
    let caseSubject = false
    const endWord = (space: boolean): void => {
      if (!inWord) {
        return
      }
      if (command && word === 'case' && space) {
        cases.push(open)
        caseSubject = true
        command = false
      } else if (caseSubject && word === 'in') {
        caseSubject = false
        command = true
      } else if (command && word === 'esac') {
        cases.pop()
        command = false
      } else {
        command &&= BEFORE_COMMAND.has(word)
      }
      word = ''
      inWord = false
    }
    for (let i = from; i < input.length;) {
      const c = input[i]
      if (c === ' ' || c === '\t' || c === '\r') {
        endWord(true)
        i += 1
      } else if (c === '#' && !inWord) {
        const nl = input.indexOf('\n', i)
        i = nl === -1 ? input.length : nl
      } else if (c === '\n') {
        endWord(true)
        command = true
        i += 1
        if (docs.length > 0) {
          i = afterBodies(input, i, docs)
          docs = []
          if (i === -1) {
            return -1
          }
        }
      } else if (c === ';' || c === '&' || c === '|') {
        endWord(false)
        command = true
        i += 1
      } else if (c === '(') {
        const wasWord = inWord
        endWord(false)
        const sum = !wasWord && input[i + 1] === '(' ? this.arithmetic(i, depth) : -1
        command = true
        open += sum === -1 ? 1 : 0
        i = sum === -1 ? i + 1 : sum
      } else if (c === ')') {
        endWord(false)
        if (cases.at(-1) !== open) {
          if (open === 0) {
            return i + 1
          }
          open -= 1
        }
        command = true
        i += 1
      } else if (c === '<' && input[i + 1] === '<') {
        endWord(false)
        const strip = input[i + 2] === '-'
        let at = i + (strip ? 3 : 2)
        while (input[at] === ' ' || input[at] === '\t') {
          at += 1
        }
        const { text, next } = readDelimiter(input, at)
        if (input[i + 2] === '<' || text === '') {
          i += input[i + 2] === '<' ? 3 : 2
        } else {
          docs.push({ delimiter: text, strip })
          i = next
        }
      } else {
        const next = this.quoted(i, depth, false)
        if (next === -1) {
          return -1
        }
        // A quoted or escaped character makes the word no keyword.
        word += next === i + 1 ? c : '?'
        inWord = true
        i = next
      }
    }
    return -1
  }
}

/** The closing backtick of the one at `at`, or -1. */
function backtickEnd(input: string, at: number): number {
  for (let i = at + 1; i < input.length; i += 1) {
    if (input[i] === '\\') {
      i += 1
    } else if (input[i] === '`') {
      return i
    }
  }
  return -1
}

/** The closing quote of the `$'` at `at`, or -1: a backslash keeps the quote after it. */
export function ansiEnd(input: string, at: number): number {
  for (let i = at + 2; i < input.length; i += 1) {
    if (input[i] === '\\') {
      i += 1
    } else if (input[i] === "'") {
      return i
    }
  }
  return -1
}

const ANSI_NAMED: Record<string, string> = {
  a: '\x07',
  b: '\b',
  e: '\x1b',
  E: '\x1b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v'
}

/** What the text inside a `$'...'` stands for: `\x72m` is `rm`, `\'` a quote. */
export function ansiText(body: string): string {
  return body.replace(
    /\\(?:x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8})|([0-7]{1,3})|c([\s\S])|([\s\S]))/g,
    (_, hex?: string, u4?: string, u8?: string, octal?: string, control?: string, one?: string) => {
      if (one !== undefined) {
        return ANSI_NAMED[one] ?? (/['"\\?]/.test(one) ? one : `\\${one}`)
      }
      if (control !== undefined) {
        return String.fromCharCode(control.charCodeAt(0) & 31)
      }
      const code = octal
        ? Number.parseInt(octal, 8) & 255
        : Number.parseInt(hex ?? u4 ?? u8 ?? '0', 16)
      return code <= 0x10ffff ? String.fromCodePoint(code) : '?'
    }
  )
}

export type Substitution = {
  /** The index after its closing `)` or backtick. */
  next: number
  /** The shell text it runs: its body, or each substitution inside an arithmetic `$((...))`. */
  runs: string[]
}

/** The substitution that opens at `at` (`$(` or a backtick), or null when it is never closed. */
export function readSubstitution(
  input: string,
  at: number,
  double: boolean,
  ends: ScanEnds
): Substitution | null {
  if (input[at] === '`') {
    const close = backtickEnd(input, at)
    const body = input.slice(at + 1, close)
    return close === -1
      ? null
      : { next: close + 1, runs: [body.replace(double ? /\\([$`"\\])/g : /\\([$`\\])/g, '$1')] }
  }
  const scanner = new Scanner(input, ends)
  const next = scanner.substitution(at, 0)
  if (next === -1) {
    return null
  }
  const sum = input[at + 2] === '(' && scanner.arithmetic(at + 1, 0) === next
  return {
    next,
    runs: sum
      ? substitutionsIn(input.slice(at + 3, next - 2)).runs
      : [input.slice(at + 2, next - 1)]
  }
}

/** The substitutions the shell runs in text where quotes mean nothing (the body of an unquoted
 *  here-document, an arithmetic expression), and where one is never closed (-1 for none). */
export function substitutionsIn(text: string): { runs: string[]; unclosedAt: number } {
  const ends: ScanEnds = new Map()
  const runs: string[] = []
  let unclosedAt = -1
  for (let i = 0; i < text.length;) {
    if (text[i] === '\\') {
      i += 2
    } else if (text[i] === '`' || text.startsWith('$(', i)) {
      const found = readSubstitution(text, i, false, ends)
      runs.push(...(found?.runs ?? []))
      unclosedAt = found || text[i] === '`' || unclosedAt !== -1 ? unclosedAt : i
      i = found?.next ?? i + 1
    } else {
      i += 1
    }
  }
  return { runs, unclosedAt }
}
