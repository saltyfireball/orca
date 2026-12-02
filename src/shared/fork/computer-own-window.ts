// BAD-1376 (FORK.md): `orca computer` input never reaches Orca's own windows (approval cards, guard
// switches, the stop switch); snapshots and screenshots of them stay allowed.

export type ForkComputerOwnWindowSettings = {
  /** Fork (BAD-1376): let `orca computer` click, type and press keys in Orca's own windows (for the owner's own live checks); unset is off. An agent cannot change it. */
  forkComputerUseAllowOrcaWindows?: boolean
}

/** Request field the host sets for the native providers; the agent's own value is always dropped. */
export const COMPUTER_ORCA_WINDOWS_ALLOWED_PARAM = 'orcaWindowsAllowed'
/** Request field with the pid of the Orca process that owns the sidecar, so Windows and Linux can tell its windows. */
export const COMPUTER_ORCA_PID_PARAM = 'orcaPid'

export function readComputerUseAllowOrcaWindows(source: unknown): boolean {
  return (
    typeof source === 'object' &&
    source !== null &&
    'forkComputerUseAllowOrcaWindows' in source &&
    source.forkComputerUseAllowOrcaWindows === true
  )
}
