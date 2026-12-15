// BAD-1825 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): the
// process walk ends as a person at the shell of an Orca pane, so an agent that opened a plain pane
// with a command (`orca terminal create --command`) or submitted a line into one (`orca terminal
// send --enter`) had its owner command read as the person's. The host marks such a pane, here and
// not in the pane's environment, and the walk reads a command in it as the agent's until a person
// submits a line there (the window's keys, a phone, a paired window).
// Keep electron out of this file: orcad loads it.
import { listRegisteredPtys } from '../../memory/pty-registry'

const typedBy = new Map<string, string>()
const creates = new Set<Promise<unknown>>()
// An agent's create is awaited this long by a walk that ends at an unmarked pane.
const CREATE_WAIT_MS = 10_000

/** Records that an agent (`by`, in words) typed a line into this pane, or started it with a command. */
export function forkMarkPaneAgentTyped(ptyId: string, by: string): void {
  const live = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
  for (const id of typedBy.keys()) {
    if (!live.has(id)) {
      typedBy.delete(id)
    }
  }
  typedBy.set(ptyId, by)
}

/** A person submitted a line in this pane: what runs there from now is theirs again. */
export function forkClearPaneAgentTyped(ptyId: string): void {
  typedBy.delete(ptyId)
}

/** The window's own keys: a line a person submits (`driving` input with a return) clears the mark.
 *  Startup commands (`launch`) and a program's query replies are not a person's line. */
export function forkNoteRendererPaneInput(ptyId: string, inputKind: string, data: string): void {
  if (inputKind === 'driving' && forkSubmitsLine(data)) {
    forkClearPaneAgentTyped(ptyId)
  }
}

/** Tests only: how many agent creates with a command are in flight. */
export function forkAgentCreatesInFlight(): number {
  return creates.size
}

/** Whether `data` written to a terminal submits a line. */
export function forkSubmitsLine(data: string | undefined, enter?: boolean): boolean {
  return enter === true || (data !== undefined && /[\r\n]/.test(data))
}

/** An agent's create with a command runs `run`; a walk that ends at a pane waits for it to be marked. */
export async function forkTrackAgentCreate<T>(run: Promise<T>): Promise<T> {
  creates.add(run)
  try {
    return await run
  } finally {
    creates.delete(run)
  }
}

/** Who typed what runs in this pane, when an agent did; null when it is a person's. */
export async function forkPaneAgentTyped(ptyId: string): Promise<string | null> {
  if (!typedBy.has(ptyId) && creates.size > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.allSettled(creates),
      new Promise((resolve) => {
        timer = setTimeout(resolve, CREATE_WAIT_MS)
      })
    ])
    clearTimeout(timer)
  }
  return typedBy.get(ptyId) ?? null
}
