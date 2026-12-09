// BAD-1508 (FORK.md "Restart a chat's agent"): a custom agent chat's notice that its agent process
// runs old code (its saved command or a program file changed since it started), with Restart agent.
// It asks the host when the chat is shown, when the window gains focus and once a minute while
// shown, and never more than once a minute.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { PaneTopBanner } from '@/components/terminal-pane/appearance/pane-top-banner/PaneTopWarningBanner'
import type { NativeChatStructuredViewProps } from '@/components/native-chat/native-chat-view-types'
import { CUSTOM_ACP_AGENT } from '../../../../shared/fork/custom-acp-agents/custom-acp-agent-types'
import type { ForkAgentProgramStale } from '../../../../shared/fork/agent-restart'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { readChatAgentProgram, restartChatAgent } from './agent-restart-client'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'

const CHECK_EVERY_MS = 60_000

export function ForkAgentOldCodeBanner({
  pane: { sessionId, target: chatTarget, agent, isVisible }
}: {
  pane: Pick<NativeChatStructuredViewProps, 'sessionId' | 'target' | 'agent' | 'isVisible'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const environmentId = chatTarget.kind === 'local' ? null : chatTarget.environmentId
  const target = useMemo<RuntimeClientTarget>(
    () => (environmentId !== null ? { kind: 'environment', environmentId } : { kind: 'local' }),
    [environmentId]
  )
  const [stale, setStale] = useState<ForkAgentProgramStale | null>(null)
  const [restarting, setRestarting] = useState(false)
  const lastCheck = useRef(0)
  const watched = agent === CUSTOM_ACP_AGENT && isVisible

  const check = useCallback(async () => {
    if (Date.now() - lastCheck.current < CHECK_EVERY_MS) {
      return
    }
    lastCheck.current = Date.now()
    setStale(await readChatAgentProgram(target, sessionId))
  }, [target, sessionId])

  useEffect(() => {
    if (!watched) {
      return
    }
    // Checks now, then every CHECK_EVERY_MS while the window shows (none while hidden).
    const stop = installWindowVisibilityInterval({
      run: () => void check(),
      intervalMs: CHECK_EVERY_MS
    })
    const onFocus = (): void => void check()
    window.addEventListener('focus', onFocus)
    return () => {
      stop()
      window.removeEventListener('focus', onFocus)
    }
  }, [watched, check])

  if (!watched || !stale) {
    return null
  }
  const title = stale.commandChanged
    ? t(
        'fork.agentRestart.oldCommand',
        "This chat's agent runs old code: its saved command changed since it started."
      )
    : t(
        'fork.agentRestart.oldFiles',
        "This chat's agent runs old code: {{file}} changed since it started.",
        {
          file: stale.changedFile ?? ''
        }
      )
  const restart = async (): Promise<void> => {
    setRestarting(true)
    const done = await restartChatAgent(target, sessionId)
    setRestarting(false)
    if (done) {
      setStale(null)
      lastCheck.current = Date.now()
    }
  }
  // In flow above the messages, as the worker auto-close banner is; not `font-sans` (a chat font
  // can be monospace).
  return (
    <PaneTopBanner
      tone="quiet"
      actionPlacement="start"
      title={title}
      primaryAction={
        <Button
          type="button"
          variant="ghost"
          size="xs-compact"
          disabled={restarting}
          onClick={() => void restart()}
        >
          {t('fork.agentRestart.menu', 'Restart agent')}
        </Button>
      }
      className="shrink-0 px-2 font-(family-name:--font-sans)"
    />
  )
}
