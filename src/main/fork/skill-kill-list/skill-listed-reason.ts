// BAD-2126: why a skill package may not be installed. The kill list store and the entry matching sit in
// the plugins' chunk, which the build keeps out of install code, so they load at an install only.
import type { SkillKillListEntry } from '#shared/fork/skill-kill-list'
import { readSkillBlockState, type SkillBlock } from './skill-block-records'

const asEntry = ({ digest, repository, reason }: SkillBlock): SkillKillListEntry => ({
  digest: digest ?? undefined,
  repository,
  reason
})

/** The kept list's reason for this package or repository, else what is in force from an earlier one; null when free. */
export async function listedSkillReason(
  dataDir: string,
  skill: { digest: string } | { repository: string }
): Promise<string | null> {
  const [{ PluginKillListStore }, { findKilledSkill }] = await Promise.all([
    import('../../plugins/catalog/plugin-kill-list-store'),
    import('#shared/fork/skill-kill-list')
  ])
  const unreadable = (error: unknown): null => {
    console.warn('[skills] the cached safety list could not be read for an install:', error)
    return null
  }
  const list = await new PluginKillListStore(dataDir).read().catch(unreadable)
  const entry = findKilledSkill(list?.skills ?? [], skill)
  if (entry) {
    return entry.reason
  }
  const state = await readSkillBlockState(dataDir).catch(unreadable)
  // A record's repository is the one its lock named: an entry names both keys the same way.
  return state?.blocks.find((block) => findKilledSkill([asEntry(block)], skill))?.reason ?? null
}
