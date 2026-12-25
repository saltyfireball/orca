// BAD-2126: an install or update of a skill the kill list names is refused with the list's reason,
// before anything is placed. It reads the list the plugin service last kept, so it also holds while
// the feed is unreachable.
import { SkillInstallOperationError } from '../../skills/install/skill-install-operation-error'
import { skillKillListDataDir } from './skill-block-records'
import { listedSkillReason } from './skill-listed-reason'

export const SKILL_KILL_LISTED_CODE = 'skill-install-kill-listed'

/** Throws when the kill list names one of these skill packages. */
export async function forkRefuseListedSkills(
  skills: readonly { name: string; digest: string }[],
  dataDir = skillKillListDataDir()
): Promise<void> {
  if (!dataDir) {
    return
  }
  for (const skill of skills) {
    const reason = await listedSkillReason(dataDir, skill.digest)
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
