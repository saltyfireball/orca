// Fork tables (FORK.md "Fork tables off the main thread", BAD-1645): the start's load. Imports every
// store whose table lives in memory, so each is registered before the load reads them all.
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { orchestrationDbFile } from '../../runtime/orchestration/db/orchestration-db-file'
import { installForkTables } from './fork-tables-client'
import '../bot-row-colors/bot-group-row-colors'
import '../service-reply/service-worker-mail'
import '../service-reply/worker-coordinator'
import '../worker-archive/worker-started-by-bot'
import '../worker-archive/worker-archive-paired-homes-table'
import '../remote-follow-ups/remote-follow-up-hooks'
import '../agent-profiles/agent-profile-task-store'
import '../pause-all/pause-all-room-hold-store'
import '../bot-room-hops/bot-room-hop-holds'
import '../worker-retry/retry-crew-table'

/** Once per process, at the runtime's start (with the Pause all switch), before any store is read. */
export function installForkTablesAtStart(): Promise<void> {
  if (!hasAppEnvironment()) {
    return Promise.resolve()
  }
  return installForkTables(orchestrationDbFile(getAppEnvironment().getPath('userData')))
}
