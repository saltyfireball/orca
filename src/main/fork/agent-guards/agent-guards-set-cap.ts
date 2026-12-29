// Agent guards (FORK.md, SLRM-2385, BAD-679): `orca guards cap` for one chat, or with `run` its Run.
import type { ForkGuardsCapResult } from '../../../shared/fork/agent-guards-wire'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentGuardEngine } from './agent-guards-engine'
import { agentGuardRunOf, agentGuardSpendOf } from './agent-guards-scopes'

export async function setAgentGuardCap(
  engine: AgentGuardEngine,
  query: string,
  usd: number,
  run: boolean
): Promise<ForkGuardsCapResult> {
  const listed = engine
    .entries()
    .filter(
      (entry) =>
        entry.kind === 'chat' &&
        (entry.id === query || (query.length >= 4 && entry.id.startsWith(query)))
    )
  const sessionId = listed.length === 1 ? listed[0].id : query
  const chat = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
  if (!chat) {
    throw new Error(`No chat "${query.slice(0, 80)}" on this host. Name a chat by its session id.`)
  }
  const own = engine.caps.uncounted(sessionId, { agent: chat.provider, kind: 'chat' }) ? 1 : 0
  const uncounted = run ? (agentGuardRunOf(sessionId)?.uncounted ?? own) : own
  const partial = run && agentGuardRunOf(sessionId)?.partial
  const mark =
    usd > 0
      ? {
          ...(uncounted > 0 ? { uncounted } : {}),
          ...((partial ?? agentGuardSpendOf(sessionId).partial) ? { partial: true } : {})
        }
      : {}
  if (run) {
    const { rootId, capUsd, spentUsd } = await engine.caps.setRunCap(sessionId, usd)
    return { id: rootId, scope: 'run', capUsd, spentUsd, ...mark }
  }
  return { id: sessionId, scope: 'chat', ...(await engine.setCap(sessionId, usd)), ...mark }
}
