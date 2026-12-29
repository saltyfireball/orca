// Pause all over bot room hand-offs (BAD-818, FORK.md "Pause all"): the check `handOffGroupMentions`
// makes before it wakes the members a reply names. While the switch is engaged (or unreadable) it
// wakes nobody and saves the hand-off beside the room store, so a restart keeps it, and the
// speaker's chat says why. `pause-all-room-release.ts` lets each go on once at resume-all. The holds
// live in memory and are written through the fork tables queue (BAD-1645); a hold and a release's
// claim are on disk before anything acts on them.
import type { BotGroupMessage, BotGroupTurn } from '../../../shared/bots/groups/bot-group'
import type { BotGroupRuntime } from '../../bots/groups/bot-group-runtime'
import { writeInChat } from '../../bots/chats/bot-chat-status-line'
import { botRoomHopHoldLetGo, readBotRoomHopHold } from '../bot-room-hops/bot-room-hop-holds'
import { ForkKeyedTable, loadedRows } from '../fork-tables/fork-keyed-table'
import {
  forkTableReady,
  forkTablesInstalled,
  forkTableWrite
} from '../fork-tables/fork-tables-client'
import { forkPauseAllRefusal } from './pause-all-state'

/** held: waiting for resume-all. releasing: claimed by a release whose wake has not settled (a
 *  restart settles it). released: it went on once. dropped: its room line is gone. */
export type PauseAllRoomHoldState = 'held' | 'releasing' | 'released' | 'dropped'
const STATES: readonly PauseAllRoomHoldState[] = ['held', 'releasing', 'released', 'dropped']

export type PauseAllRoomHold = {
  operationId: string
  messageId: string
  groupId: string
  replyFull: string
  replySaved: string
  heldAt: number
}

type Row = PauseAllRoomHold & { state: PauseAllRoomHoldState }

const holds = new ForkKeyedTable<Row>('pauseAllRoomHolds.load', (rows) =>
  loadedRows(rows).map(
    (row) =>
      [
        String(row.operation_id),
        {
          operationId: String(row.operation_id),
          messageId: String(row.message_id),
          groupId: String(row.group_id),
          replyFull: String(row.reply_full),
          replySaved: String(row.reply_saved),
          heldAt: Number(row.held_at),
          // An unknown state reads as released: it never holds a turn for good.
          state: STATES.find((state) => state === row.state) ?? 'released'
        }
      ] as const
  )
)

/** Holds still being written, by turn: a second look at one waits for its write. */
const saving = new Map<string, Promise<boolean>>()

/** False until the holds on disk are in memory: a guard then fails closed (BAD-1645). */
export function pauseAllRoomHoldsReady(): Promise<boolean> {
  return forkTableReady(holds)
}

/** Every hold in `state`, oldest first. */
export function pauseAllRoomHolds(state: PauseAllRoomHoldState): PauseAllRoomHold[] {
  return [...holds.values()]
    .filter((row) => row.state === state)
    .sort((a, b) => a.heldAt - b.heldAt)
    .map(({ state: _state, ...hold }) => hold)
}

/** Moves one hold from `from` to `to` in memory, written after; false when it was not there (a
 *  second release, a race). */
export function settlePauseAllRoomHold(
  operationId: string,
  to: PauseAllRoomHoldState,
  from: PauseAllRoomHoldState
): boolean {
  const row = holds.get(operationId)
  if (row?.state !== from) {
    return false
  }
  row.state = to
  void forkTableWrite('pauseAllRoomHolds.settle', [operationId, to, from])
  return true
}

/** A release's claim: decided in memory, so two releases cannot both take it, and true only once it
 *  is on disk, so a restart never finds the hold still held after its wake. A claim that could not
 *  be written is given back. */
export async function claimPauseAllRoomHold(
  operationId: string,
  to: PauseAllRoomHoldState,
  from: PauseAllRoomHoldState
): Promise<boolean> {
  const row = holds.get(operationId)
  if (row?.state !== from) {
    return false
  }
  row.state = to
  let moved = 0
  const landed = await forkTableWrite('pauseAllRoomHolds.settle', [operationId, to, from], (n) => {
    moved = Number(n)
  })
  // No database installed: memory is all there is. Otherwise the row on disk must have moved too.
  if (landed && (moved === 1 || !forkTablesInstalled())) {
    return true
  }
  if (row.state === to) {
    row.state = from
  }
  return false
}

/** Room hand-offs waiting for resume-all on this host. */
export function countPauseAllRoomHolds(): number {
  return pauseAllRoomHolds('held').length
}

/** True when this turn's hand-off to `targets` was held for resume-all instead; called in the
 *  room's queue with the turn not yet handed off. A hold being released passes. */
export async function forkPauseAllHoldsRoomHandOff(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  reply: { full: string; text: string },
  targets: readonly string[]
): Promise<boolean> {
  // A replayed turn whose hold is on disk must find it: decide only once the holds have loaded,
  // and fail the hand-off (nobody woken, the turn unmarked) while they cannot be read.
  if (!(await pauseAllRoomHoldsReady())) {
    throw new Error('the Pause all room holds could not be read')
  }
  const pending = saving.get(turn.operationId)
  if (pending && !(await pending)) {
    throw new Error('the held bot room hand-off could not be saved')
  }
  const saved = holds.get(turn.operationId)?.state
  if (saved !== undefined) {
    return saved === 'held'
  }
  const reason = forkPauseAllRefusal()
  // The owner's Continue of a hop-limit hold is a person asking.
  if (reason === null || botRoomHopHoldLetGo(readBotRoomHopHold(turn.operationId))) {
    return false
  }
  const hold: PauseAllRoomHold = {
    operationId: turn.operationId,
    messageId: message.id,
    groupId: message.groupId,
    replyFull: reply.full,
    replySaved: reply.text,
    heldAt: Date.now()
  }
  const row: Row = { ...hold, state: 'held' }
  holds.set(turn.operationId, row)
  // The turn is marked handed off only after this returns: on disk first, so a restart keeps it.
  // A hold that cannot be written fails the hand-off, as a failed insert did: the turn stays
  // unmarked, so a later replay of its end decides again.
  const write = forkTableWrite('pauseAllRoomHolds.hold', [hold])
  saving.set(turn.operationId, write)
  const landed = await write
  if (saving.get(turn.operationId) === write) {
    saving.delete(turn.operationId)
  }
  if (!landed) {
    if (holds.get(turn.operationId) === row) {
      holds.delete(turn.operationId)
    }
    throw new Error('the held bot room hand-off could not be saved')
  }
  const bots = groups.runtime.parts.bots.records.list()
  const names = targets.map((id) => bots.find((bot) => bot.id === id)?.name ?? id)
  writeInChat(
    turn.sessionId,
    {
      kind: 'status',
      text: `${reason} ${turn.botName}'s hand-off to ${names.join(', ')} is held and goes on once at resume-all.`
    },
    'pause-all'
  )
  console.info('[fork-pause-all] a bot room hand-off is held', {
    operationId: turn.operationId,
    groupId: message.groupId
  })
  return true
}
