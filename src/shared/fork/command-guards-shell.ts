// Command guards (FORK.md, BAD-686): a conservative reader for the shell text of an agent's Bash
// call. It never runs anything. It splits the text into simple commands (words), looks through
// wrappers (sudo, env, xargs, bash -c, eval, tmux: command-guards-wrappers.ts) and tracks `cd`, and says when it could not read the
// text so the rules can refuse a risky verb they cannot see into. Heredoc bodies are data unless
// the command that reads them may run them (a shell, ssh, a pipe into one, a process substitution).

import type { ContainerMount } from './command-guards-containers'
import {
  NO_ID_FLOW,
  idSources,
  noteIdVariables,
  pipelineStart,
  type IdFlow
} from './command-guards-id-sources'
import { ruledName } from './command-guards-orca-names'
import {
  commandReadings,
  noteCommandVars,
  valuesBefore,
  type CommandVars
} from './command-guards-command-vars'
import { isUnseenProgram } from './command-guards-unseen'
import { BracketPlaces, changeFolder, joinFolder, type Place } from './command-guards-place'
import { stopsProcesses } from './command-guards-stop-processes'
import { PartPlaces } from './command-guards-subshells'
import { tokenize, type Segment } from './command-guards-tokens'
import { substitutionsIn } from './command-guards-substitutions'
import {
  ASSIGNMENT,
  COMPOUND_ENDS,
  COMPOUND_WORDS,
  VARIABLE_SETTERS,
  baseName,
  blank,
  brief,
  exactName,
  expandKnown,
  functionNames,
  isLiteral,
  isShellReader,
  type Vars
} from './command-guards-words'
import { shellScripts, unwrap, type Unwrapped } from './command-guards-wrappers'

export type SimpleCommand = {
  /** The command's base name: `/bin/rm` is `rm`. */
  name: string
  args: string[]
  /** The directory the call starts in, after the `cd`s before it; null when a `cd` was unreadable. */
  cwd: string | null
  /** BAD-2252: a folder of the same checkout, when only `cwd` is unknown (`cd` to its top level). */
  repo?: string
  /** The arguments also come from standard input (xargs), so the paths are unknown. */
  stdinArgs: boolean
  /** BAD-1723: the command runs in a container with host folders in it; `cwd` is then the
   *  container's. Absent: it runs on this machine. */
  container?: CommandContainer
  /** BAD-2282: the program is a variable or substitution whose value the call does not show: the word
   *  as written. */
  unseen?: string
  /** BAD-2203: on a command that stops processes, the commands its process ids come from. */
  idsFrom?: SimpleCommand[]
}

/** A container's host mounts (the host words with known variables put in) and the folder on this
 *  machine its runner was started from, which a relative host word starts at. */
export type CommandContainer = { mounts: ContainerMount[]; hostCwd: string | null }

/** What could not be read: the part of the text and why, so the agent can reword it. */
export type ShellProblem = {
  why: string
  part: string
  /** The text the problem sits in, without heredoc bodies that are data: where a risky word counts. */
  scope: string
  /** BAD-1480: the reader gave up on a command it found (a wrapper it cannot read, nesting, too
   *  many commands), so any verb may be hidden there; false for a syntax slip (a quote left open). */
  gaveUp: boolean
}

export type ShellRead = {
  commands: SimpleCommand[]
  readable: boolean
  problem: ShellProblem | null
}

const MAX_DEPTH = 5
// BAD-2178: a substitution inside another is a common form, a wrapper inside another is not.
const SUBSTITUTION_DEPTH = 0.5
const MAX_COMMANDS = 200
const REDIRECT = /^\d*[<>]/

/** Drops redirections (`2>&1`, `> file`) with their target word. */
function withoutRedirects(words: string[]): string[] {
  const kept: string[] = []
  for (let i = 0; i < words.length; i += 1) {
    if (REDIRECT.test(words[i])) {
      if (/^\d*[<>]+$/.test(words[i])) {
        i += 1
      }
      continue
    }
    kept.push(words[i])
  }
  return kept
}

