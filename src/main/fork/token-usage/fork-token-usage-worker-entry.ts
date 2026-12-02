// Token usage (FORK.md, BAD-1367): the worker thread that reads Claude Code's session logs and
// Orca's databases, so the gigabytes of logs and the SQL never run on main or orcad's loop.
// Imports must stay Electron-free (plain-node-entry-guard).
import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { handleTokenUsageScan, type TokenUsageScanRequest } from './token-usage-worker-handler'

installWorkerSendLedger('orca-usage-scan')

if (!parentPort) {
  throw new Error('The token usage worker must run with a parent port.')
}
const port = parentPort

port.on('message', (request: TokenUsageScanRequest) => {
  void handleTokenUsageScan(request).then((response) => port.postMessage(response))
})
