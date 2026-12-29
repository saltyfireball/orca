// BAD-2147 (FORK.md "A skill known to be malicious is refused"): the install command Orca types.
import { skillRepositoryKey } from './skill-kill-list'

export const FORK_SKILL_COMMAND_CHANNEL = 'fork:skillKillList:command'

export type ForkSkillCommandRefusal = { repository: string; reason: string }

/** `window.api.forkSkillCommand`; desktop only. */
export type ForkSkillCommandApi = {
  /** Why the safety list refuses the command's repository; null when it does not. */
  refusal: (command: string) => Promise<ForkSkillCommandRefusal | null>
}

/** The source a `skills add` in this command names, as written; null when it is no repository. */
export function skillCommandSource(command: string): string | null {
  const source = /\bskills(?:@[\w.-]+)?\s+add\s+["']?([^\s"']+)/i.exec(command)?.[1]
  return source && skillRepositoryKey(source) ? source : null
}
