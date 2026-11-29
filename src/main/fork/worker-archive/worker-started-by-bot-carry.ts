// Worker archive (FORK.md, BAD-1038): `worker-start --on` from a bot's chat names that bot to the
// server, whose own records hold no bot chat. A server on an older build drops the field.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeCreatorBotOf } from './worker-archive-bot'

export function forkStartedByBotCarry(
  runtime: OrcaRuntimeService,
  coordinator: { orcaSessionId?: string | null; paneKey?: string | null } | null | undefined
): { forkStartedByBot?: string } {
  if (!coordinator) {
    return {}
  }
  try {
    const bot = makeCreatorBotOf(runtime)({
      sessionId: coordinator.orcaSessionId ?? null,
      paneKey: coordinator.paneKey ?? null
    })
    return bot ? { forkStartedByBot: bot.name } : {}
  } catch {
    return {}
  }
}
