// BAD-1508 (FORK.md "Restart a chat's agent"): Restart agent in a native chat tab's right-click
// menu. Stock hook in SortableTabContextMenu.tsx.
import { useState } from 'react'
import { RotateCw } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { forkClaudeChatTarget } from '../claude-account-move/fork-claude-move-actions'
import { restartChatAgent } from './agent-restart-client'

export function ForkAgentRestartTabMenuItems({
  worktreeId,
  sessionId
}: {
  worktreeId: string
  sessionId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  // Read once per menu open, like the tab's other session items.
  const [target] = useState(() =>
    forkClaudeChatTarget(useAppStore.getState(), worktreeId, sessionId)
  )
  if (!target) {
    return null
  }
  return (
    <ContextMenuItem onSelect={() => void restartChatAgent(target, sessionId)}>
      <RotateCw className="size-3.5 shrink-0" />
      {t('fork.agentRestart.menu', 'Restart agent')}
    </ContextMenuItem>
  )
}
