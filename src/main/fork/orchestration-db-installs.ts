// The fork's installs once the orchestration database's services start, called first in
// runtime-orchestration-part.ts startDatabaseServices.
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { installForkContractInboxSource } from './completion-contract/contract-inbox'
import { installForkLaterPushWatch } from './completion-contract/later-push-live'
import { installForkWorkerRetry } from './worker-retry/worker-retry-live'
import { installForkReviewResume } from './reviewer-gate/reviewer-resume'
import { noteForkTablesDatabaseOpen } from './fork-tables/fork-tables-client'
import { installForkSetAsideNotice } from './orchestration-db-set-aside/set-aside-notice'

export function installForkOrchestrationDb(runtime: OrcaRuntimeService, db: OrchestrationDb): void {
  // BAD-2067: from here on a missing database file is a lost one.
  noteForkTablesDatabaseOpen()
  // BAD-676: done-check escalations list in the Decision inbox.
  installForkContractInboxSource(db)
  // BAD-676: a push after a --require-pr-checks Task settled is checked again.
  installForkLaterPushWatch(runtime, db)
  // BAD-681: restarts a worker that exited, was lost or hit a provider error.
  installForkWorkerRetry(runtime, db)
  // BAD-1530: a review the app closed during is run again, or its worker is told.
  void installForkReviewResume(runtime, db)
  // BAD-1866: a database set aside at this start is told once and listed until dismissed.
  installForkSetAsideNotice(runtime)
}
