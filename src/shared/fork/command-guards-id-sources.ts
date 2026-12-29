// Command guards (FORK.md, BAD-2203): which commands a `kill` gets its process ids from, for the
// stop-other-processes rule: the pipe before it, a `$(...)` among its words, or a variable that was
// set or read from one of those. Pure.

import type { SimpleCommand } from './command-guards-shell'
import type { Segment } from './command-guards-tokens'
import { COMPOUND_ENDS, COMPOUND_WORDS } from './command-guards-words'

export type IdFlow = {
  /** What is piped into the wrapper (`xargs sh -c '...'`) this shell text runs in. */
  feed: readonly SimpleCommand[]
  /** The commands each variable's value came from. */
  vars: ReadonlyMap<string, readonly SimpleCommand[]>
}

export const NO_ID_FLOW: IdFlow = { feed: [], vars: new Map() }

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const SETTERS = new Set(['export', 'readonly', 'local', 'declare', 'typeset'])

/** The first segment of the pipeline `index` sits in; `index` itself when nothing is piped in. */
export function pipelineStart(segments: readonly Segment[], index: number): number {
  let start = index
  while (segments[start - 1]?.end === '|') {
    start -= 1
    // `{ ...; } | x` and `for ...; done | x`: back to where the block opened.
    if (COMPOUND_ENDS.has(segments[start].words[0] ?? '')) {
      while (start > 0 && !COMPOUND_WORDS.has(segments[start].words[0] ?? '')) {
        start -= 1
      }
    }
  }
  return start
}

function fromVariables(words: readonly string[], vars: IdFlow['vars']): readonly SimpleCommand[] {
  return words.flatMap((word) =>
    [...word.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)].flatMap(
      (match) => vars.get(match[1]) ?? []
    )
  )
}

/** Notes in `vars` what a segment's words set: assignments, `for NAME in`, `read NAME` from a pipe. */
export function noteIdVariables(
  vars: Map<string, readonly SimpleCommand[]>,
  words: readonly string[],
  own: readonly SimpleCommand[],
  feed: readonly SimpleCommand[]
): void {
  const at = words.findIndex((word) => !COMPOUND_WORDS.has(word) || word === 'for')
  const [first = '', ...rest] = words.slice(Math.max(at, 0))
  // One command once: `A=$A$A` over and over would double the list each time.
  const set = (name: string, from: readonly SimpleCommand[]): void => {
    if (NAME.test(name)) {
      vars.set(name, [...new Set(from)])
    }
  }
  if (first === 'for' && rest[1] === 'in') {
    set(rest[0], [...own, ...fromVariables(rest.slice(2), vars)])
    return
  }
  if (words.includes('read')) {
    words.slice(words.indexOf('read') + 1).forEach((name) => set(name, feed))
    return
  }
  for (const word of SETTERS.has(first) ? rest : [first, ...rest]) {
    const eq = word.indexOf('=')
    if (eq <= 0 || !NAME.test(word.slice(0, eq))) {
      break
    }
    set(word.slice(0, eq), [...own, ...fromVariables([word.slice(eq + 1)], vars)])
  }
}

/** The commands one call's process ids come from. */
export function idSources(
  args: readonly string[],
  own: readonly SimpleCommand[],
  piped: readonly SimpleCommand[],
  flow: IdFlow
): SimpleCommand[] {
  // Inside `xargs sh -c '...'` the ids are `{}` or `$1`; a plain id is the script's own.
  const placeholder = args.some((arg) => !/^(-.*|%.+|\d+)$/.test(arg))
  return [
    ...new Set([
      ...own,
      ...piped,
      ...fromVariables(args, flow.vars),
      ...(piped.length === 0 && placeholder ? flow.feed : [])
    ])
  ]
}
