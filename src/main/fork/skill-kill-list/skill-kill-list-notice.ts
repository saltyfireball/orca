// BAD-2126: what the owner reads when the kill list names a skill they have.
import { basename } from 'node:path'
import type { MessageBoxOptions } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { showUnpromptedMessageBox } from '../unprompted-question/unprompted-question'
import type { SkillBlock } from './skill-block-records'

export const KEEP_OFF_BUTTON = 0

/** The list's text and the folder name are other people's words: one line each. */
const oneLine = (text: string): string => text.replace(/[\p{C}\s]+/gu, ' ').trim()

export function skillKillListNotice(block: SkillBlock): MessageBoxOptions {
  const values = {
    name: oneLine(basename(block.folder)),
    folder: oneLine(block.folder),
    reason: oneLine(block.reason),
    offName: block.offName ?? ''
  }
  const done = block.offName
    ? translateMain(
        'fork.skillKillList.off',
        'It is switched off: its SKILL.md is now named {{offName}}, so agents no longer load it. No file was deleted.',
        values
      )
    : translateMain(
        'fork.skillKillList.left',
        'Its files belong to a project or are tracked by git, or could not be renamed, so they are unchanged. Bots that link the project no longer get it, but agents started in that project, or that read that folder, still load it. Remove it there to stop that.'
      )
  return {
    type: 'warning',
    title: translateMain('fork.skillKillList.title', 'Harmful skill'),
    message: translateMain(
      'fork.skillKillList.message',
      'The safety list names the skill "{{name}}" as harmful',
      values
    ),
    detail: [
      values.reason,
      ...(block.advisoryUrl ? [block.advisoryUrl] : []),
      values.folder,
      done
    ].join('\n\n'),
    buttons: [
      translateMain('fork.skillKillList.keepOff', 'Keep Off'),
      translateMain('fork.skillKillList.use', 'Use Anyway')
    ],
    defaultId: KEEP_OFF_BUTTON,
    cancelId: KEEP_OFF_BUTTON,
    noLink: true
  }
}

/** True to use the skill anyway; null when nobody answered. A window opened behind the owner's back would steal focus, so a background launch only logs. */
export async function askAboutSkillBlock(
  block: SkillBlock,
  signal: AbortSignal
): Promise<boolean | null> {
  if (isBackgroundLaunch()) {
    return null
  }
  const answer = await showUnpromptedMessageBox({ ...skillKillListNotice(block), signal })
  return answer.unanswered ? null : answer.response === 1
}
