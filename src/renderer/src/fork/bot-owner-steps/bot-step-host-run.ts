// Fork BAD-1068: Run for a step whose workspace lives on a paired server. That workspace's tabs are the
// server's: a tab made here is dropped at the server's next tab list, and the command it was to paste goes
// with it, while the server's own copy of the terminal turns up as another tab with nothing typed. So Run
// asks the server for the terminal, the way New Terminal does there, and hands it the command: the server
// types it and presses Enter once its own shell says it is ready.
import { useAppStore } from '@/store'
import { createWebRuntimeSessionTerminal } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { resolveTerminalWorktreeRoute } from '@/lib/workspace/ownership/terminal-worktree-route'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { BotStepLaunch } from './use-bot-step-terminal'

/** The paired server that owns the step's workspace, or null when this window makes its terminals. */
export function botStepHostEnvironmentId(
  worktreeId: string,
  hostId: ExecutionHostId | undefined
): string | null {
  const parsed = parseExecutionHostId(hostId)
  const environmentId =
    parsed?.kind === 'runtime'
      ? parsed.environmentId
      : (resolveTerminalWorktreeRoute(useAppStore.getState(), worktreeId)?.runtimeEnvironmentId ??
        null)
  return isWebRuntimeSessionActive(environmentId) ? environmentId : null
}

/** Opens the terminal on `environmentId` with the command; its tab here, or null when the server named none. */
export async function runBotStepOnHost(args: {
  environmentId: string
  worktreeId: string
  command: string
}): Promise<BotStepLaunch> {
  try {
    const outcome = await createWebRuntimeSessionTerminal(
      {
        worktreeId: args.worktreeId,
        environmentId: args.environmentId,
        command: args.command,
        startupCommandDelivery: 'shell-ready',
        activate: true
      },
      { userAct: true, notifyFailure: false }
    )
    if (outcome.status === 'failed') {
      return { error: `No terminal opened on that computer: ${outcome.message}` }
    }
    return { tabId: outcome.mirroredTabId ?? null, remote: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { error: `No terminal opened on that computer: ${message}` }
  }
}
