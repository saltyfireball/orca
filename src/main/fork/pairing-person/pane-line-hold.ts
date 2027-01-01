// BAD-2383 (FORK.md "Pairing and device approval need a person", the mark lasts): a line typed in a pane an
// agent may have left something in waits until what runs there is read, and every later write to that
// pane waits behind it, in upstream's queue for held input. The main thread waits for nothing.
// Keep electron out of this file: orcad loads it.
import { forkIsPersonLine, forkPaneNeedsRead, forkRunningBeforeLine } from './terminal-agent-typed'

type HeldInput = Map<string, Promise<void>> | undefined
type PaneInput = { id: string; inputKind: string; data: string }

const readFor = new WeakMap<object, ReturnType<typeof forkRunningBeforeLine>>()

function holdBehind(held: HeldInput, ptyId: string, read: () => Promise<unknown> | null): void {
  if (!held) {
    return
  }
  const prior = held.get(ptyId)
  const tail = (prior ? prior.then(read, read) : Promise.resolve(read())).then(
    () => {},
    () => {}
  )
  held.set(ptyId, tail)
  void tail.then(() => {
    if (held.get(ptyId) === tail) {
      held.delete(ptyId)
    }
  })
}

/** Before the window's keys are queued: a person's line in such a pane waits for the read. */
export function forkHoldRendererLine(held: HeldInput, input: PaneInput): void {
  if (forkIsPersonLine(input.inputKind, input.data) && forkPaneNeedsRead(input.id)) {
    holdBehind(held, input.id, () => {
      const read = forkRunningBeforeLine(input.id)
      readFor.set(input, read)
      return read
    })
  }
}

/** What was read for this input; undefined when it was not held. */
export const forkReadForLine = (
  input: object
): ReturnType<typeof forkRunningBeforeLine> | undefined => readFor.get(input)

/** A write noted already: it waits for `read`, and the next ones behind it. */
export function forkHoldRuntimeWrite(
  held: HeldInput,
  ptyId: string,
  read: Promise<unknown> | null
): void {
  if (read) {
    holdBehind(held, ptyId, () => read)
  }
}
