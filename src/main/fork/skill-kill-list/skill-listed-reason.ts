// BAD-2126: why a skill package may not be installed. The kill list store and the entry matching sit in
// the plugins' chunk, which the build keeps out of install code, so they load at an install only.
import { readSkillBlockState } from './skill-block-records'

/** The kept list's reason for this digest, else what is in force from an earlier one; null when free. */
export async function listedSkillReason(dataDir: string, digest: string): Promise<string | null> {
  const [{ PluginKillListStore }, { findKilledSkill }] = await Promise.all([
    import('../../plugins/catalog/plugin-kill-list-store'),
    import('../../../shared/fork/skill-kill-list')
  ])
  const unreadable = (error: unknown): null => {
    console.warn('[skills] the cached safety list could not be read for an install:', error)
    return null
  }
  const list = await new PluginKillListStore(dataDir).read().catch(unreadable)
  const entry = findKilledSkill(list?.skills ?? [], { digest })
  if (entry) {
    return entry.reason
  }
  const state = await readSkillBlockState(dataDir).catch(unreadable)
  return state?.blocks.find((block) => block.digest === digest)?.reason ?? null
}
