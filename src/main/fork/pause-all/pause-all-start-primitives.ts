// Pause all (BAD-818, FORK.md "Pause all"): the names `pause-all-starters.test.ts` looks for in the
// code. A call of a gate function counts toward its file's gates in `PAUSE_ALL_STARTERS`; each call
// of a start primitive must be listed in `pause-all-start-sites.ts` with the starter it belongs to.

/** The functions that read the switch for a gate; a call of any counts toward its file's gates. */
export const PAUSE_ALL_GATE_FUNCTIONS = [
  'isForkPauseAllEngaged',
  'forkPauseAllRefusal',
  'forkRefuseTerminalWorkerWhilePaused',
  'assertForkPauseAllAllowsTerminalWorkerStart',
  'forkPauseAllSkipsScheduledRun',
  'forkPauseAllHoldsRoomHandOff',
  'forkPauseAllHoldsBotMail',
  'forkPauseAllRefusesConnectorTurn',
  'forkPauseAllHoldsLimitHandoff',
  'forkPauseAllHoldsIdleCompaction',
  'forkPauseAllHoldsWorkerWake',
  'forkPauseAllHoldsAccountSwitchRestart',
  'forkPauseAllHoldsRebootedTurn',
  'forkPauseAllHoldsWorkerAutoContinue',
  // The usage-limit continue's hold, which reads the switch, an agent guard and a draft.
  'forkUsageLimitHeld'
] as const

/** Calls that start agent work: a conversation, a launch, a room turn, an event run, a hand-off,
 *  a connector turn, a chat handoff or a legacy attach; or that get idle recovery's guarded send
 *  into an idle chat or terminal agent (its ports); or that start a restored terminal pane, which
 *  resumes its agent, or type the restart continue prompt into it (BAD-2080); or that run a second
 *  agent to guess the owner's next message (BAD-2102). */
export const PAUSE_ALL_START_PRIMITIVES = [
  'startConversation',
  'executeAgentLaunch',
  'deliverTurn',
  'runForEvent',
  'handOffGroupMentions',
  'seam.start',
  'seam.send',
  'forkChatHandoffService',
  'launchFederatedWorkerAgent',
  'idleRecoveryChatPort',
  'idleRecoveryTerminalPort',
  'idleRecoveryPorts',
  'ensureRestoredPaneStarted',
  'sendRestartContinuePrompt',
  'runSidecarPromptSuggestion'
] as const

export type PauseAllStartPrimitive = (typeof PAUSE_ALL_START_PRIMITIVES)[number]

/** The second kind of start (BAD-1378): a function that inserts a message and calls `notify` for an
 *  agent gives it a turn without calling a primitive above. A file that calls both is a mail wake
 *  site, listed in `pause-all-start-sites.ts` with the row that answers for it. */
export const PAUSE_ALL_MAIL_WAKE_CALLS = ['insertMessage', 'notify'] as const
