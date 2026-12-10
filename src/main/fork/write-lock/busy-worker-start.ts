// Orchestration write lock (FORK.md "Orchestration writes wait for the write lock", BAD-1691): a
// worker start that found a database locked is tried again by this server before it reports
// start_failed, and a start that still fails on a lock does not count toward its Task's retries.
import { isTransientSqliteContention } from '../../sqlite/sqlite-read-failure'

/** The waits before each new attempt; a lock still held after the last fails the start. */
export const BUSY_WORKER_START_RETRY_DELAYS_MS: readonly number[] = [500, 2_000]

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Hook (local-worker-start.ts): runs `place` again while it fails on a locked database before it
 * made anything (`effects` is still empty), so a second attempt cannot leave a first one's
 * workspace or terminal behind.
 */
export async function forkRetryWorkerStartWhileBusy<T>(
  effects: readonly unknown[],
  place: () => Promise<T>,
  wait: (ms: number) => Promise<void> = sleep
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await place()
    } catch (error) {
      const delay = BUSY_WORKER_START_RETRY_DELAYS_MS[attempt]
      if (delay === undefined || effects.length > 0 || !isTransientSqliteContention(error)) {
        throw error
      }
      console.warn(
        `[orchestration] worker start found a database locked before it created anything; trying again in ${delay} ms`,
        error
      )
      await wait(delay)
    }
  }
}

/** Hook (worker-dispatch-outcome.ts failWorkerStart): what a failed start adds to failure_count.
 *  A locked database says nothing about the Task, so it costs none of its retries. */
export function forkStartFailureCost(reason: string): number {
  return isTransientSqliteContention(reason) ? 0 : 1
}
