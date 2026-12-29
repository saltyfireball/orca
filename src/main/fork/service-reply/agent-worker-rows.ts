// Fork (BAD-1222): `orca agent show` on a worker's session names its Dispatch and coordinator, and
// `run-show` on a Run coordinated from a paired machine names that machine, bot and chat, so a
// service can mail the worker and knows whose Run it works.
import type { AgentConversationRow } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type {
  ForkAgentWorkerLine,
  ForkWorkerCoordinator
} from '../../../shared/fork/agent-worker-line'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readStartedByBotNames } from '../worker-archive/worker-started-by-bot'
import { workerDispatchOfSession } from './service-worker-mail'
import { recordedCoordinatorChat } from './worker-coordinator'

/** The coordinator of a worker's Dispatch, as far as this computer knows it. */
export function forkWorkerCoordinator(
  db: OrchestrationDb,
  dispatchId: string
): ForkWorkerCoordinator {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch) {
    return {}
  }
  const coordinatedFrom = db.peerRuns.getPeerRun(dispatch.run_id)?.home_label
  const bot = readStartedByBotNames().get(dispatchId)
  const chat = coordinatedFrom
    ? recordedCoordinatorChat(dispatchId)
    : (db.runs.getRun(dispatch.run_id)?.coordinator_orca_session_id ??
      dispatch.creator_orca_session_id ??
      undefined)
  return {
    ...(coordinatedFrom ? { coordinatedFrom } : {}),
    ...(bot ? { bot } : {}),
    ...(chat ? { chat } : {})
  }
}

/** Hook (runs.ts, `orchestration.runShow`): a Run coordinated from a paired machine names that
 *  machine, and the bot and chat its newest worker's start carried. */
export function forkRunCoordinator(
  db: OrchestrationDb,
  runId: string
): { forkCoordinator?: ForkWorkerCoordinator } {
  try {
    const home = db.peerRuns.getPeerRun(runId)?.home_label
    if (!home) {
      return {}
    }
    const newest = db.db
      .prepare('SELECT id FROM dispatch_contexts WHERE run_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(runId) as { id: string } | undefined
    return {
      forkCoordinator: newest ? forkWorkerCoordinator(db, newest.id) : { coordinatedFrom: home }
    }
  } catch {
    return {}
  }
}

export function forkAgentWorkerLine(
  db: OrchestrationDb,
  sessionId: string
): ForkAgentWorkerLine | null {
  const dispatchId = workerDispatchOfSession(db, sessionId)
  return dispatchId && db.dispatches.getDispatchContextById(dispatchId)
    ? { dispatchId, ...forkWorkerCoordinator(db, dispatchId) }
    : null
}
/** Hook (agent-conversation-methods.ts, `agent.show`): adds the worker line to each place. */
export function forkAgentRowsWithWorker<T extends AgentConversationRow>(
  runtime: { parts: { orchestration: { getOrchestrationDb?: () => OrchestrationDb } } },
  orcaSessionId: string,
  rows: T[]
): T[] {
  try {
    const db = runtime.parts.orchestration.getOrchestrationDb?.()
    const worker = db ? forkAgentWorkerLine(db, orcaSessionId) : null
    return worker ? rows.map((row) => ({ ...row, forkWorker: worker })) : rows
  } catch {
    return rows
  }
}
