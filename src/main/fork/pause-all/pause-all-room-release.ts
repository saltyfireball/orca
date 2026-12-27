// Pause all over bot room hand-offs (BAD-818, FORK.md "Pause all"): releasing the switch lets each
// hand-off it held go on once, oldest first, as it would have (the hop limit still counts it). A
// hold is claimed before its wake and settled after, so a second release, or a restart in between,
// never wakes anyone twice; a switch released while the app was down releases them at start.
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { handOffGroupMentions } from '../../bots/groups/bot-group-mention-handoffs'
import type { BotGroupRuntime } from '../../bots/groups/bot-group-runtime'
import {
  claimPauseAllRoomHold,
  pauseAllRoomHolds,
  pauseAllRoomHoldsReady,
  settlePauseAllRoomHold,
  type PauseAllRoomHold
} from './pause-all-room-hold-store'
import { isForkPauseAllEngaged, onForkPauseAllChanged } from './pause-all-state'

function heldTurn(groups: BotGroupRuntime, hold: PauseAllRoomHold) {
  const message = groups.store.message(hold.messageId)
  const turn = message?.turns.find((candidate) => candidate.operationId === hold.operationId)
  return message && turn ? { message, turn } : null
}

/** Whether the hold's turn woke anyone: its hand-off lines commit with the turn's marker. */
function wokeAny(groups: BotGroupRuntime, hold: PauseAllRoomHold): boolean {
  return (heldTurn(groups, hold)?.turn.handedOff ?? []).some((botId) =>
    groups.store.message(`handoff:${hold.operationId}:${botId}`)
  )
}

/** Clears the turn's handed-off marker so its hand-off runs (`to` undefined), or puts an empty
 *  one back where none is, so a replayed end wakes nobody. */
function markTurn(groups: BotGroupRuntime, hold: PauseAllRoomHold, to?: string[]): void {
  const message = groups.store.message(hold.messageId)
  if (!message) {
    return
  }
  groups.store.update({
    ...message,
    turns: message.turns.map(({ handedOff, ...turn }) =>
      turn.operationId !== hold.operationId
        ? { ...turn, handedOff }
        : to === undefined
          ? turn
          : { ...turn, handedOff: handedOff ?? to }
    )
  })
}

/** Ends a release: done when the wake ran (or was stored before a restart), else held again. The
 *  turn's empty marker goes back first: a restart before the hold reads held again settles it
 *  the same way (BAD-1645). */
function settleReleasing(groups: BotGroupRuntime, hold: PauseAllRoomHold, done: boolean): void {
  if (done) {
    settlePauseAllRoomHold(hold.operationId, 'released', 'releasing')
    return
  }
  markTurn(groups, hold, [])
  settlePauseAllRoomHold(hold.operationId, 'held', 'releasing')
}

const releases = new WeakMap<BotGroupRuntime, Promise<number>>()
/** The start's settle of a release the app stopped in: every release runs after it. */
const startSettles = new WeakMap<BotGroupRuntime, Promise<void>>()

/** Lets each held hand-off go on once, oldest first; how many went on. Nothing while engaged. */
export function releaseForkPauseAllRoomHolds(groups: BotGroupRuntime): Promise<number> {
  let running = releases.get(groups)
  if (!running) {
    running = releaseNow(groups).finally(() => releases.delete(groups))
    releases.set(groups, running)
  }
  return running
}

async function releaseNow(groups: BotGroupRuntime): Promise<number> {
  await startSettles.get(groups)
  // Holds that cannot be read stay held; the next release tries again.
  if (!(await pauseAllRoomHoldsReady())) {
    console.warn('[fork-pause-all] held bot room hand-offs could not be read; none released')
    return 0
  }
  let released = 0
  for (const hold of pauseAllRoomHolds('held')) {
    // Engaged again meanwhile: the rest stay held.
    if (isForkPauseAllEngaged()) {
      break
    }
    // On disk before the wake: a restart after it never finds the hold still held (BAD-1645).
    if (!(await claimPauseAllRoomHold(hold.operationId, 'releasing', 'held'))) {
      continue
    }
    // Engaged again while the claim was written: it goes back, and the rest stay held.
    if (isForkPauseAllEngaged()) {
      settlePauseAllRoomHold(hold.operationId, 'held', 'releasing')
      break
    }
    if (!heldTurn(groups, hold)) {
      settlePauseAllRoomHold(hold.operationId, 'dropped', 'releasing')
      continue
    }
    await runKeyedSerializedOperation(groups.queues, hold.groupId, async () =>
      markTurn(groups, hold)
    )
    const found = heldTurn(groups, hold)
    const done = found
      ? await handOffGroupMentions(
          groups,
          found.message,
          found.turn,
          {
            full: hold.replyFull,
            text: hold.replySaved
          },
          groups.ownsDatabase
        ).then(
          () => true,
          (error: unknown) => {
            console.warn('[fork-pause-all] a held bot room hand-off failed', error)
            return false
          }
        )
      : false
    await runKeyedSerializedOperation(groups.queues, hold.groupId, async () =>
      settleReleasing(groups, hold, done)
    )
    released += done ? 1 : 0
  }
  if (released > 0) {
    console.info('[fork-pause-all] released held bot room hand-offs', { released })
  }
  return released
}

const installed = new WeakSet<BotGroupRuntime>()

/** A release the app stopped in: settled once the holds have loaded, in the room's queue. */
async function settleAtStart(groups: BotGroupRuntime): Promise<void> {
  try {
    if (!(await pauseAllRoomHoldsReady())) {
      console.warn('[fork-pause-all] held bot room hand-offs could not be read at start')
      return
    }
    for (const hold of pauseAllRoomHolds('releasing')) {
      await runKeyedSerializedOperation(groups.queues, hold.groupId, async () =>
        settleReleasing(groups, hold, wokeAny(groups, hold))
      )
    }
  } catch (error) {
    console.warn('[fork-pause-all] could not settle held bot room hand-offs at start', error)
  }
}

/** Called as the room runtime is built: settles a release the app stopped in, and releases the
 *  holds whenever the switch is released. The start's own release runs after pending turns resume. */
export function installForkPauseAllRoomHolds(groups: BotGroupRuntime): void {
  if (installed.has(groups)) {
    return
  }
  installed.add(groups)
  startSettles.set(groups, settleAtStart(groups))
  onForkPauseAllChanged((state) => {
    if (!state.engaged) {
      void releaseForkPauseAllRoomHolds(groups).catch((error: unknown) =>
        console.warn('[fork-pause-all] releasing held bot room hand-offs failed', error)
      )
    }
  })
}
