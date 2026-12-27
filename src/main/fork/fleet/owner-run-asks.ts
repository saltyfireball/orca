// Fleet view (BAD-1503, FORK.md): workers' asks to a Run on this host that nothing answered, each with
// what this host knows of the Run's coordinator, so `orca fleet waiting` keeps the ones no live agent
// coordinates. A question is open while its thread is pending; an escalation, while its Run never
// replied in its thread. An ask whose worker's task already finished (its Dispatch or task completed or
// failed) waits on no one, and is left out.
import type { FleetRunAsk } from '../../../shared/fork/fleet-wire'
import { FLEET_RUN_ASKS_MAX } from '../../../shared/fork/fleet-wire'
import type { ForkWorkerCoordinator } from '../../../shared/fork/agent-worker-line'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'
import { forkWorkerCoordinator } from '../service-reply/agent-worker-rows'

const TEXT_MAX = 400

export function fleetText(text: string): string {
  const flat = text.trim()
  return flat.length > TEXT_MAX ? `${sliceAtCodeUnitLimit(flat, TEXT_MAX - 1)}\u2026` : flat
}

export function sqliteTime(value: string): number {
  return Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
}

function coordinatorOf(
  db: OrchestrationDb,
  message: MessageRow,
  dispatchId: string | null
): ForkWorkerCoordinator {
  if (dispatchId && db.dispatches.getDispatchContextById(dispatchId)) {
    return forkWorkerCoordinator(db, dispatchId)
  }
  const coordinatedFrom = db.peerRuns.getPeerRun(message.run_id)?.home_label
  const chat = db.runs.getRun(message.run_id)?.coordinator_orca_session_id
  return { ...(coordinatedFrom ? { coordinatedFrom } : {}), ...(chat ? { chat } : {}) }
}

export function openRunAsks(db: OrchestrationDb, days: number): FleetRunAsk[] {
  const window = `-${days} days`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects messages columns plus the question's dispatch.
  const rows = db.db
    .prepare(
      `SELECT * FROM (
         SELECT m.*, COALESCE(q.dispatch_id, CASE WHEN json_valid(m.payload)
           THEN json_extract(m.payload, '$.dispatchId') END) AS ask_dispatch
         FROM messages m
         LEFT JOIN question_threads q ON q.message_id = m.id
         WHERE m.to_handle LIKE 'run:%' AND m.created_at >= datetime('now', ?)
           AND ((m.type = 'question' AND q.status = 'pending')
             OR (m.type = 'escalation' AND NOT EXISTS (
               SELECT 1 FROM messages r
               WHERE r.thread_id = m.id AND r.id <> m.id AND r.from_handle = m.to_handle)))
       ) a
       WHERE NOT EXISTS (
         SELECT 1 FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id
         WHERE d.id = a.ask_dispatch
           AND (d.status IN ('completed', 'failed', 'circuit_broken')
             OR t.status IN ('completed', 'failed')))
       ORDER BY a.created_at DESC LIMIT ?`
    )
    .all(window, FLEET_RUN_ASKS_MAX) as (MessageRow & { ask_dispatch: unknown })[]
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    from: row.from_handle,
    to: row.to_handle,
    subject: row.subject,
    text: fleetText(row.body),
    at: sqliteTime(row.created_at),
    coordinator: coordinatorOf(
      db,
      row,
      typeof row.ask_dispatch === 'string' ? row.ask_dispatch : null
    )
  }))
}
