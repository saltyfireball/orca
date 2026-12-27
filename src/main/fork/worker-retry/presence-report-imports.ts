// The fork's exitKind on worker-presence-report.ts's WorkerGone (BAD-765).
import type { WorkerTurnStop } from '../../runtime/orchestration/workers/turn-stops/worker-turn-stop-report'

/** What `WorkerGone` adds to the stop's facts: upstream's own, and `exitKind`, for the worker's retry. */
export type WorkerGoneEdge = Pick<WorkerTurnStop, 'exitKind'> & {
  from: string
  reason: 'exited' | 'lost' | 'never-ready' | 'start-failed'
}
