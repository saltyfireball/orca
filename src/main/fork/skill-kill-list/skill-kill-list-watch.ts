// BAD-2126: runs the skill pass on the kill list the plugin service holds, at start and after each
// refresh, and tells the owner once of each skill it stopped.
import type { PluginKillListService } from '../../plugins/catalog/plugin-kill-list-service'
import {
  getBotProjectDisabledSkills,
  mergeBotEffectiveSkillRepoIds
} from '../../bots/workspaces/bot-project-runtime-env'
import { botHomeFolder } from '../../bots/workspaces/bot-home'
import { relinkBotSkills } from '../../bots/skills/bot-skill-projects'
import type { Store } from '../../persistence/loading-store/store'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import type { SkillBlock } from './skill-block-records'
import { askAboutSkillBlock } from './skill-kill-list-notice'
import { skillLockFiles } from './installed-skills'
import { answerSkillBlock, runSkillKillListPass } from './skill-kill-list-pass'
import { watchSkillLocks } from './skill-lock-watch'

type WatchedStore = Pick<
  Store,
  'getBots' | 'getRepos' | 'getRepo' | 'getProjects' | 'getProjectHostSetups'
>

type WatchOptions = {
  killList: Pick<PluginKillListService, 'snapshot' | 'onChanged'>
  dataDir: string
  store: WatchedStore
  /** How often a skills lock file is looked at (BAD-2147). */
  lockPollMs?: number
}

/** True to use the skill anyway; null when nobody can be asked now. A window opened behind the owner's back would steal focus, so a background launch only logs. */
async function askOwner(block: SkillBlock, signal: AbortSignal): Promise<boolean | null> {
  return isBackgroundLaunch() ? null : askAboutSkillBlock(block, signal)
}

async function relinkBots(store: WatchedStore): Promise<void> {
  const { clearSkillDiscoveryCaches } =
    await import('../../skills/discovery/skill-discovery-target')
  clearSkillDiscoveryCaches()
  for (const bot of store.getBots()) {
    const skillProjects = mergeBotEffectiveSkillRepoIds(bot, store)
    if (skillProjects.length > 0) {
      const disabled = getBotProjectDisabledSkills(bot, store)
      await relinkBotSkills({ ...bot, skillProjects }, store.getRepos(), disabled)
    }
  }
}

/** Returns the stop, and `settled` for a caller that waits for the work and the answers so far. */
export function forkWatchSkillKillList(options: WatchOptions): {
  stop: () => void
  settled: () => Promise<void>
} {
  const { killList, dataDir, store } = options
  let hadList = killList.snapshot() !== null
  let work = Promise.resolve()
  let telling = Promise.resolve()
  const asking = new Set<string>()
  const stopped = new AbortController()
  // One at a time: a pass and an answer both rewrite the same record.
  const queue = (run: () => Promise<void>): void => {
    work = work
      .then(run)
      .catch((error: unknown) => console.warn('[skills] applying the safety list failed:', error))
  }
  const tell = async (blocks: readonly SkillBlock[]): Promise<void> => {
    for (const block of blocks) {
      const use = await askOwner(block, stopped.signal)
      if (use === null) {
        // Still untold: the next pass or start asks.
        blocks.forEach(({ folder }) => asking.delete(folder))
        return
      }
      queue(async () => {
        await answerSkillBlock(dataDir, block.folder, use)
        if (use) {
          await relinkBots(store)
        }
      })
      asking.delete(block.folder)
    }
  }
  const locks = watchSkillLocks(() => queue(pass), options.lockPollMs)
  const pass = async (): Promise<void> => {
    const list = killList.snapshot()
    if (!list) {
      return
    }
    const repos = store
      .getRepos()
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
    const places = {
      repos,
      botHomes: list.skills?.length ? store.getBots().map((bot) => botHomeFolder(bot)) : []
    }
    // Set first: a lock written during the pass runs another.
    if (!stopped.signal.aborted) {
      locks.set(list.skills?.length ? skillLockFiles(places).map((lock) => lock.file) : [])
    }
    const { untold, changed } = await runSkillKillListPass({ dataDir, list, hadList, places })
    hadList = true
    if (changed) {
      await relinkBots(store)
    }
    const news = untold.filter((block) => !asking.has(block.folder))
    news.forEach((block) => asking.add(block.folder))
    // Not waited for: the owner may leave the question open.
    telling = tell(news).catch((error: unknown) => {
      news.forEach((block) => asking.delete(block.folder))
      console.warn('[skills] telling the owner of a blocked skill failed:', error)
    })
  }
  queue(pass)
  const stopListening = killList.onChanged(() => queue(pass))
  const stop = (): void => {
    stopListening()
    locks.set([])
    stopped.abort()
  }
  const settled = async (): Promise<void> => {
    await work
    await telling
    await work
  }
  return { stop, settled }
}
