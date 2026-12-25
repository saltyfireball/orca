// SLRM-1503: the chip as each upstream surface places it, one line per hook. Each chip opens
// "Move to account" on its own host unless the caller passes its own `menu`.
import React from 'react'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import { TAB_LABEL_WIDTH_CLASSES } from '@/components/tab-bar/strip/tab-width-rules'
import { ForkClaudeAccountChip, type ForkClaudeAccountChipProps } from './ForkClaudeAccountChip'
import { ForkAgentQueueTabBadge } from '../agent-queue/ForkAgentQueueBanner'
import {
  useAgentRowMoveMenu,
  useChatTabMoveMenu,
  useWorktreeMoveMenu
} from './claude-chip-move-menu'
import {
  useClaudeAccountForAgentRow,
  useClaudeAccountForTab,
  useClaudeAccountForWorktree
} from './use-claude-account'
import { ForkChatSleepRowMark, ForkChatSleepTabMark } from '../chat-sleep/ForkChatSleep'
import { ForkChatStallRowMark, ForkChatStallTabMark } from '../chat-stall/ForkChatStall'
import {
  ForkWorkerCleanupRowMark,
  ForkWorkerCleanupTabMark
} from '../worker-cleanup/ForkWorkerCleanup'
import { ForkCacheColdMark, ForkCacheColdRowMark } from '../cache-cold/ForkCacheColdCue'
import { ForkGoalWaitRowMark, ForkGoalWaitTabMark } from '../goal-loop/ForkGoalWait'
import { ForkLimitResumeRowMark, ForkLimitResumeTabMark } from '../limit-resume/ForkLimitResume'
import { ForkAgentGuardRowMark, ForkAgentGuardTabMark } from '../agent-guards/ForkAgentGuardMark'
import { ForkBranchClashWorktreeChip } from '../branch-clashes/ForkBranchClashChip'

type SlotProps = Pick<ForkClaudeAccountChipProps, 'className' | 'onOpenMenu' | 'menu'>

/** A terminal tab running Claude in any pane, or a native Claude chat tab. */
export function ForkClaudeAccountTabChip({
  tab,
  unified,
  chat,
  className = 'mr-1',
  ...slot
}: SlotProps & {
  tab: { id: string; worktreeId: string }
  /** The unified tab id, which names the host when one worktree id is on two hosts. */
  unified?: string
  /** Set for a native chat tab; a non-Claude chat resolves to nothing. */
  chat?: { sessionId: string; agent: AgentType | undefined }
}): React.JSX.Element | null {
  const resolution = useClaudeAccountForTab({
    worktreeId: tab.worktreeId,
    tabId: tab.id,
    unifiedTabId: unified,
    chatSessionId: chat?.sessionId
  })
  const menu = useChatTabMoveMenu(tab.worktreeId, chat?.sessionId, unified)
  return (
    <ForkClaudeAccountChip resolution={resolution} className={className} menu={menu} {...slot} />
  )
}

type TabChipProps = Parameters<typeof ForkClaudeAccountTabChip>[0]

/** SortableTab's title span with the tab's chip after it; owns the span so the hook is one line. */
export function ForkTabTitle({
  title,
  labelClassName = '',
  ...chip
}: TabChipProps & { title: React.ReactNode; labelClassName?: string }): React.JSX.Element {
  return (
    <>
      <span className={`${TAB_LABEL_WIDTH_CLASSES} mr-1 ${labelClassName}`}>{title}</span>
      <ForkChatSleepTabMark worktreeId={chip.tab.worktreeId} sessionId={chip.chat?.sessionId} />
      <ForkCacheColdMark sessionId={chip.chat?.sessionId} className="mr-1 inline-flex shrink-0" />
      {/* SLRM-2098: queued for a free agent slot. */}
      <ForkAgentQueueTabBadge sessionId={chip.chat?.sessionId} />
      <ForkChatStallTabMark sessionId={chip.chat?.sessionId} />
      {/* SLRM-2309: parked on a usage limit. */}
      <ForkLimitResumeTabMark tabId={chip.tab.id} sessionId={chip.chat?.sessionId} />
      {/* BAD-2121: its goal waits for a pull request. */}
      <ForkGoalWaitTabMark tabId={chip.tab.id} sessionId={chip.chat?.sessionId} />
      {/* SLRM-2385: warned or paused by an agent guard. */}
      <ForkAgentGuardTabMark tabId={chip.tab.id} sessionId={chip.chat?.sessionId} />
      <ForkWorkerCleanupTabMark sessionId={chip.chat?.sessionId} />
      <ForkClaudeAccountTabChip {...chip} />
    </>
  )
}

/** A worktree row: one account, or `Mixed` when its Claude sessions use several. */
export function ForkClaudeAccountWorktreeChip({
  worktreeId,
  ...slot
}: SlotProps & { worktreeId: string }): React.JSX.Element | null {
  const resolution = useClaudeAccountForWorktree(worktreeId)
  const menu = useWorktreeMoveMenu(worktreeId)
  return (
    <>
      {/* SLRM-2394: files this branch shares with other unmerged branches. */}
      <ForkBranchClashWorktreeChip worktreeId={worktreeId} />
      <ForkClaudeAccountChip resolution={resolution} menu={menu} {...slot} />
    </>
  )
}

/** An agent row in the dashboard or a worktree card, with chat sleep's moon and chat stall's mark. */
export function ForkClaudeAccountAgentRowChip({
  agent,
  ...slot
}: SlotProps & {
  agent: { paneKey: string; tab: { id: string; worktreeId: string } }
}): React.JSX.Element | null {
  const resolution = useClaudeAccountForAgentRow(agent.tab.worktreeId, agent.tab.id, agent.paneKey)
  const menu = useAgentRowMoveMenu(agent.tab.worktreeId, agent.tab.id, agent.paneKey)
  return (
    <>
      <ForkChatSleepRowMark agent={agent} />
      <ForkChatStallRowMark agent={agent} />
      <ForkLimitResumeRowMark agent={agent} />
      <ForkGoalWaitRowMark agent={agent} />
      <ForkAgentGuardRowMark agent={agent} />
      <ForkWorkerCleanupRowMark agent={agent} />
      <ForkCacheColdRowMark agent={agent} />
      <ForkClaudeAccountChip resolution={resolution} menu={menu} {...slot} />
    </>
  )
}
