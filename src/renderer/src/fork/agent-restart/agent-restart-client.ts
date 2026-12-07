// BAD-1508 (FORK.md "Restart a chat's agent"): the chat menu's Restart agent and the old-code
// notice, through the host that runs the chat (fork.agent.restart, fork.agent.programCheck).
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  FORK_AGENT_PROGRAM_CHECK_METHOD,
  FORK_AGENT_RESTART_METHOD,
  type ForkAgentProgramCheckResult,
  type ForkAgentProgramStale,
  type ForkAgentRestartResult
} from '../../../../shared/fork/agent-restart'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const RESTART_TIMEOUT_MS = 90_000

function refusalText(result: Extract<ForkAgentRestartResult, { restarted: false }>): string {
  switch (result.reason) {
    case 'working':
      return translate(
        'fork.agentRestart.working',
        'The chat is working or waiting on you. Stop the turn or answer it first, then restart its agent.'
      )
    case 'not-a-chat':
      return translate('fork.agentRestart.notAChat', 'Only a chat can restart its agent here.')
    case 'unavailable':
      return translate(
        'fork.agentRestart.unavailable',
        "The chat host isn't ready yet. Try again in a moment."
      )
    case 'paused':
      // BAD-1541: only an agent's restart is held; the window is the person's.
      return (
        result.message ??
        translate('fork.agentRestart.paused', 'Pause all is on. Nothing restarted.')
      )
  }
}

/** Restarts the chat's agent and says how it went; true once the old process is gone. */
export async function restartChatAgent(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<boolean> {
  try {
    const result = await callRuntimeRpc<ForkAgentRestartResult>(
      target,
      FORK_AGENT_RESTART_METHOD,
      { id: sessionId },
      { timeoutMs: RESTART_TIMEOUT_MS }
    )
    if (!result.restarted) {
      toast.error(refusalText(result))
      return false
    }
    if (result.startFailed) {
      toast.warning(
        translate(
          'fork.agentRestart.startFailed',
          'Stopped the agent, but the new one did not start: {{message}}. It starts again with your next message.',
          { message: result.startFailed }
        )
      )
    } else {
      toast.success(translate('fork.agentRestart.done', 'Restarted the agent.'))
    }
    return true
  } catch (error) {
    toast.error(
      translate('fork.agentRestart.failed', 'Could not restart the agent: {{message}}', {
        message: error instanceof Error ? error.message : String(error)
      })
    )
    return false
  }
}

/** Null when the agent runs current code, is not running, or the host cannot tell (an older host). */
export async function readChatAgentProgram(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<ForkAgentProgramStale | null> {
  const result = await callRuntimeRpc<ForkAgentProgramCheckResult>(
    target,
    FORK_AGENT_PROGRAM_CHECK_METHOD,
    { sessionId },
    { timeoutMs: 30_000 }
  ).catch(() => null)
  return result?.stale ?? null
}
