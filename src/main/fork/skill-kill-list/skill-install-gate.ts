// BAD-2126: an install or update of a skill the kill list names is refused with the list's reason,
// before anything is placed. It reads the list the plugin service last kept, so it also holds while
// the feed is unreachable.
import { findKilledSkill } from '../../../shared/fork/skill-kill-list'
import { PluginKillListStore } from '../../plugins/catalog/plugin-kill-list-store'
import { SkillInstallOperationError } from '../../skills/install/skill-install-operation-error'
import { readSkillBlockState, skillKillListDataDir } from './skill-block-records'

export const SKILL_KILL_LISTED_CODE = 'skill-install-kill-listed'

async function listedReason(dataDir: string, digest: string): Promise<string | null> {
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

/** Throws when the kill list names one of these skill packages. */
export async function forkRefuseListedSkills(
  skills: readonly { name: string; digest: string }[],
  dataDir = skillKillListDataDir()
): Promise<void> {
  if (!dataDir) {
    return
  }
  for (const skill of skills) {
    const reason = await listedReason(dataDir, skill.digest)
    if (reason) {
      throw new SkillInstallOperationError({
        category: 'admission',
        code: SKILL_KILL_LISTED_CODE,
        retryable: false,
        reason: `The safety list names "${skill.name}" as harmful: ${reason}`.slice(0, 1_500)
      })
    }
  }
}
