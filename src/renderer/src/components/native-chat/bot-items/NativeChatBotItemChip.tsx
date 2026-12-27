// An item's chip in a bot chat (split from NativeChatBotItemNoteRow.tsx, BAD-1986): its status glyph
// and title, opening the item; hover reads the item's live title and status.
import { useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BotItemStatusIcon } from '@/components/bots/items/status/BotItemStatusIcon'
import { botItemStatusName } from '@/components/bots/items/status/bot-item-status-name'
import { openBotItemInHome } from '@/components/bots/items/opening/bot-item-open'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import type { BotItemNoteItem } from '../../../../../shared/bots/items/bot-item-note'
import { forkShownText } from '../../../../../shared/fork/question-visible-text'
import { NATIVE_CHAT_INLINE_CHIP } from '../messages/events/native-chat-inline-chip'
import { useNativeChatVisualOwner } from '../../../lib/agent-session/tab-identity/native-chat-visual-owner'
import { useBotItemChipPreview } from './bot-item-live-read'

function ChipPreview({ item }: { item: BotItemNoteItem }): React.JSX.Element {
  const t = useTranslate()
  const bot = useBotForChat(useNativeChatVisualOwner(), useAppStoreKey('activeWorktreeId'))
  const live = useBotItemChipPreview(bot, item.uid)
  return (
    <span className="flex flex-col gap-0.5">
      <span className="font-medium">{forkShownText(live?.title ?? item.title)}</span>
      {live ? <span>{botItemStatusName(live.status, t)}</span> : null}
    </span>
  )
}

export function ItemChip({
  item,
  className,
  ownerBotId
}: {
  item: BotItemNoteItem
  className?: string
  ownerBotId?: string
}): React.JSX.Element {
  const t = useTranslate()
  // The preview, and its live read, exist only while the tooltip is open.
  const [open, setOpen] = useState(false)
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          // The glyph alone shows the status, so the chip says it.
          aria-label={t('bots.items.chat.chipLabel', '{{title}}, {{status}}', {
            title: forkShownText(item.title),
            status: botItemStatusName(item.status, t)
          })}
          className={cn(NATIVE_CHAT_INLINE_CHIP, className)}
          onClick={() => openBotItemInHome(item.uid, ownerBotId)}
        >
          <BotItemStatusIcon status={item.status} />
          <span className="min-w-0 truncate">{forkShownText(item.title)}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {open ? <ChipPreview item={item} /> : null}
      </TooltipContent>
    </Tooltip>
  )
}
