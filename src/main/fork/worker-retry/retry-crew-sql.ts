// Worker retry policy (BAD-681): the retry rows the worker island and crew rows show, read once at
// the start in the fork tables worker (BAD-1645). retry-store.ts still writes the table itself.
import { forkTableExists, type ForkTableSql } from '../fork-tables/fork-table-sql-call'

export const RETRY_CREW_SQL: Record<string, ForkTableSql> = {
  'workerRetries.load': (db) =>
    forkTableExists(db, 'fork_worker_retries')
      ? db
          .prepare(
            `SELECT dispatch_id, retry_dispatch_id, attempt, reason, status, due_at, detail
               FROM fork_worker_retries ORDER BY id`
          )
          .all()
      : []
}
