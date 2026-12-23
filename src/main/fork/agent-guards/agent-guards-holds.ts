// Agent guards (FORK.md, SLRM-2385): which agents a guard has paused, for the fork's own automatic
// senders to leave alone (idle recovery's wake, limit resume, unattended resume). In memory, kept
// by the guard service from its saved state. No imports, so any fork module may ask.

let held: ReadonlySet<string> = new Set()
let read = false
const listeners = new Set<() => void>()

/** A native chat's session id or a terminal agent's pane key. */
export function isForkAgentGuardHeld(id: string): boolean {
  return held.has(id)
}

/** False until the guard service has told its saved pauses: at start it runs after the recoveries. */
export function forkAgentGuardHoldsRead(): boolean {
  return read
}

/** Told after each time the guard service names its pauses (BAD-2080). */
export function onForkAgentGuardHoldsChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setForkAgentGuardHeld(ids: Iterable<string>): void {
  held = new Set(ids)
  read = true
  listeners.forEach((listener) => listener())
}

/** Tests: as a new process, before the guard service has told its pauses. */
export function resetForkAgentGuardHoldsForTests(): void {
  held = new Set()
  read = false
}
