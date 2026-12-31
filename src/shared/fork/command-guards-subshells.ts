// Command guards (FORK.md, BAD-2302): the parts of a command line that a shell runs beside itself: a
// list ended by `&` and each part of a pipe. A `cd` in one ends with it. Pure.

import { posix } from 'node:path'
import type { Place } from './command-guards-place'
import { isWithinBracket as isWithin, type Bracket, type Segment } from './command-guards-tokens'

type Part = {
  first: number
  last: number
  bracket: Bracket | null
  /** The last part of a pipe, which bash runs beside itself and zsh does not. */
  either: boolean
}

/** An open bracket, block (`{`, `if`, `for`) or the whole text, and where its list and pipe part began. */
type Frame = { bracket: Bracket | null; list: number; part: number; piped: boolean }

const OPENS = new Set(['{', 'if', 'for', 'while', 'until', 'case', 'select'])
const CLOSES = new Set(['}', 'fi', 'done', 'esac'])
const BETWEEN = new Set(['then', 'else', 'elif', 'do', '!', 'time'])
/** What follows these is their own word list, not a command. */
const TAKES_WORDS = new Set(['for', 'case', 'select'])

/** `sub/..` is where it started. */
const isSameFolder = (a: string | null, b: string | null): boolean =>
  a === b || (a !== null && b !== null && posix.join(a, '/') === posix.join(b, '/'))

/** The `&` of `2>&1`, `>&2` and `&> file` ends nothing. */
const isRedirectSign = (segment: Segment, next: Segment | undefined): boolean =>
  /[<>]$/.test(segment.words.at(-1) ?? '') || /^[<>]/.test(next?.words[0] ?? '')

/** The parts of `segments`, each inner one before the one around it. */
function subshellParts(segments: readonly Segment[]): Part[] {
  const parts: Part[] = []
  const frames: Frame[] = [{ bracket: null, list: 0, part: 0, piped: false }]
  const enter = (bracket: Bracket | null, at: number): void => {
    while (frames.length > 1 && !isWithin(bracket, frames.at(-1)!.bracket)) {
      frames.pop()
    }
    const inside: Bracket[] = []
    for (let b = bracket; b && b !== frames.at(-1)!.bracket; b = b.outer) {
      inside.unshift(b)
    }
    for (const each of inside) {
      frames.push({ bracket: each, list: at, part: at, piped: false })
    }
  }
  const separate = (end: string, last: number): void => {
    const frame = frames.at(-1)!
    const { bracket } = frame
    if (end === '|' || frame.piped) {
      parts.push({ first: frame.part, last, bracket, either: end !== '|' })
    }
    if (end === '&') {
      parts.push({ first: frame.list, last, bracket, either: false })
    }
    frame.piped = end === '|'
    frame.part = last + 1
    frame.list = ['|', '&&', '||'].includes(end) ? frame.list : last + 1
  }
  segments.forEach((segment, index) => {
    enter(segment.bracket, index)
    for (const word of segment.words) {
      if (OPENS.has(word)) {
        frames.push({ bracket: segment.bracket, list: index, part: index, piped: false })
      } else if (CLOSES.has(word)) {
        if (frames.length > 1 && frames.at(-2)!.bracket === segment.bracket) {
          frames.pop()
        }
      } else if (!BETWEEN.has(word)) {
        break
      }
      if (TAKES_WORDS.has(word)) {
        break
      }
    }
    const next = segments[index + 1]
    if (segment.after) {
      for (const { end, bracket } of segment.after) {
        if (end !== '&' || !isRedirectSign(segment, next)) {
          enter(bracket, index)
          separate(end, index)
        }
      }
    } else if (segment.end === ')') {
      // A `case` pattern: what follows is a list of its own.
      if (next?.bracket === segment.bracket) {
        separate(';', index)
      }
    } else if (segment.end !== '(' && !(segment.end === '&' && isRedirectSign(segment, next))) {
      separate(segment.end, index)
    }
  })
  return parts
}

/** The folder each part was entered with, to go back to after it. */
export class PartPlaces {
  private readonly starts = new Map<number, Part[]>()
  private readonly ends = new Map<number, Part[]>()
  private readonly before = new Map<Part, Place>()

  constructor(private readonly segments: readonly Segment[]) {
    for (const part of subshellParts(segments)) {
      for (const [map, at] of [
        [this.starts, part.first],
        [this.ends, part.last]
      ] as const) {
        map.set(at, [...(map.get(at) ?? []), part])
      }
    }
  }

  /** The place of command `index`, where the brackets before it left off at `place`. */
  placeAt(index: number, place: Place): Place {
    let at = place
    for (const part of this.ends.get(index - 1) ?? []) {
      const start = this.before.get(part)
      // A closed bracket around the part has already gone back further.
      if (start && isWithin(this.segments[index].bracket, part.bracket)) {
        at =
          part.either && !isSameFolder(at.cwd, start.cwd)
            ? { cwd: null, repo: null, stack: [] }
            : start
      }
    }
    for (const part of this.starts.get(index) ?? []) {
      this.before.set(part, at)
    }
    return at
  }
}
