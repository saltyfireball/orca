// Fork hooks for BotRowActivityLine.tsx, which sits at max-lines (BAD-658, BAD-1640): the counts a
// row's badges show, and the place in its line that opens a chat.
import { useMemo, type MouseEvent } from 'react'
import type { buildWorktreeAgentRows } from '@/store/slices/agent-status/projection/worktree-agent-rows'
import type { BotRowPlace } from '@/components/bots/sidebar/rows/bot-row-activity-line'
import type { useBotHomeStatus } from '@/components/bots/home-chat/use-bot-home-status'
import type { Bot } from '../../../../shared/bot-types'
import type { countLiveBotWorkspaces } from '../../../../shared/bots/sidebar/bot-sidebar-workspaces'
import { forkBotRowCounts, type ForkBotRowCounts } from '../../../../shared/fork/bot-row-badges'

export type { ForkBotRowCounts } from '../../../../shared/fork/bot-row-badges'

export function useForkBotRowCounts(
  bot: Pick<Bot, 'paused'>,
  rows: ReturnType<typeof buildWorktreeAgentRows>,
  read: {
    workers: ReturnType<typeof countLiveBotWorkspaces>
    published: number | null | undefined
    listedItems: number | null | undefined
    homeStatus: ReturnType<typeof useBotHomeStatus>
  }
): ForkBotRowCounts {
  const { workers, published, listedItems, homeStatus } = read
  return useMemo(() => {
    const live = bot.paused ? [] : rows.filter((row) => row.rowSource !== 'subagent')
    const asking = live.filter((row) => row.state === 'blocked' || row.state === 'waiting')
    return forkBotRowCounts({
      rowsAsking: asking.length,
      rowsWorking: live.filter((row) => row.state === 'working').length,
      workerPermission: workers.permission,
      workerWorking: workers.working,
      published: published ?? null,
      listedItems: listedItems ?? null,
      homeWorking: homeStatus === 'working'
    })
  }, [bot.paused, rows, workers, published, listedItems, homeStatus])
}

/** The row's own click opens the bot; the chat's name opens the chat. */
export function forkOpenPlace(
  place: BotRowPlace,
  onOpen: ((paneKey: string) => void) | undefined
): { className?: string; onClick?: (event: MouseEvent) => void } {
  const paneKey = place.paneKey
  if (!onOpen || !paneKey) {
    return {}
  }
  return {
    className: 'cursor-pointer hover:underline',
    onClick: (event) => {
      event.stopPropagation()
      onOpen(paneKey)
    }
  }
}
