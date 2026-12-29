// window.api.forkSkillCommand (BAD-2147): asks main before Orca types a skill install command.
import { ipcRenderer } from 'electron'
import {
  FORK_SKILL_COMMAND_CHANNEL,
  type ForkSkillCommandApi
} from '#shared/fork/skill-install-command'

export const forkSkillCommandApi: ForkSkillCommandApi = {
  refusal: (command) => ipcRenderer.invoke(FORK_SKILL_COMMAND_CHANNEL, command)
}
