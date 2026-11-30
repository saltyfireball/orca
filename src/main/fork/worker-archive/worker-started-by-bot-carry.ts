// Worker archive (FORK.md, BAD-1038): `worker-start --on` from a bot's chat names that bot to the
// server, whose own records hold no bot chat. A server on an older build drops the field.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeCreatorBotOf } from './worker-archive-bot'

export function forkStartedByBotCarry(
  runtime: OrcaRuntimeService,
  coordinator: { orcaSessionId?: string | null; paneKey?: string | null } | null | undefined
): { forkStartedByBot?: string; forkCoordinatorChat?: string } {
  if (!coordinator) {
    return {}
  }
  // BAD-1222: the coordinator's chat, so the server's `agent show` and `run-show` can name it.
  const chat = coordinator.orcaSessionId ? { forkCoordinatorChat: coordinator.orcaSessionId } : {}
  try {
    const bot = makeCreatorBotOf(runtime)({
      sessionId: coordinator.orcaSessionId ?? null,
      paneKey: coordinator.paneKey ?? null
    })
    return bot ? { forkStartedByBot: bot.name, ...chat } : chat
  } catch {
    return chat
  }
}
