// BAD-2107 (FORK.md "A chat is named only from its own process"): whose each process left running in
// a pane is once somebody else types there. Pure; terminal-agent-typed.ts keeps the result.
// Keep electron out of this file: orcad loads it.
import type { HeldProcess, PaneProcess } from './pane-process-snapshot'

/** An agent in words, and the chat it is: null when it is none, absent when that is not known. */
export type PaneAgent = { by: string; chat?: string | null }

/** The pane's held processes after a line typed there. `below` is what ran just before the line,
 *  (null: not read), `was` the agent whose pane it was, `typist` the agent who typed (null: a person).
 *  Each process stays with the agent that left it, but one that may run the line becomes the typing
 *  agent's; not read, any may. */
export function forkHeldAfterLine(
  before: readonly HeldProcess[],
  below: readonly PaneProcess[] | null,
  was: PaneAgent | undefined,
  typist: PaneAgent | null
): HeldProcess[] {
  const own = ({ by, chat }: PaneAgent): PaneAgent => ({ by, chat })
  if (!below) {
    return before.map((proc) => (typist ? { ...proc, ...own(typist) } : proc))
  }
  const after = new Map(before.map((proc) => [proc.pid, proc]))
  for (const { pid, started, readsLine } of below) {
    const known = after.get(pid)
    const kept = known?.started === started ? known : undefined
    if (typist && readsLine && (kept || was)) {
      after.set(pid, { pid, started, ...own(typist) })
    } else if (!kept && was) {
      after.set(pid, { pid, started, ...own(was) })
    }
  }
  return [...after.values()]
}

/** Whose a pane is: the agent whose line is the last there, since when (epoch ms), and what agents
 *  left running there. */
export type PaneOwner = PaneAgent & { since: number }
export type PaneState = { owner?: PaneOwner; held: HeldProcess[] }

/** A line somebody submitted at `since`, and what ran in the pane just before it. */
export type PaneLine = { since: number; below: PaneProcess[] | null }

/** BAD-2277: stands for whoever typed a line while that is still being found out, and in a record
 *  the host left like that when it stopped. */
export const FORK_TYPIST_PENDING: PaneAgent = {
  by: 'somebody this host is still finding out about',
  chat: null
}
export const FORK_TYPIST_LOST: PaneAgent = { by: 'somebody this host could not name', chat: null }

/** The pane after a line of `typist` (null: a person, whose line makes the pane theirs). */
export function forkPaneAfterLine(
  state: PaneState,
  { since, below }: PaneLine,
  typist: PaneAgent | null
): PaneState {
  const { owner, held } = state
  if (!typist) {
    return owner ? { held: forkHeldAfterLine(held, below, owner, null) } : state
  }
  const { by, chat } = typist
  const another = owner !== undefined && (owner.by !== by || owner.chat !== chat)
  if (owner && !another && since >= owner.since && held.length === 0) {
    return state
  }
  return {
    owner:
      !owner || another || since < owner.since
        ? { by, chat, since: Math.min(since, owner?.since ?? since) }
        : owner,
    held: another || held.length > 0 ? forkHeldAfterLine(held, below, owner, typist) : held
  }
}

// `sh`, `bash`, `-zsh`, `node`, `python3.12`: programs that run a script, or read commands when given none.
const INTERPRETER = /^-?(?:(?:ba|z|da|k|fi)?sh|node|python[\d.]*)$/

/** Whether a command line runs a script or a given command, so a line typed at it is not run by it.
 *  Any other program (a bare shell, an editor, ssh, tmux) may run what is typed. */
export function forkRunsGivenScript(command: string | null | undefined): boolean {
  const [program = '', first = ''] = command?.trim().split(/\s+/) ?? []
  const isScript = first === '-c' || (first !== '' && !first.startsWith('-') && first !== 'inspect')
  return INTERPRETER.test(program.split('/').pop() ?? '') && isScript
}
