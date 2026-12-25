// BAD-1914 (FORK.md "The plugin kill list keeps upstream's entries"): upstream's service takes the
// newest fetched kill list whole, so a newer list that names fewer plugins (a provider's own empty
// list, a feed that lost upstream's entries) let a revoked plugin run again with no word. Now an
// entry the cached list had and the fetched one lacks stays in force for 30 days from the first
// list that dropped it, with a log line each refresh, and is let go after that with a log line. An
// entry that comes back clears its hold. The first-dropped dates live beside the cache. The list's
// skills (BAD-2126) are held the same way.
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  PLUGIN_KILL_LIST_ENTRY_LIMIT,
  type PluginKillList,
  type PluginKillListEntry
} from '../../../shared/plugins/catalog/plugin-kill-list'
import {
  skillKillListEntryKey,
  uniqueSkillKillListEntries
} from '../../../shared/fork/skill-kill-list'
import { writePluginFileAtomically } from '../../plugins/installation/plugin-atomic-file-write'

export const KILL_LIST_DROP_HOLD_MS = 30 * 24 * 60 * 60 * 1000
const HELD_FILE = 'fork-plugin-kill-list-held.json'

type HeldSince = Record<string, string>

async function readHeld(pluginsDataDir: string): Promise<HeldSince> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(pluginsDataDir, HELD_FILE), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {}
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (pair): pair is [string, string] =>
          typeof pair[1] === 'string' && Number.isFinite(Date.parse(pair[1]))
      )
    )
  } catch {
    // A missing or unreadable record starts each hold again: the safe direction.
    return {}
  }
}

function droppedEntries<T>(
  cached: readonly T[] | undefined,
  fetched: readonly T[] | undefined,
  keyOf: (entry: T) => string
): T[] {
  const named = new Set((fetched ?? []).map(keyOf))
  return (cached ?? []).filter((entry) => !named.has(keyOf(entry)))
}

/** The list to keep: `fetched`, plus each entry of `cached` it drops while that entry's hold runs. */
export async function forkHoldDroppedKillListEntries(
  pluginsDataDir: string,
  cached: PluginKillList | null,
  fetched: PluginKillList,
  now = Date.now()
): Promise<PluginKillList> {
  const pluginKey = (entry: PluginKillListEntry): string => entry.pluginKey
  const droppedPlugins = droppedEntries(cached?.plugins, fetched.plugins, pluginKey)
  const droppedSkills = droppedEntries(cached?.skills, fetched.skills, skillKillListEntryKey)
  const held = await readHeld(pluginsDataDir)
  if (droppedPlugins.length === 0 && droppedSkills.length === 0 && Object.keys(held).length === 0) {
    return fetched
  }
  const nextHeld: HeldSince = {}
  const stillHeld = (key: string): boolean => {
    const since = held[key] ?? new Date(now).toISOString()
    if (now - Date.parse(since) < KILL_LIST_DROP_HOLD_MS) {
      nextHeld[key] = since
      return true
    }
    console.warn(
      `[plugins] the plugin safety list has not named ${key} since ${since}; it is no longer blocked`
    )
    return false
  }
  const plugins = droppedPlugins.filter((entry) => stillHeld(pluginKey(entry)))
  const skills = droppedSkills.filter((entry) => stillHeld(skillKillListEntryKey(entry)))
  if (Object.keys(nextHeld).length > 0) {
    console.warn(
      `[plugins] the fetched plugin safety list drops ${Object.keys(nextHeld).join(', ')}; they stay blocked for 30 days from the first such list`
    )
  }
  await mkdir(pluginsDataDir, { recursive: true })
  await writePluginFileAtomically(
    join(pluginsDataDir, HELD_FILE),
    `${JSON.stringify(nextHeld, null, 2)}\n`
  )
  return {
    ...fetched,
    plugins: [...fetched.plugins, ...plugins].slice(0, PLUGIN_KILL_LIST_ENTRY_LIMIT),
    ...(skills.length > 0
      ? {
          skills: uniqueSkillKillListEntries([...(fetched.skills ?? []), ...skills]).slice(
            0,
            PLUGIN_KILL_LIST_ENTRY_LIMIT
          )
        }
      : {})
  }
}
