// Pause all (BAD-685, BAD-1445; FORK.md "Pause all"): the names of the switch's files in the app's
// data folder. Shared so the command guards can refuse an agent's move or delete of them.

/** The switch. */
export const PAUSE_ALL_STATE_FILE_NAME = 'fork-pause-all.json'
/** The restart marker beside it: the engaged state, under a name that does not share its prefix. */
export const PAUSE_ALL_LATCH_FILE_NAME = 'fork-stop-latch.json'
