// Worker retry policy (BAD-681, BAD-1394, FORK.md): the retry rows the worker island, the crew read
// model and the bot chat tree show, in memory by Dispatch (BAD-1645). Loaded at the start; each
// write retry-store.ts makes to the table is noted here in the same call, so a read never misses one.
import { registerForkTableMirror, type ForkTableMirror } from '../fork-tables/fork-tables-client'
import { loadedRows } from '../fork-tables/fork-keyed-table'

export type RetryCrewRow = {
  dispatchId: string
  retryDispatchId: string | null
  attempt: number
  reason: string
  status: string
  dueAt: string
  detail: string | null
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

function rowOf(row: Record<string, unknown>): RetryCrewRow {
  return {
    dispatchId: String(row.dispatch_id),
    retryDispatchId: text(row.retry_dispatch_id),
    attempt: Number(row.attempt),
    reason: String(row.reason),
    status: String(row.status),
    dueAt: String(row.due_at),
    detail: text(row.detail)
  }
}

class RetryCrewRows implements ForkTableMirror {
  readonly loadOp = 'workerRetries.load'
  private readonly byDispatch = new Map<string, RetryCrewRow>()
  /** A started restart's Dispatch to the Dispatch whose retry made it. */
  private readonly byRestart = new Map<string, string>()
  /** Settles of rows not in memory yet, made before the load landed: applied to the rows it read. */
  private readonly early = new Map<
    string,
    Pick<RetryCrewRow, 'status' | 'retryDispatchId' | 'detail'>
  >()
  private loaded = false

  constructor() {
    registerForkTableMirror(this)
  }

  load(rows: unknown): void {
    for (const row of loadedRows(rows).map(rowOf)) {
      // A row this process wrote before the load landed is newer than the one read.
      if (!this.byDispatch.has(row.dispatchId)) {
        this.put(row)
        const settled = this.early.get(row.dispatchId)
        if (settled) {
          this.settle(row.dispatchId, settled)
        }
      }
    }
    this.early.clear()
    this.loaded = true
  }

  reset(): void {
    this.byDispatch.clear()
    this.byRestart.clear()
    this.early.clear()
    this.loaded = false
  }

  /** The values an UPDATE of the row set (a null restart keeps the one it had). */
  settle(
    dispatchId: string,
    to: Pick<RetryCrewRow, 'status' | 'retryDispatchId' | 'detail'>
  ): void {
    const row = this.byDispatch.get(dispatchId)
    if (row) {
      this.put({ ...row, ...to, retryDispatchId: to.retryDispatchId ?? row.retryDispatchId })
    } else if (!this.loaded) {
      this.early.set(dispatchId, to)
    }
  }

  put(row: RetryCrewRow): void {
    const before = this.byDispatch.get(row.dispatchId)
    if (before?.retryDispatchId && this.byRestart.get(before.retryDispatchId) === row.dispatchId) {
      this.byRestart.delete(before.retryDispatchId)
    }
    this.byDispatch.set(row.dispatchId, row)
    if (row.retryDispatchId) {
      this.byRestart.set(row.retryDispatchId, row.dispatchId)
    }
  }

  get(dispatchId: string): RetryCrewRow | undefined {
    return this.byDispatch.get(dispatchId)
  }

  /** The retry whose started restart is `dispatchId`. */
  restartOf(dispatchId: string): RetryCrewRow | undefined {
    const from = this.byRestart.get(dispatchId)
    const row = from === undefined ? undefined : this.byDispatch.get(from)
    return row?.status === 'started' && row.retryDispatchId === dispatchId ? row : undefined
  }
}

export const retryCrewRows = new RetryCrewRows()

/** retry-store.ts: a retry row it inserted. */
export function noteForkRetryInserted(
  row: Omit<RetryCrewRow, 'retryDispatchId' | 'detail'> & { detail?: string | null }
): void {
  // Only the row's own fields: a caller's entry carries more (its Task, its Run).
  retryCrewRows.put({
    dispatchId: row.dispatchId,
    retryDispatchId: null,
    attempt: row.attempt,
    reason: row.reason,
    status: row.status,
    dueAt: row.dueAt,
    detail: row.detail ?? null
  })
}

/** retry-store.ts: a retry row it settled, with the same values its UPDATE set. */
export function noteForkRetrySettled(
  dispatchId: string,
  status: string,
  retryDispatchId: string | null,
  detail: string | null
): void {
  retryCrewRows.settle(dispatchId, { status, retryDispatchId, detail })
}