type ReadState = {
  out: SimpleCommand[]
  readable: boolean
  home: string | null
  problem: ShellProblem | null
  /** The whole tool call: past the command limit, any of it may be a dropped command. */
  root: string
  tooMany: boolean
  /** The functions the whole call defines: a substitution may run one (BAD-2178). */
  functions: ReadonlySet<string>
  /** BAD-2282: what the whole call shows each variable to hold. */
  commandVars: CommandVars
}

function fail(state: ReadState, why: string, part: string, scope: string, gaveUp = true): void {
  state.readable = false
  if (!state.problem || (gaveUp && !state.problem.gaveUp)) {
    state.problem = { why, part: brief(part), scope, gaveUp }
  }
}

/** BAD-2302: reads what one command runs with the variables `given` to it alone; a value the call set
 *  before stays possible, since in double quotes the outer shell puts that one in. */
function readGiven(state: ReadState, given: CommandVars, run: () => void): void {
  const { commandVars } = state
  const before = [...given.keys()].map((name) => [name, commandVars.get(name)] as const)
  for (const [name, values] of given) {
    commandVars.set(name, [...values, ...(commandVars.get(name) ?? [])])
  }
  run()
  for (const [name, values] of before) {
    if (values) {
      commandVars.set(name, values)
    } else {
      commandVars.delete(name)
    }
  }
}

/** Whether the pipeline this segment feeds ends in something that may run its input as commands. */
function feedsShell(segments: Segment[], index: number, vars: Vars): boolean {
  for (let i = index; segments[i]?.end === '|' && i + 1 < segments.length; i += 1) {
    const next = segments[i + 1]
    const unwrapped = unwrap(withoutRedirects(next.words))
    if (
      COMPOUND_WORDS.has(next.words[0] ?? '') ||
      (unwrapped !== null && isShellReader(unwrapped.words, vars))
    ) {
      return true
    }
  }
  return false
}

