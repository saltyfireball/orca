// BAD-2147: whether Orca may type this setup command. A skill install from a repository the safety
// list names is not typed, and the owner reads why.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export async function forkMayTypeSkillCommand(command: string): Promise<boolean> {
  const refusal = await window.api.forkSkillCommand?.refusal(command).catch(() => null)
  if (!refusal) {
    return true
  }
  toast.error(
    translate(
      'fork.skillKillList.commandRefused',
      'The safety list names {{repository}} as harmful, so its skills are not installed.',
      { repository: refusal.repository }
    ),
    { id: 'fork-skill-command-refused', description: refusal.reason }
  )
  return false
}
