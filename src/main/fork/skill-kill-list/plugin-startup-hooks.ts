// BAD-2126: main-process-plugins.ts takes the kill list service and the fork's hook from here, one
// import line for both (the BAD-1640 pattern).
import type { Store } from '../../persistence/loading-store/store'
import type { PluginKillListService } from '../../plugins/catalog/plugin-kill-list-service'
import { forkWatchSkillKillList, type AskAboutSkillBlock } from './skill-kill-list-watch'

export { PluginKillListService } from '../../plugins/catalog/plugin-kill-list-service'

/** The list's skills are refused, and switched off where they are installed; returns the stop. */
export function watchSkillKillList(
  killList: PluginKillListService,
  dataDir: string,
  store: Store,
  askOwner?: AskAboutSkillBlock
): () => void {
  return forkWatchSkillKillList({ killList, dataDir, store, askOwner }).stop
}
