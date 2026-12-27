// BAD-1471 (FORK.md "Where work happens"): an Agent Dashboard card names whose work it is and where it
// runs: the bot it belongs to (its home or a workspace under it), the card it is about, and its computer.
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { botOfFolders, selectFolderAncestors } from '@/components/bots/workspaces/use-worktree-bot'
import { useBotComputerLabel } from '@/components/bots/hosts/use-bot-host-label'
import type { DashboardCard } from '../../../../shared/agent-status/presentation/dashboard-snapshot'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { forkWorkCardKey } from '../../../../shared/fork/work-place'

const NO_FOLDERS: readonly FolderWorkspace[] = []

type CardPlace = Pick<
  DashboardCard,
  'worktreeId' | 'executionHostId' | 'hostLabel' | 'worktreeName' | 'conversationName' | 'task'
>

/** The bot whose home the card's workspace is, or sits under. */
function useCardBot(card: CardPlace): Bot | null {
  const enabled = useBotsEnabled()
  const bots = useBots(enabled)
  const hostId = card.executionHostId ?? LOCAL_EXECUTION_HOST_ID
  // The workspace as the store keeps it: its own host field is what its sidebar identity is keyed by.
  const folders = useAppStoreWithHostStatuses((state, statuses) => {
    const worktree = enabled ? findWorktreeById(state, card.worktreeId) : null
    return worktree ? selectFolderAncestors(state, statuses, worktree) : NO_FOLDERS
  })
  return findBotByWorkspace(bots, card.worktreeId, hostId) ?? botOfFolders(folders, bots)
}

export function ForkDashboardCardWork({ card }: { card: CardPlace }): React.JSX.Element {
  const t = useTranslate()
  const bot = useCardBot(card)
  const branch = useAppStore((state) => findWorktreeById(state, card.worktreeId)?.branch ?? null)
  const computer = useBotComputerLabel(
    (card.executionHostId ?? LOCAL_EXECUTION_HOST_ID) as ExecutionHostId
  )
  const cardKey = forkWorkCardKey({
    branch,
    workspaceName: card.worktreeName,
    conversationName: card.conversationName,
    task: card.task
  })
  const where = card.hostLabel ?? computer ?? t('fork.workPlace.thisComputer', 'this computer')
  return (
    <div
      data-fork-dashboard-work=""
      className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground"
    >
      {bot ? (
        <span className="inline-flex min-w-0 items-center gap-1" title={bot.name}>
          <BotAvatar bot={bot} className="size-3.5 rounded-sm border-0 text-[8px]" />
          <span className="truncate text-foreground/80">{bot.name}</span>
        </span>
      ) : null}
      {cardKey ? (
        <span className="shrink-0 rounded-sm bg-muted-foreground/10 px-1 font-mono text-[10px] leading-4">
          {cardKey}
        </span>
      ) : null}
      <span className="min-w-0 truncate">
        {t('fork.workPlace.dashboardOn', 'on {{where}}', { where })}
      </span>
    </div>
  )
}
