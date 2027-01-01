// BAD-2375 (FORK.md "Custom ACP agents"): a chat or bot on a saved custom agent says when that agent
// was removed or its program is missing. It never holds the message box: a send starts the agent.
import { useEffect, useMemo, useState } from 'react'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import { useTranslate } from '@/i18n/use-translate'
import { onTerminalCommandFinished } from '@/lib/terminal/output/terminal-command-finished-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { CUSTOM_ACP_AGENT } from '#shared/fork/custom-acp-agents/custom-acp-agent-types'
import {
  FORK_CUSTOM_ACP_CHAT_AGENT_METHOD,
  type ForkCustomAcpChatAgent,
  type ForkCustomAcpChatAgentResult
} from '#shared/fork/custom-acp-agents/custom-acp-agents-wire'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** One of the chat's composer notices, typed here so this folder does not import the chat's. */
type ForkCustomAcpChatNotice = {
  key: string
  kind: 'error'
  text: string
  action: { label: string; onClick: () => void }
}

export function useForkCustomAcpChatNotice(
  pane: { sessionId: string; target: RuntimeClientTarget; agent: string; isVisible: boolean },
  /** Its process runs, so nothing is missing. */
  running: boolean
): ForkCustomAcpChatNotice | null {
  const t = useTranslate()
  const { sessionId, agent, isVisible } = pane
  const environmentId = pane.target.kind === 'environment' ? pane.target.environmentId : null
  const target = useMemo<RuntimeClientTarget>(
    () => (environmentId !== null ? { kind: 'environment', environmentId } : { kind: 'local' }),
    [environmentId]
  )
  const watched = agent === CUSTOM_ACP_AGENT && isVisible && !running
  const [read, setRead] = useState<{ sessionId: string; agent: ForkCustomAcpChatAgent | null }>()

  useEffect(() => {
    if (!watched) {
      return
    }
    let latest = 0
    const look = (): void => {
      latest += 1
      const mine = latest
      callRuntimeRpc<ForkCustomAcpChatAgentResult>(
        target,
        FORK_CUSTOM_ACP_CHAT_AGENT_METHOD,
        { sessionId },
        { background: true }
      )
        // An older host, or a chat it has not made yet, says nothing.
        .catch(() => ({ agent: null }))
        .then((result) => {
          if (mine === latest) {
            setRead({ sessionId, agent: result.agent })
          }
        })
    }
    look()
    window.addEventListener('focus', look)
    // `orca agent custom add`, or the program's own installer, in any of Orca's terminals.
    const stopCommands = onTerminalCommandFinished(look)
    return () => {
      latest = -1
      window.removeEventListener('focus', look)
      stopCommands()
    }
  }, [watched, target, sessionId])

  const found = watched && read?.sessionId === sessionId ? read.agent : null
  if (!found || found.problem === null) {
    return null
  }
  const { name } = found
  return {
    key: 'fork-custom-acp-agent',
    kind: 'error',
    text:
      found.problem === 'removed'
        ? t(
            'fork.customAcpAgents.chatRemoved',
            'The custom agent {{name}} is no longer saved on the computer that runs this chat. Add it again with orca agent custom add {{name}}.',
            { name }
          )
        : t(
            'fork.customAcpAgents.chatProgramMissing',
            "The custom agent {{name}} can't start: its program {{command}} was not found on the computer that runs this chat, or can't be run.",
            { name, command: found.command }
          ),
    action: {
      ...openAgentSettingsAction(target, t),
      label: t('fork.customAcpAgents.openSettings', 'Open Settings > Agents')
    }
  }
}
