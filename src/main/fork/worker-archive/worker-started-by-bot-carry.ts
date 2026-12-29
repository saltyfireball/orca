// Worker archive (FORK.md, BAD-1038): `worker-start --on` from a bot's chat names that bot to the
// server, whose own records hold no bot chat. A server on an older build drops the field. BAD-1314:
// a caller that is no bot chat names the bot of its own workspace (a bot worker's best-of, say).
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeCreatorBotOf } from './worker-archive-bot'
import { forkBotOfCallerWorkspace } from './worker-inherited-bot'

export async function forkStartedByBotCarry(
  runtime: OrcaRuntimeService,
  coordinator: { orcaSessionId?: string | null; paneKey?: string | null } | null | undefined,
  callerWorktreeId: () => Promise<string | null>
): Promise<{ forkStartedByBot?: string; forkCoordinatorChat?: string }> {
  // BAD-1222: the coordinator's chat, so the server's `agent show` and `run-show` can name it.
  const chat = coordinator?.orcaSessionId ? { forkCoordinatorChat: coordinator.orcaSessionId } : {}
  let bot: string | null = null
  try {
    bot = coordinator
      ? (makeCreatorBotOf(runtime)({
          sessionId: coordinator.orcaSessionId ?? null,
          paneKey: coordinator.paneKey ?? null
        })?.name ?? null)
      : null
    bot ??= forkBotOfCallerWorkspace(
      runtime,
      runtime.parts.orchestration.getOrchestrationDb(),
      await callerWorktreeId().catch(() => null)
    )
  } catch {
    // The bot cannot be read; the start goes on naming none.
  }
  return bot ? { forkStartedByBot: bot, ...chat } : chat
}
