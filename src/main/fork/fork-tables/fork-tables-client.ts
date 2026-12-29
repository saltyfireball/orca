// Fork tables (FORK.md "Fork tables off the main thread", BAD-1645): main's side. Each fork table of
// the orchestration database lives in memory here: loaded once at the runtime's start, read from
// memory, and each change written after it through one ordered queue to the bots DB worker's `fork`
// store. A change the caller must see on disk before it acts (a claim) awaits its write.
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { WorkerThreadFactory } from '../../worker-threads/worker-thread-transport'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import type {
  BotsDbWorkerRequest,
  BotsDbWorkerResponse
} from '../../bots/db-worker/bots-db-worker-protocol'

// One call's budget from dispatch: a cold open plus main's lock wait.
const CALL_TIMEOUT_MS = 10_000
const IDLE_TEARDOWN_MS = 60_000

/** A table in memory: `load` replaces what a start read, `reset` forgets it (a test's restart). */
export type ForkTableMirror = {
  readonly loadOp: string
  load: (rows: unknown) => void
  reset: () => void
}

type Runner = {
  call: (op: string, args: readonly unknown[]) => Promise<unknown>
  dispose: () => void
}

const mirrors: ForkTableMirror[] = []
/** Tables whose last load landed; one whose load failed reads only what this process wrote. */
let loadedOk = new WeakSet<ForkTableMirror>()
let runner: Runner | null = null
let installed: Promise<void> | null = null
/** Settles after every write queued so far. */
let tail: Promise<void> = Promise.resolve()
/** Each queued write's call name until it lands or fails (BAD-1691: a lock error names them). */
const writesInFlight: string[] = []

function spawnForkTablesWorker(): ReturnType<WorkerThreadFactory> {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), 'bots-db-worker-entry.js'),
    { name: 'orca-bots-db' }
  )
}

function queueRunner(path: string, factory: WorkerThreadFactory): Runner {
  const queue = new WorkerThreadRequestQueue<BotsDbWorkerRequest, BotsDbWorkerResponse>({
    factory,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 2,
    // A timed-out write can still be inside SQLite; never start a second worker beside it.
    awaitRetirement: true,
    createUnavailableError: (message) => new Error(message),
    describeTimeout: (ms) => `the fork tables worker timed out after ${ms}ms`,
    describeExit: (code) => `the fork tables worker exited with code ${code}`,
    describeCrashLoop: (last) => `the fork tables worker crashed repeatedly: ${last}`,
    onUnavailable: (error) => console.warn('[fork-tables] worker unavailable:', error)
  })
  return {
    call: async (op, args) => {
      const response = await queue.dispatch(
        (id) => ({ id, store: 'fork', path, op, args: [...args] }),
        CALL_TIMEOUT_MS
      )
      if (!response.ok) {
        throw new Error(
          response.fallbackToWriter ? 'fork tables: no reader answered' : response.error
        )
      }
      return response.value
    },
    dispose: () => queue.dispose()
  }
}

async function loadMirror(mirror: ForkTableMirror, from: Runner): Promise<void> {
  try {
    mirror.load(await from.call(mirror.loadOp, []))
    loadedOk.add(mirror)
  } catch (error) {
    console.warn(
      `[fork-tables] ${mirror.loadOp} failed; the table reads empty until restart`,
      error
    )
  }
}

/** Each store's table registers once, at import; one registered after the start loads then. */
export function registerForkTableMirror(mirror: ForkTableMirror): void {
  mirrors.push(mirror)
  if (runner && installed) {
    const from = runner
    installed = installed.then(() => loadMirror(mirror, from))
  }
}

/**
 * Loads every fork table from the orchestration database at `path`: once per process, at the
 * runtime's start, before anything reads them. A file never made yet (a new profile, or one that has
 * not used orchestration) loads as empty; one that was made and is gone fails each load (BAD-2067).
 */
export function installForkTables(
  path: string,
  factory: WorkerThreadFactory = spawnForkTablesWorker
): Promise<void> {
  if (installed) {
    return installed
  }
  const from = queueRunner(path, factory)
  runner = from
  installed = (async () => {
    for (const mirror of mirrors.slice()) {
      await loadMirror(mirror, from)
    }
  })()
  return installed
}

/** Resolves once every fork table has loaded (at once when none was installed). */
export function forkTablesLoaded(): Promise<void> {
  return installed ?? Promise.resolve()
}

/**
 * For a guard that must not decide on a table missing rows from the file: true once `mirror` has
 * loaded (or no database is installed). A load that failed is tried again here, once per call.
 */
export async function forkTableReady(mirror: ForkTableMirror): Promise<boolean> {
  await forkTablesLoaded()
  const from = runner
  if (!from || loadedOk.has(mirror)) {
    return true
  }
  await loadMirror(mirror, from)
  return loadedOk.has(mirror)
}

/**
 * Queues one write after every earlier one. Resolves true once it landed, or at once when no
 * database is installed (the change then lives in memory only); false when it failed. Never rejects.
 */
export function forkTableWrite(
  op: string,
  args: readonly unknown[],
  onLanded?: (value: unknown) => void
): Promise<boolean> {
  const to = runner
  if (!to) {
    return Promise.resolve(true)
  }
  writesInFlight.push(op)
  const landed = to
    .call(op, args)
    .then(
      (value) => {
        onLanded?.(value)
        return true
      },
      (error: unknown) => {
        console.warn(`[fork-tables] ${op} was not written`, error)
        return false
      }
    )
    .finally(() => {
      const at = writesInFlight.indexOf(op)
      if (at !== -1) {
        writesInFlight.splice(at, 1)
      }
    })
  tail = tail.then(() => landed.then(() => undefined))
  return landed
}

/** The orchestration database is open on main: the worker marks it as made, so a later start that
 *  finds it missing says so (BAD-2067). */
export function noteForkTablesDatabaseOpen(): void {
  void forkTableWrite('forkTables.opened', [])
}

/** One read off the main thread, after every write queued before it; undefined when no database
 *  is installed. Rejects when the worker fails it. */
export function forkTableRead(op: string, args: readonly unknown[]): Promise<unknown> {
  return runner ? runner.call(op, args) : Promise.resolve(undefined)
}

/** Whether a database is installed: without one a write lives in memory only. */
export function forkTablesInstalled(): boolean {
  return runner !== null
}

/** Which connection writes go to now; a retry stops once it changed (a test's crash or restart). */
export function forkTablesConnection(): object | null {
  return runner
}

/** The call names of the writes queued and not yet landed or failed, oldest first. */
export function forkTableWritesInFlight(): readonly string[] {
  return [...writesInFlight]
}

/** Resolves once every write queued so far has landed or failed. */
export function forkTableWritesSettled(): Promise<void> {
  return tail
}

/** A clean quit or host stop: lands what is queued, then closes the worker's connection. */
export async function settleForkTablesForQuit(): Promise<void> {
  await tail
  runner?.dispose()
  runner = null
}

/** Tests: forget what this process holds and its database, as a restart does. */
export function resetForkTablesForTests(): void {
  runner?.dispose()
  runner = null
  installed = null
  tail = Promise.resolve()
  writesInFlight.length = 0
  loadedOk = new WeakSet()
  for (const mirror of mirrors) {
    mirror.reset()
  }
}
