// BAD-2147: the window asks before it types a skill install command.
import { ipcMain } from 'electron'
import { FORK_SKILL_COMMAND_CHANNEL } from '#shared/fork/skill-install-command'
import { forkSkillCommandRefusal } from './skill-install-gate'

export function installForkSkillCommandBridge(): void {
  ipcMain.handle(FORK_SKILL_COMMAND_CHANNEL, (_event, command: unknown) =>
    typeof command === 'string' ? forkSkillCommandRefusal(command) : null
  )
}
