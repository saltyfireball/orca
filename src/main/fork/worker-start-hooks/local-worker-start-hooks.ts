// Fork hooks for local-worker-start.ts, kept here so the upstream file stays within its line budget.
import { forkRetryWorkerStartWhileBusy } from '../write-lock/busy-worker-start'

// Fork (BAD-799): a terminal worker start is refused while Pause all is on.
export { assertForkPauseAllAllowsTerminalWorkerStart } from '../pause-all/pause-all-terminal-worker-start'

/**
 * Fork (BAD-1691): `place` runs again while it fails on a locked database before anything was made.
 */
export function forkPlaceWhileBusy<A, T>(
  effects: readonly unknown[],
  place: (args: A) => Promise<T>
): (args: A) => Promise<T> {
  return (args) => forkRetryWorkerStartWhileBusy(effects, () => place(args))
}
