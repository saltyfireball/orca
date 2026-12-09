// Fork tables (BAD-1645): the bots DB worker's real handler behind the same asynchronous boundary a
// worker thread has, on its own connection to the test's file, so a test writes, restarts and reads
// back as the app does. `hangOn` keeps a write from ever landing: the process died before it did.
import { closeBotsDbStores, handleBotsDbRequest } from '../../bots/db-worker/bots-db-worker-entry'
import type { BotsDbWorkerRequest } from '../../bots/db-worker/bots-db-worker-protocol'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import {
  forkTableWritesSettled,
  installForkTables,
  resetForkTablesForTests
} from './fork-tables-client'
import './fork-tables-install'

export type ForkTablesTestHost = {
  /** Calls whose write never lands, as when the process dies first. */
  hangOn: Set<string>
  /** The `hangOn` calls the worker has been sent so far, in order: a test waits for one here
   *  before checking that nothing behind it has acted. */
  hung: string[]
  /** Calls on which the worker dies instead of answering: the write fails. */
  crashOn: Set<string>
  /** Calls that run only once their promise resolves: a write still landing while a test acts. */
  waitOn: Map<string, Promise<void>>
  /** A clean restart: every queued write lands, then memory is dropped and loaded from the file. */
  restart: () => Promise<void>
  /** A crash: memory is dropped with writes still queued, then loaded from the file; `failing`
   *  calls fail in the new process too (a load that cannot read). */
  crash: (failing?: readonly string[]) => Promise<void>
  /** afterEach: drops memory and closes the worker's connection. */
  close: () => void
}

export async function installForkTablesForTest(path: string): Promise<ForkTablesTestHost> {
  const hangOn = new Set<string>()
  const hung: string[] = []
  const crashOn = new Set<string>()
  const waitOn = new Map<string, Promise<void>>()
  const start = (): Promise<void> => {
    const worker = inProcessWorker<BotsDbWorkerRequest>(async (request) => {
      await waitOn.get(request.op)
      return handleBotsDbRequest(request)
    })
    worker.controls.hangsOn = (request) => {
      if (!hangOn.has(request.op)) {
        return false
      }
      hung.push(request.op)
      return true
    }
    worker.controls.crashesOn = (request) => crashOn.has(request.op)
    return installForkTables(path, worker.factory)
  }
  await start()
  return {
    hangOn,
    hung,
    crashOn,
    waitOn,
    restart: async () => {
      await forkTableWritesSettled()
      resetForkTablesForTests()
      closeBotsDbStores()
      await start()
    },
    crash: async (failing = []) => {
      resetForkTablesForTests()
      closeBotsDbStores()
      hangOn.clear()
      hung.length = 0
      crashOn.clear()
      waitOn.clear()
      for (const op of failing) {
        crashOn.add(op)
      }
      await start()
    },
    close: () => {
      resetForkTablesForTests()
      closeBotsDbStores()
    }
  }
}
