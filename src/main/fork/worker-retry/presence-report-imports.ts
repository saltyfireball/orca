// Two of worker-presence-report.ts's own imports, through one line there: that upstream file is at
// max-lines with the fork's exitKind on WorkerGone (BAD-765; v1.4.313 merge, BAD-1940).
export { hasOutboundCoordinatorReport } from '../../runtime/orchestration/db/messages/dispatch-outbound-coordinator-report'
export { readCoordinatorMailCount } from '../../runtime/orchestration/db/messages/dispatch-read-mail'
