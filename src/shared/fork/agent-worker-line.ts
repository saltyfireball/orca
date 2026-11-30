// Fork (BAD-1222): `orca agent show` names the Dispatch a worker's session works and who coordinates
// it; `run-show` names who coordinates a Run from a paired machine.

/** What this computer knows of a worker's coordinator; each field only when known. */
export type ForkWorkerCoordinator = {
  /** The paired computer a Run coordinated from elsewhere is coordinated from. */
  coordinatedFrom?: string
  /** The bot that started it, as the coordinating computer named it. */
  bot?: string
  /** The coordinator's chat (its Orca session id), on the computer it runs on. */
  chat?: string
}

export type ForkAgentWorkerLine = ForkWorkerCoordinator & { dispatchId: string }

function coordinatorParts(coordinator: ForkWorkerCoordinator): string[] {
  return [
    coordinator.coordinatedFrom
      ? `coordinated from ${coordinator.coordinatedFrom}`
      : 'coordinated here',
    ...(coordinator.bot ? [`bot ${coordinator.bot}`] : []),
    ...(coordinator.chat ? [`chat orca_session_id:${coordinator.chat}`] : [])
  ]
}

/** The line `run-show` adds for a Run coordinated from a paired machine. */
export function forkRunCoordinatorLine(result: {
  forkCoordinator?: ForkWorkerCoordinator
}): string {
  return result.forkCoordinator
    ? `\ncoordinator: ${coordinatorParts(result.forkCoordinator).join(' · ')}`
    : ''
}

/** The line `agent show` prints for a worker's session. */
export function forkAgentWorkerRowLines(row: { forkWorker?: ForkAgentWorkerLine }): string[] {
  const worker = row.forkWorker
  if (!worker) {
    return []
  }
  return [`  worker: dispatch:${worker.dispatchId} · ${coordinatorParts(worker).join(' · ')}`]
}
