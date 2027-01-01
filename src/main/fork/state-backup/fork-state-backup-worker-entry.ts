// BAD-2358 (FORK.md "Backup of Orca's own state"): the worker thread one backup runs on.
// Imports must stay Electron-free (plain-node-entry-guard).
import { parentPort, workerData } from 'node:worker_threads'
import { errorMessage } from '#shared/errors/error-message'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { runStateBackup } from './state-backup-run'
import type { StateBackupWorkerReply } from './state-backup-request'

installWorkerSendLedger('orca-state-backup')

if (!parentPort) {
  throw new Error('The state backup must run on a worker thread')
}
const port = parentPort
const answer = (reply: StateBackupWorkerReply): void => port.postMessage(reply)

void runStateBackup(workerData)
  .then(
    (result) => answer({ ok: true, result }),
    (error: unknown) => answer({ ok: false, error: errorMessage(error) })
  )
  .finally(() => port.close())
