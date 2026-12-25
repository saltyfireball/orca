// BAD-1230 (FORK.md "Program Resume (OSC 7577)"): the shapes the Program Resume service is given
// and gives: its offer, why an offer is not made, the runtime host it attaches and its deps.
export type ProgramResumeOffer = {
  paneKey: string
  ptyId: string
  argv: readonly string[]
  cwd: string | null
  /** The workspace and tab the pane is in, so several restored panes are told apart. */
  pane: string | null
  /** Exactly what is typed into the pane. */
  line: string
  /** Whether a yes is kept for later restarts (BAD-2125). */
  remembers: boolean
}

export type ProgramResumeSkip =
  | 'setting-off'
  | 'own-resume'
  | 'pane-closed'
  | 'paused'
  | 'unsupported'
  | 'no-confirm'

/** What needs the runtime; attached once it settles. Until then offers wait. */
export type ProgramResumeHost = {
  resumeWorkOnRestart: () => boolean
  paused: () => boolean
  paneExists: (paneKey: string) => boolean
  /** The pane has Orca's own resume for a catalog agent (a saved agent session). */
  hasOwnResume: (paneKey: string) => boolean
  /** Null where no person can answer (a server); nothing is offered there. */
  confirm: ((offer: ProgramResumeOffer) => Promise<boolean>) | null
  write: (ptyId: string, data: string) => Promise<boolean> | boolean
  /** Calls back when Pause all is released; an offer it held is made then. */
  onPauseAllReleased?: (listener: () => void) => () => void
  describePane?: (paneKey: string) => string | null
  /** Every offer that is not made, with why (the trace row). */
  onSkip?: (skip: ProgramResumeSkip) => void
}

export type ProgramResumeDeps = {
  path: string | null
  nowMs: () => number
  runId: string
  platform: NodeJS.Platform
  /** A terminal running as root accepts no report (the protocol's elevated rule). */
  elevated: boolean
  promptWaitMs: number
  /** What the program's file holds now; null when it cannot be read here (BAD-2106) or
   *  runs other files (BAD-2125). */
  content: (executable: string, cwd: string | null, ptyId: string) => Promise<string | null>
}

export type SpawnCommitted = {
  paneKey: string | null
  ptyId: string
  isReattach: boolean
  /** The spawn carries a launch of its own (Orca resuming a catalog agent, or a startup command). */
  launches: boolean
}
