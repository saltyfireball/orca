// Command guards (FORK.md, BAD-2252): the folder a shell command runs in, followed through `cd`,
// `pushd`, `popd` and subshells. A form that depends on what the shell did before this command
// (`cd -`, `pushd +1`, a variable) leaves the folder unknown, which the delete and history rules refuse.

import type { Bracket } from './command-guards-tokens'

export type Place = {
  /** The folder commands run in; null when it cannot be told. */
  cwd: string | null
  /** A folder of the same checkout when only the exact folder is unknown (`cd` to its top level). */
  repo: string | null
  /** The folders `pushd` left, which `popd` goes back to. */
  stack: readonly (string | null)[]
}

/** The folder each open bracket was entered with, to go back to when it closes. */
export class BracketPlaces {
  private current: Bracket | null = null
  private readonly before = new Map<Bracket, Place>()

  /** The place of a command in `next`, where the command before it left off at `place`. */
  placeIn(next: Bracket | null, place: Place): Place {
    let at = place
    let shared = next
    const entered: Bracket[] = []
    while (shared !== this.current) {
      if (shared && shared.depth > (this.current?.depth ?? 0)) {
        entered.push(shared)
        shared = shared.outer
      } else if (this.current) {
        at = this.before.get(this.current) ?? at
        this.current = this.current.outer
      }
    }
    for (const bracket of entered) {
      this.before.set(bracket, at)
    }
    this.current = next
    return at
  }
}

const MAX_STACK = 50
const UNKNOWN = { cwd: null, repo: null }
/** `-`, `+1`, `-2`: a place in the shell's own list of folders. */
const STACK_FORM = /^(-|[-+]\d+)$/
const TOP_LEVEL = /^(\$\(|`)\s*git rev-parse --show-toplevel(\s+2>\s*\/dev\/null)?\s*(\)|`)$/

/** Whether a word is the top folder of the checkout the command is in. */
export const isTopLevel = (word: string): boolean => TOP_LEVEL.test(word)

/** `target` as seen from `cwd`; null when it, or a needed `cwd`, is unknown. */
export function joinFolder(cwd: string | null, target: string, home: string | null): string | null {
  const word = target
    .replace(/^\$(HOME|\{HOME\})(?=\/|$)/, '~')
    .replace(/^\$(PWD|\{PWD\})(?=\/|$)/, '.')
  if (word === '~' || word.startsWith('~/')) {
    return home === null ? null : `${home}${word.slice(1)}`
  }
  if (/[$`*?[]/.test(word) || word.startsWith('~')) {
    return null
  }
  // BAD-1723: an absolute folder needs no known start (a container's unknown working directory).
  if (word.startsWith('/')) {
    return word
  }
  return cwd === null ? null : `${cwd.replace(/\/+$/, '')}/${word}`
}

/** The folder after `cd`, `pushd` or `popd` with these arguments. */
export function changeFolder(
  name: string,
  args: readonly string[],
  from: Place,
  home: string | null
): Place {
  if (args.some((arg) => STACK_FORM.test(arg))) {
    return { ...UNKNOWN, stack: name === 'cd' ? from.stack : [] }
  }
  if (name === 'popd') {
    const cwd = from.stack.at(-1) ?? null
    return { cwd, repo: cwd, stack: from.stack.slice(0, -1) }
  }
  const target = args.find((arg) => !arg.startsWith('-'))
  if (target === undefined && name === 'pushd') {
    return { ...UNKNOWN, stack: [] }
  }
  const stack = name === 'pushd' ? [...from.stack, from.cwd].slice(-MAX_STACK) : from.stack
  if (target !== undefined && isTopLevel(target)) {
    return { cwd: null, repo: from.repo, stack }
  }
  const cwd = joinFolder(from.cwd, target ?? '~', home)
  return { cwd, repo: cwd, stack }
}
