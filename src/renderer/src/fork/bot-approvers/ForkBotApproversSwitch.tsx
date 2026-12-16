// BAD-1868 (FORK.md "Who can approve a bot's tool requests in chat apps"): under a Telegram or
// Feishu or Lark connector's Who can ask list, whether those people may approve the bot's tool
// requests too. Off by default: only the owner approves. Saved on the bot through bots.update.
import React, { useState } from 'react'
import { SwitchIndicator } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { forkBotApprovers } from '../../../../shared/fork/bot-approvers'

/** The connectors whose approval buttons the host checks against this setting. */
export const FORK_APPROVER_SOURCES: ReadonlySet<string> = new Set(['telegram', 'lark'])

export function ForkBotApproversSwitch({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const everyone = forkBotApprovers(bot) === 'askers'
  const toggle = (): void => {
    setSaving(true)
    void updateBot(bot, { forkApprovers: everyone ? 'owner' : 'askers' })
      .catch((error: unknown) => console.warn('[fork bot approvers] not saved', error))
      .finally(() => setSaving(false))
  }
  return (
    <button
      type="button"
      role="switch"
      aria-checked={everyone}
      disabled={saving}
      onClick={toggle}
      data-fork-bot-approvers={forkBotApprovers(bot)}
      className="group mt-2 flex w-fit cursor-pointer items-center gap-2 rounded-md text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default"
    >
      <SwitchIndicator checked={everyone} />
      <span className="text-muted-foreground transition-colors group-hover:text-foreground">
        {t(
          'fork.botApprovers.everyone',
          'People who can ask may approve its tool requests too (off: only you approve)'
        )}
      </span>
    </button>
  )
}
