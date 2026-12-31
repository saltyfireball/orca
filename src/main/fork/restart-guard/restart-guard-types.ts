// The restart guard's types (FORK.md "Restart guard"), apart from the machine that uses them.
import type { BusyChat } from './busy-chats'

export type RestartGuardKind = 'quit' | 'restart' | 'update'
/** BAD-1227: who asked, when it was not this app's own window or updater. */
export type RestartGuardSource = 'remote'
export type RestartGuardChoice = 'wait' | 'now' | 'cancel'
export type RestartGuardWaitingChoice = 'keep' | 'now' | 'stop'
export type RestartGuardRequestResult = 'proceed' | 'waiting' | 'cancelled'
/** How a wait ended: its intent ran ('proceeded') or the user stopped it ('stopped'). */
export type RestartGuardWaitEnd = 'proceeded' | 'stopped'

export type RestartGuardProgress = {
  kind: RestartGuardKind
  total: number
  remaining: BusyChat[]
}

/**
 * BAD-1136: what the guard did with a request, for the trace. `shown` is a dialog, `waiting` a
 * wait with no dialog, `skipped` neither (and `reason` says why).
 */
export type RestartGuardDecision = {
  kind: RestartGuardKind
  busy: readonly BusyChat[]
  /** `ended`: a wait ended by its cap or by a remote Restart Now or Stop Waiting (BAD-1335). */
  outcome: 'shown' | 'waiting' | 'skipped' | 'ended'
  reason:
    | 'busy'
    | 'when-idle'
    | 'no-busy'
    | 'only-questions'
    | 'approved'
    | 'dialog-open'
    | 'already-waiting'
    | 'capped'
    /** BAD-2314: only schedules were left, and the wait had held for them long enough. */
    | 'schedule-capped'
    | 'remote-now'
    | 'remote-stop'
  /** Set for a request a phone or paired client made (BAD-1227). */
  source?: RestartGuardSource
  /** The cap a remote-started wait ran out (BAD-1335). */
  capMinutes?: number
}

export type BeforeQuitSignals = {
  defaultPrevented: boolean
  /** OS shutdown or logout: never block it, or macOS cancels the logout. */
  systemShutdown: boolean
  /** Another owner already committed this quit (signal, supervisor, update, teardown started). */
  committedElsewhere: boolean
}

export type RestartGuardDeps = {
  readBusyChats: (kind: RestartGuardKind) => BusyChat[]
  askBeforeRestart: (kind: RestartGuardKind, chats: BusyChat[]) => Promise<RestartGuardChoice>
  askWhileWaiting: (progress: RestartGuardProgress) => Promise<RestartGuardWaitingChoice>
  /** Reveals the window the dialog sits on; called before asking and on a repeated quit. */
  bringForward: () => void
  quitApp: () => void
  schedule: (run: () => void, ms: number) => () => void
  onProgress: (progress: RestartGuardProgress | null) => void
  /** Called once per wait, after onProgress(null), with the wait's kind (SLRM-1569). */
  onWaitEnded?: (kind: RestartGuardKind, end: RestartGuardWaitEnd) => void
  now: () => number
  onError: (error: unknown) => void
  onDecision?: (decision: RestartGuardDecision) => void
}
