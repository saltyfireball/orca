import { CodexAppServerTimeoutError } from '../../codex/app-server/codex-app-server-request-error'
import type { CodexStateDbBackfillPollStatus } from '../../codex/history/index/codex-state-db-off-main'

/** As long as a chat's server and the usage read wait for the same answer. */
const CODEX_START_LIMIT_MS = 30_000
/** Failing took the whole start limit, so the next request may soon try again. */
export const CODEX_START_FAILURE_HOLD_MS = 5_000
const FIRST_CLAIM_LIMIT_MS = 2 * 60_000

class CodexAppServerStartTimeoutError extends CodexAppServerTimeoutError {}

export function isCodexStartTimeout(error: unknown): boolean {
  return error instanceof CodexAppServerStartTimeoutError
}

/** Bounds only the wait for `initialize`: a listing with no deadline may take as long as it needs. */
export async function forkWithinCodexStart<T>(
  session: { command: string; timeoutMs: number | null },
  end: (error: Error) => void,
  initialize: () => Promise<T>
): Promise<T> {
  if (session.timeoutMs !== null) {
    return initialize()
  }
  const limit = setTimeout(
    () =>
      end(
        new CodexAppServerStartTimeoutError(
          `codex app-server did not start within ${CODEX_START_LIMIT_MS}ms (${session.command})`
        )
      ),
    CODEX_START_LIMIT_MS
  )
  try {
    return await initialize()
  } finally {
    clearTimeout(limit)
  }
}

/** Codex claims the index rebuild as it starts, so one still unclaimed belongs to a hung server.
 *  Each replacement gets twice as long. */
export function forkCodexNeverClaimedBackfill(
  status: CodexStateDbBackfillPollStatus,
  aliveMs: number,
  spawnCount: number
): boolean {
  const unclaimed =
    status.kind === 'missing' || (status.kind === 'incomplete' && status.status === 'pending')
  return unclaimed && aliveMs >= FIRST_CLAIM_LIMIT_MS * 2 ** (spawnCount - 1)
}