function read(
  input: string,
  startCwd: string | null,
  state: ReadState,
  depth: number,
  exec: boolean,
  inherited: Vars,
  container: CommandContainer | null,
  flow: IdFlow = NO_ID_FLOW
): void {
  if (depth > MAX_DEPTH) {
    fail(state, 'it nests wrappers (bash -c, eval, $( )) too deeply', input, input)
    return
  }
  const tokens = tokenize(input)
  const trouble: { why: string; part: string }[] = []
  const dataRanges: [number, number][] = []
  if (tokens.unclosedAt >= 0) {
    trouble.push({
      why: 'a quote is never closed',
      part: input.slice(tokens.unclosedAt)
    })
  }
  if (tokens.openSubstitutionAt >= 0) {
    trouble.push({
      why: 'a $( is never closed',
      part: input.slice(tokens.openSubstitutionAt)
    })
  }
  if (tokens.badHeredoc) {
    trouble.push({ why: 'a << has no delimiter word after it', part: input })
  }
  const { segments } = tokens
  const vars: Vars = new Map(inherited)
  const functions = new Set([...state.functions, ...functionNames(input)])
  let compound = false
  let place: Place = { cwd: startCwd, repo: startCwd, stack: [] }
  const brackets = new BracketPlaces()
  const parts = new PartPlaces(segments)
  const idVars = new Map(flow.vars)
  const outAt: number[] = []
  const dynamic = segments.some((seg) => {
    const first = unwrap(withoutRedirects(seg.words))?.words[0]
    return first !== undefined && VARIABLE_SETTERS.has(baseName(first))
  })
  segments.forEach((seg, index) => {
    outAt.push(state.out.length)
    // BAD-2252: a `cd` inside brackets ends with them; BAD-2302: so does one in a pipe or before `&`.
    place = parts.placeAt(index, brackets.placeIn(seg.bracket, place))
    const { cwd } = place
    const raw = withoutRedirects(seg.words)
    const readings = commandReadings(raw, state.commandVars)
    const previous = segments[index - 1]?.end ?? ''
    const settled = ['', ';', '\n'].includes(previous) && ['', ';', '\n', '&&'].includes(seg.end)
    if (COMPOUND_WORDS.has(seg.words[0] ?? '') || seg.end === '(' || seg.proc) {
      compound = true
    }
    const bare = raw.slice(raw.findIndex((word) => !COMPOUND_WORDS.has(word) && word !== '!'))
    const assigned = bare.length > 0 && bare.every((word) => ASSIGNMENT.test(word))
    const certain = depth === 0 && settled && !compound && seg.bracket === null
    noteCommandVars(state.commandVars, segments, index, raw, certain)
    const exported = bare[0] === 'export' || bare[0] === 'readonly' ? bare.slice(1) : null
    for (const word of assigned ? bare : (exported ?? [])) {
      const eq = word.indexOf('=')
      if (eq > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(word.slice(0, eq))) {
        const value = expandKnown(word.slice(eq + 1), vars)
        vars.set(
          word.slice(0, eq),
          !dynamic && settled && !compound && isLiteral(value) ? value : null
        )
      }
    }
    for (const word of raw.slice(0, 1)) {
      const name = /^([A-Za-z_][A-Za-z0-9_]*)\+=/.exec(word)?.[1]
      if (name) {
        vars.set(name, null)
      }
    }
    if (dynamic) {
      vars.clear()
    }
    // BAD-1723: a container with host folders in it; one started inside another container sees
    // that container's paths, so its host folders are unknown.
    const viewOf = (reading: NonNullable<Unwrapped> | undefined): CommandContainer | null =>
      reading?.container
        ? {
            mounts: reading.container.mounts.map((mount) => ({
              guest: mount.guest,
              host: container || mount.host === null ? null : expandKnown(mount.host, vars)
            })),
            hostCwd: reading.cwdUnknown ? null : cwd
          }
        : container
    for (const text of seg.runs) {
      read(text, cwd, state, depth + SUBSTITUTION_DEPTH, exec, vars, container, {
        feed: flow.feed,
        vars: idVars
      })
    }
    const own = state.out.slice(outAt[index])
    const piped = state.out.slice(outAt[pipelineStart(segments, index)], outAt[index])
    noteIdVariables(idVars, raw, own, piped)
    const runs =
      exec ||
      seg.proc ||
      COMPOUND_ENDS.has(seg.words[0] ?? '') ||
      readings.some(({ words }) => isShellReader(words, vars) || functions.has(words[0])) ||
      feedsShell(segments, index, vars)
    const given = valuesBefore(raw, state.commandVars)
    for (const doc of seg.docs) {
      if (runs || doc.unterminated) {
        readGiven(state, given, () =>
          read(doc.body, cwd, state, depth + 1, true, new Map(), viewOf(readings[0]))
        )
      } else if (doc.kind === 'heredoc') {
        dataRanges.push(doc.range)
      }
      if (!runs && !doc.unterminated && doc.kind === 'heredoc' && !doc.quoted) {
        const inside = substitutionsIn(doc.body)
        for (const text of inside.runs) {
          read(text, cwd, state, depth + SUBSTITUTION_DEPTH, false, vars, container)
        }
        if (inside.unclosedAt >= 0) {
          const part = doc.body.slice(inside.unclosedAt)
          fail(state, 'a $( in a heredoc is never closed', part, doc.body, false)
        }
      }
    }
    const told = new Set<string>()
    for (const unwrapped of readings) {
      if (state.out.length >= MAX_COMMANDS) {
        // BAD-1442: the commands past the limit go unread, so the whole call is unreadable. This
        // problem replaces an earlier one, whose scope may not hold the verb a dropped command uses.
        if (!state.tooMany) {
          state.tooMany = true
          state.readable = false
          state.problem = {
            why: `it holds more than ${MAX_COMMANDS} commands`,
            part: brief(raw.join(' ')),
            scope: state.root,
            gaveUp: true
          }
        }
        return
      }
      const { container: started } = unwrapped
      const view = viewOf(unwrapped)
      const [first, ...rest] = unwrapped.words
      const args = rest.map((arg) => expandKnown(arg, vars))
      // BAD-1622: Homebrew's grm, gsed and gfind meet the rules by their plain names.
      // BAD-2279: and the orca CLI by `orca`, whatever name it was started by.
      const name = ruledName(first)
      // BAD-1622: a runner moved the working directory (runuser -l, pnpm -r), so relative paths in
      // this command are unknown.
      // BAD-1723: in a container it starts in the container's working directory, and its home
      // is the container's, which the reader does not know.
      const home = view ? null : state.home
      const from = started ? started.workdir : cwd
      // BAD-2252: env -C and sudo -D name the folder the command runs in.
      const at = unwrapped.cwdUnknown
        ? null
        : (unwrapped.chdir ?? []).reduce<string | null>(
            (folder, dir) => joinFolder(folder, expandKnown(dir, vars), home),
            from
          )
      if (name === 'cd' || name === 'pushd' || name === 'popd') {
        // BAD-2180: `CD` is a program that moves nothing in a POSIX shell, and `cd` in PowerShell.
        place =
          exactName(first) !== name || unwrapped.cwdUnknown || readings.length > 1
            ? { cwd: null, repo: null, stack: [] }
            : changeFolder(name, args, place, home)
        continue
      }
      // BAD-2282: `${ORCA_CLI_COMMAND:-orca}` has two values and is one command.
      const same = JSON.stringify([name, args, at, unwrapped.stdinArgs])
      if (told.has(same)) {
        continue
      }
      told.add(same)
      const inner: IdFlow = { feed: piped.length > 0 ? piped : flow.feed, vars: idVars }
      const scripts = [...unwrapped.scripts, ...shellScripts(name, args)]
      if (name === 'eval') {
        scripts.push(args.join(' '))
      }
      const seen: Vars = new Map([...vars, ...[...given.keys()].map((key) => [key, null] as const)])
      for (const script of scripts) {
        readGiven(state, given, () => read(script, at, state, depth + 1, true, seen, view, inner))
      }
      if (unwrapped.unread) {
        fail(state, unwrapped.unread, raw.join(' '), blank(input, dataRanges))
      }
      const idsFrom = stopsProcesses(name)
        ? idSources(args, own, piped, { feed: flow.feed, vars: idVars })
        : []
      state.out.push({
        name,
        args,
        cwd: at,
        ...(at === null && from === null && !view && !unwrapped.cwdUnknown && place.repo
          ? { repo: place.repo }
          : {}),
        stdinArgs: unwrapped.stdinArgs,
        ...(name !== 'orca' && isUnseenProgram(first) ? { unseen: first } : {}),
        ...(view ? { container: view } : {}),
        ...(idsFrom.length > 0 ? { idsFrom } : {})
      })
    }
  })
  const scope = blank(input, dataRanges)
  for (const { why, part } of trouble) {
    fail(state, why, part, scope, false)
  }
}

/** The simple commands of `command`, and whether all of it could be read. */
export function readShellCommands(
  command: string,
  startCwd: string | null,
  home: string | null
): ShellRead {
  const state: ReadState = {
    out: [],
    readable: true,
    home,
    problem: null,
    root: command,
    tooMany: false,
    functions: functionNames(command),
    commandVars: new Map()
  }
  read(command, startCwd, state, 0, false, new Map(), null)
  return {
    commands: state.out,
    readable: state.readable,
    problem: state.problem
  }
}
