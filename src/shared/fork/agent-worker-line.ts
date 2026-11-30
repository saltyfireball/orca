// Fork (BAD-1222): `orca agent show` names the Dispatch a worker's session works and who coordinates it.

/** What this computer knows of a worker's coordinator; each field only when known. */
export type ForkAgentWorkerLine = {
  dispatchId: string
  /** The paired computer a Run coordinated from elsewhere is coordinated from. */
  coordinatedFrom?: string
  /** The bot that started it, as the coordinating computer named it. */
  bot?: string
  /** The coordinator's chat, when it is a chat on this computer. */
  chat?: string
}

/** The line `agent show` prints for a worker's session. */
export function forkAgentWorkerRowLines(row: { forkWorker?: ForkAgentWorkerLine }): string[] {
  const worker = row.forkWorker
  if (!worker) {
    return []
  }
  const from = [
    worker.coordinatedFrom ? `coordinated from ${worker.coordinatedFrom}` : 'coordinated here',
    ...(worker.bot ? [`bot ${worker.bot}`] : []),
    ...(worker.chat ? [`chat orca_session_id:${worker.chat}`] : [])
  ]
  return [`  worker: dispatch:${worker.dispatchId} · ${from.join(' · ')}`]
}
