// Token usage (FORK.md, BAD-1367): main's side of the scan worker. One scan at a time; the worker
// starts on the first request and exits after a quiet spell (its cache is saved on disk).
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { WorkerThreadFactory } from '../../worker-threads/worker-thread-transport'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import type {
  TokenUsageScanRequest,
  TokenUsageScanResponse,
  TokenUsageScanValue
} from './token-usage-worker-handler'

export const TOKEN_USAGE_WORKER_ENTRY_FILENAME = 'fork-token-usage-worker-entry.js'
const IDLE_TEARDOWN_MS = 2 * 60_000
/** A first read of weeks of logs can take minutes; the caller stops waiting long before. */
const SCAN_TIMEOUT_MS = 15 * 60_000

function defaultFactory(): ReturnType<WorkerThreadFactory> {
  const path = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    TOKEN_USAGE_WORKER_ENTRY_FILENAME
  )
  // A missing entry fails the worker at start, which rejects the scan (no sync stat on main).
  return spawnWorkerThread(path, { name: 'orca-usage-scan' })
}

export class TokenUsageClient {
  private readonly queue: WorkerThreadRequestQueue<TokenUsageScanRequest, TokenUsageScanResponse>

  constructor(factory: WorkerThreadFactory = defaultFactory) {
    this.queue = new WorkerThreadRequestQueue({
      factory,
      idleTeardownMs: IDLE_TEARDOWN_MS,
      maxConsecutiveDeaths: 2,
      createUnavailableError: (reason) =>
        new Error(`The token usage worker is unavailable: ${reason}`),
      describeTimeout: (ms) => `The token usage scan took longer than ${ms} ms`,
      describeExit: (code) => `The token usage worker exited with code ${code}`,
      describeCrashLoop: (last) => `The token usage worker keeps failing: ${last}`,
      onUnavailable: (error) =>
        console.warn('[fork-token-usage] Could not start the worker:', error)
    })
  }

  private failure: string | null = null

  /** Why the last scan failed, when none has succeeded since (a caller may have stopped waiting). */
  lastError(): string | null {
    return this.failure
  }

  async scan(body: Omit<TokenUsageScanRequest, 'id'>): Promise<TokenUsageScanValue> {
    try {
      const response = await this.queue.dispatch((id) => ({ ...body, id }), SCAN_TIMEOUT_MS)
      if (!response.ok) {
        throw new Error(response.error)
      }
      this.failure = null
      return response.value
    } catch (error) {
      this.failure = error instanceof Error ? error.message : String(error)
      throw error
    }
  }

  dispose(): void {
    this.queue.dispose()
  }
}

let shared: TokenUsageClient | null = null

export function sharedTokenUsageClient(): TokenUsageClient {
  shared ??= new TokenUsageClient()
  return shared
}
