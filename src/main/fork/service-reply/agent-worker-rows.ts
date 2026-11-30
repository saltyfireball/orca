// Fork (BAD-1222): `orca agent show` on a worker's session names its Dispatch and coordinator, so a
// service can mail it by `--to dispatch:<id>` and knows whose Run it works.
import type { AgentConversationRow } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { ForkAgentWorkerLine } from '../../../shared/fork/agent-worker-line'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readStartedByBotNames } from '../worker-archive/worker-started-by-bot'
import { workerDispatchOfSession } from './service-worker-mail'

export function forkAgentWorkerLine(
  db: OrchestrationDb,
  sessionId: string
): ForkAgentWorkerLine | null {
  const dispatchId = workerDispatchOfSession(db, sessionId)
  const dispatch = dispatchId ? db.getDispatchContextById(dispatchId) : undefined
  if (!dispatchId || !dispatch) {
    return null
  }
  const coordinatedFrom = db.getPeerRun(dispatch.run_id)?.home_label
  const bot = readStartedByBotNames(db).get(dispatchId)
  const chat = coordinatedFrom
    ? null
    : (db.getRun(dispatch.run_id)?.coordinator_orca_session_id ?? dispatch.creator_orca_session_id)
  return {
    dispatchId,
    ...(coordinatedFrom ? { coordinatedFrom } : {}),
    ...(bot ? { bot } : {}),
    ...(chat ? { chat } : {})
  }
}

/** Hook (agent-conversation-methods.ts, `agent.show`): adds the worker line to each place. */
export function forkAgentRowsWithWorker<T extends AgentConversationRow>(
  runtime: { getOrchestrationDb?: () => OrchestrationDb },
  orcaSessionId: string,
  rows: T[]
): T[] {
  try {
    const db = runtime.getOrchestrationDb?.()
    const worker = db ? forkAgentWorkerLine(db, orcaSessionId) : null
    return worker ? rows.map((row) => ({ ...row, forkWorker: worker })) : rows
  } catch {
    return rows
  }
}
