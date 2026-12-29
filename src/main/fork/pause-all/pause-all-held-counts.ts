// Pause all (BAD-818, FORK.md "Pause all"): what this host holds for resume-all, for
// `orca pause-status`: unread bot mail, room hand-offs, waiting worker launches, queued letters and
// held account-switch restarts (BAD-1670) and terminal agents a reboot cut (BAD-2080).
// Null where they cannot be read (no database or bots yet).
import type { Bot } from '../../../shared/bot-types'
import type { ForkPauseAllHeld } from '../../../shared/fork/pause-all'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { PAUSED_REASON } from '../agent-queue/agent-launch-gate'
import { agentQueueGate } from '../agent-queue/agent-queue-service'
import { forkLettersStore } from '../letters/letters-store'
import { forkPauseAllHeldLaunchSessions } from './pause-all-held-notes'
import { countForkPauseAllHeldMail } from './pause-all-bot-mail'
import { countPauseAllRoomHolds } from './pause-all-room-hold-store'
import { forkPauseAllHeldAccountSwitchRestarts } from './pause-all-account-switch-restart'
import { forkPauseAllHeldRebootedTurns } from './pause-all-reboot-holds'

type CountRuntime = {
  parts: {
    bots: {
      records?: { list: () => readonly Bot[] }
    }
    orchestration: { getOrchestrationDb?: () => OrchestrationDb }
  }
}

/** Worker launches waiting for resume-all, queued now or held across a restart. */
function pausedLaunches(): number {
  const held = new Set(forkPauseAllHeldLaunchSessions())
  for (const entry of agentQueueGate().entries()) {
    if (entry.kind === 'worker' && entry.heldReason === PAUSED_REASON) {
      held.add(entry.sessionId)
    }
  }
  return held.size
}

/** Letters queued for chats here: while paused none is typed in before resume-all. */
async function queuedLetters(): Promise<number> {
  const state = await forkLettersStore(getCanonicalUserDataPath()).read()
  return state.letters.filter((letter) => letter.state === 'queued').length
}

export async function forkPauseAllHeldCounts(
  runtime: CountRuntime
): Promise<Required<ForkPauseAllHeld> | null> {
  const { records } = runtime.parts.bots
  const { orchestration } = runtime.parts
  if (!records || !orchestration.getOrchestrationDb) {
    return null
  }
  try {
    const db = orchestration.getOrchestrationDb()
    return {
      mail: countForkPauseAllHeldMail({
        parts: { bots: { records }, orchestration: { getOrchestrationDb: () => db } }
      }),
      handOffs: countPauseAllRoomHolds(),
      launches: pausedLaunches(),
      letters: await queuedLetters(),
      restarts: forkPauseAllHeldAccountSwitchRestarts(),
      reboots: forkPauseAllHeldRebootedTurns()
    }
  } catch (error) {
    console.warn('[fork-pause-all] could not count what is held', error)
    return null
  }
}
