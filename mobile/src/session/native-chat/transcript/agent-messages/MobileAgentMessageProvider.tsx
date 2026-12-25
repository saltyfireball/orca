import { useEffect, useLayoutEffect, useMemo } from 'react'
import type { ExecutionHostId } from '../../../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../../../bots/core/host-bots-read'
import { recomputeOn } from '../../../../hooks/recompute-on'
import { useNow } from '../../../../hooks/use-now'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileMarkdownWorkLinkContext } from '../../../../components/markdown/links/markdown-work-links'
import { forkMarkdownWorkOpen } from '../../../../fork/work-place/mobile-work-link-open'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import {
  MobileAgentMessageContext,
  MobileAgentMessageOpenContext,
  createMobileAgentMessageSource
} from './mobile-agent-message-context'

export function MobileAgentMessageProvider({
  hostId,
  executionHost,
  worktreeId,
  tabs,
  terminals,
  scopeKey,
  open,
  children
}: {
  hostId?: string
  executionHost?: ExecutionHostId
  worktreeId?: string
  tabs: readonly MobileSessionTab[]
  terminals: readonly { handle: string; agentIdentity?: string }[]
  scopeKey: unknown
  open?: React.ContextType<typeof MobileAgentMessageOpenContext>
  children: React.ReactNode
}) {
  const hostKey = hostId ? hostBotsKey(hostId, executionHost) : undefined
  const source = useMemo(
    () =>
      recomputeOn([scopeKey, hostKey, worktreeId], () =>
        createMobileAgentMessageSource(hostKey, worktreeId)
      ),
    [scopeKey, hostKey, worktreeId]
  )
  const now = useNow(60_000)
  useLayoutEffect(() => source.update(tabs, terminals, now), [source, tabs, terminals, now])
  useEffect(() => () => source.dispose(), [source])
  // Fork (BAD-1471): the workers and chats a chat's text names open as its senders do.
  const t = useMobileTranslation()
  const worker = t('fork.workPlace.link.worker', 'Worker')
  const chat = t('fork.workPlace.link.chat', 'Chat')
  const openWork = useMemo(() => forkMarkdownWorkOpen(open, { worker, chat }), [open, worker, chat])
  return (
    <MobileAgentMessageOpenContext.Provider value={open}>
      <MobileAgentMessageContext.Provider value={source}>
        <MobileMarkdownWorkLinkContext.Provider value={openWork}>
          {children}
        </MobileMarkdownWorkLinkContext.Provider>
      </MobileAgentMessageContext.Provider>
    </MobileAgentMessageOpenContext.Provider>
  )
}
