// Pause all over a chat worker's own background-exit turn (BAD-1378, FORK.md "Pause all"): the
// holder behind the Claude self-wake hook (pause-all-claude-self-wake.ts). While the switch is
// engaged, a task notification of a chat that runs an open Dispatch is held here, once per
// Dispatch however many tasks end, and resume-all gives that worker one wake through its Dispatch
// mailbox (wakeChatWorkerAfterBackgroundExit), if it is still dispatched and not asked to stop.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { chatWorkerDispatches } from '../../runtime/orchestration/workers/turn-stops/chat-worker-error-escalation'
import { wakeChatWorkerAfterBackgroundExit } from '../../runtime/orchestration/workers/turn-stops/chat-worker-background-wake'
import { setForkClaudeSelfWakeHolder } from './pause-all-claude-self-wake'
import { forkPauseAllHoldsWorkerWake, isForkPauseAllWorkerWakeHeld } from './pause-all-worker-wakes'

type SelfWakeDeps = {
  getDb: () => OrchestrationDb | null
  notify: (handle: string, messageType: string) => void
}

/** What each held Dispatch's ended tasks said, for the one wake that names them. */
const heldLines = new Map<string, string[]>()

const selfWakeKey = (dispatchId: string): string => `selfwake:${dispatchId}`

/** The summary and output file a task notification names, as lines of the wake. */
export function taskNotificationLines(notification: string): string[] {
  const tag = (name: string): string | undefined =>
    new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(notification)?.[1]?.trim() || undefined
  const summary = tag('summary')
  const output = tag('output-file')
  return [...(summary ? [summary] : []), ...(output ? [`Output file: ${output}`] : [])]
}

function holdSelfWake(deps: SelfWakeDeps, sessionId: string, notification: string): boolean {
  const db = deps.getDb()
  const worker = db
    ? chatWorkerDispatches(sessionId, db).find(
        ({ dispatch }) =>
          dispatch.status === 'dispatched' && !db.workerStops.isWorkerStopRequested(dispatch.id)
      )
    : undefined
  if (!db || !worker) {
    return false
  }
  const dispatchId = worker.dispatch.id
  const since = Date.now()
  const held = forkPauseAllHoldsWorkerWake(selfWakeKey(dispatchId), () => {
    const commands = heldLines.get(dispatchId)
    heldLines.delete(dispatchId)
    const current = db.dispatches.getDispatchContextById(dispatchId)
    if (current?.status === 'dispatched' && !db.workerStops.isWorkerStopRequested(current.id)) {
      wakeChatWorkerAfterBackgroundExit(db, current, { since, commands }, deps)
    }
  })
  if (held) {
    heldLines.set(dispatchId, [
      ...(heldLines.get(dispatchId) ?? []),
      ...taskNotificationLines(notification)
    ])
  }
  return held
}

/** Installs the holder for this runtime's chat workers (one runtime per process, here and on orcad). */
export function installForkPauseAllSelfWakeHold(deps: SelfWakeDeps): void {
  setForkClaudeSelfWakeHolder((sessionId, notification) =>
    holdSelfWake(deps, sessionId, notification)
  )
}

/** Whether this Dispatch's own background-exit turn waits for resume-all: its finish is not news yet. */
export function forkPauseAllHoldsSelfWakeOf(dispatchId: string): boolean {
  return isForkPauseAllWorkerWakeHeld(selfWakeKey(dispatchId))
}

/** Tests. */
export function resetForkPauseAllSelfWakeForTests(): void {
  heldLines.clear()
  setForkClaudeSelfWakeHolder(null)
}
