// Fork (BAD-1316, FORK.md "A chat's agent is replaced once for a mode"): the mode a send's
// permission restart already made for, kept per submission so neither the continuation nor the
// fresh-input admission restarts its replacement for that mode again. Kept here because
// structured-agent-session-input-handover.ts sits at its line budget (v1.4.311 merge).
// One of the handover file's own imports comes through here too (v1.4.313 merge: max-lines).
export { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'

const restartedFor = new WeakMap<object, string>()

export function forkRestartedMode(submission: object): string | undefined {
  return restartedFor.get(submission)
}

/** Whether a send's permission change restarts its agent: not for a mode this submission already
 *  restarted for. True records the mode, since the restart follows. */
export function forkModeRestart(
  submission: object,
  permissionAcquire: boolean,
  mode: string | null | undefined
): boolean {
  if (!permissionAcquire || (mode ?? undefined) === restartedFor.get(submission)) {
    return false
  }
  if (mode) {
    restartedFor.set(submission, mode)
  }
  return true
}
