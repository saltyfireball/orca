// What each runtime loads into memory at its start, before anything restores or reads it: the Pause
// all switch and its notes (BAD-1643) and the fork tables of the orchestration database (BAD-1645).
import { installForkTablesAtStart } from './fork-tables/fork-tables-install'
import { installForkPauseAllState } from './pause-all/pause-all-state'

export async function installForkStartState(): Promise<void> {
  await Promise.all([installForkPauseAllState(), installForkTablesAtStart()])
}
