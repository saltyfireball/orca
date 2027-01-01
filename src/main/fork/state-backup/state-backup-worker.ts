// BAD-2358: runs one backup on a worker thread, so the copying, packing and encrypting stay off the main
// thread. Keep electron out of this file: orcad loads it.
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { StateBackupResult } from './state-backup-write'
import type { StateBackupWorkerReply, StateBackupWorkerRequest } from './state-backup-request'

const WORKER_FILENAME = 'fork-state-backup-worker-entry.js'
const TIMEOUT_MS = 60 * 60_000

export function runStateBackupWorker(
  request: StateBackupWorkerRequest,
  // A missing entry fails the worker at start, which fails the backup.
  path = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
): Promise<StateBackupResult> {
  return new Promise((resolve, reject) => {
    const worker = spawnWorkerThread(path, {
      name: 'orca-state-backup',
      workerData: request,
      execArgv: []
    })
    let reply: StateBackupWorkerReply | undefined
    let failure: Error | undefined
    const timer = setTimeout(() => {
      failure = new Error('The backup took longer than an hour and was stopped')
      void worker.terminate()
    }, TIMEOUT_MS)
    timer.unref?.()
    worker.on('message', (message: StateBackupWorkerReply) => {
      reply = message
    })
    worker.on('error', (error) => {
      failure = error instanceof Error ? error : new Error(String(error))
    })
    worker.once('exit', (code) => {
      clearTimeout(timer)
      if (!failure && reply?.ok) {
        resolve(reply.result)
      } else {
        reject(
          failure ??
            new Error(
              reply && !reply.ok ? reply.error : `The backup stopped without an answer (${code})`
            )
        )
      }
    })
  })
}
