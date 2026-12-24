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

// `sh`, `bash`, `-zsh`, `node`, `python3.12`: programs that run a script, or read commands when given none.
const INTERPRETER = /^-?(?:(?:ba|z|da|k|fi)?sh|node|python[\d.]*)$/

/** Whether a command line runs a script or a given command, so a line typed at it is not run by it.
 *  Any other program (a bare shell, an editor, ssh, tmux) may run what is typed. */
export function forkRunsGivenScript(command: string | null | undefined): boolean {
  const [program = '', first = ''] = command?.trim().split(/\s+/) ?? []
  const isScript = first === '-c' || (first !== '' && !first.startsWith('-') && first !== 'inspect')
  return INTERPRETER.test(program.split('/').pop() ?? '') && isScript
}
