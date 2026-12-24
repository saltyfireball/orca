import {
  describeTerminalExitCause,
  OPERATOR_CLOSE_EXIT_CAUSE
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

// Fork (BAD-681): pty-exit-worker-observation.ts's exit kinds, through this import for its line cap.
export * as fork from '../../../../shared/fork/worker-retry'

// Fork (BAD-2102): the exit kind keeps a worker closed on purpose from being started again.
export const CLOSED_WORKER_GONE = {
  reason: 'lost',
  cause: 'it was closed in Orca',
  exitKind: 'operator_close'
} as const

/** Fork (BAD-681): an agent whose session could not reconnect, with the kind the retry rule reads. */
export const lostSessionGone = (cause: string) =>
  ({ reason: 'lost', cause, exitKind: 'agent_lost' }) as const

/** How a worker's proven agent end settles its Dispatch; `closed`: someone is closing its terminal. */
export function agentExitEnding(closed: boolean) {
  return closed
    ? {
        error: describeTerminalExitCause(OPERATOR_CLOSE_EXIT_CAUSE),
        options: { terminationReason: OPERATOR_CLOSE_EXIT_CAUSE.kind },
        gone: CLOSED_WORKER_GONE
      }
    : {
        error: "The worker's agent exited",
        gone: {
          reason: 'exited' as const,
          cause: 'its agent exited; its terminal is still open',
          exitKind: 'agent_exited' as const // Fork (BAD-681)
        }
      }
}
