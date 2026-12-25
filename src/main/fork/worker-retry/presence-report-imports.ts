// Two of worker-presence-report.ts's own imports, through one line there: that upstream file is at
// max-lines with the fork's exitKind on WorkerGone (BAD-765; v1.4.313 merge, BAD-1940).
import type { WorkerTurnStop } from '../../runtime/orchestration/workers/turn-stops/worker-turn-stop-report'

export { hasOutboundCoordinatorReport } from '../../runtime/orchestration/db/messages/dispatch-outbound-coordinator-report'
export { readCoordinatorMailCount } from '../../runtime/orchestration/db/messages/dispatch-read-mail'

/** What `WorkerGone` adds to the stop's facts: upstream's own, and `exitKind`, for the worker's retry. */
export type WorkerGoneEdge = Pick<WorkerTurnStop, 'exitKind'> & {
  from: string
  reason: 'exited' | 'lost' | 'never-ready' | 'start-failed'
}
